import { buildUnauthorizedError } from "breeze-plugin-kit";
import {
  API_TIMEOUT_MS,
  DEFAULT_OAUTH_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  PLUGIN_ID,
} from "./constants.ts";
import { httpText } from "./http.ts";
import {
  dropTokenSnapshot,
  getConfig,
  getConfigString,
  readMemoryToken,
  readTokenSnapshot,
  setConfig,
  writeTokenSnapshot,
  type TokenSnapshot,
} from "./state.ts";
import { asObject, num, str } from "./types.ts";

/**
 * pixiv 认证。
 *
 * pixiv App API 的一切数据请求都要 `Authorization: Bearer <access_token>`，
 * 而 access_token 只能用下面三种方式之一换：
 * 1. refresh_token（推荐，长期有效，等于「记住登录」）
 * 2. 账号 + 密码（OAuth password grant，可能被验证码拦住，不保证）
 * 3. 直接粘贴一个已有的 access_token（约 1 小时过期，够调试用）
 *
 * access_token 缓存在 `cache`，refresh_token 持久化在 `pluginConfig`。
 */

const TOKEN_EXPIRE_SKEW_MS = 120 * 1000;

export type OAuthResult = {
  snapshot: TokenSnapshot;
  raw: unknown;
};

function formEncode(values: Record<string, string>): string {
  const pairs: string[] = [];
  for (const key of Object.keys(values)) {
    const value = values[key];
    if (value === undefined || value === null) continue;
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return pairs.join("&");
}

export async function getOauthBase(): Promise<string> {
  const configured = str(await getConfig<unknown>("net.oauthBase", "")).trim();
  return configured ? configured.replace(/\/+$/g, "") : DEFAULT_OAUTH_BASE;
}

export async function getSavedRefreshToken(): Promise<string> {
  return (await getConfigString("auth.refreshToken", "")).trim();
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: {
    id?: string | number;
    name?: string;
    account?: string;
    profile_image_urls?: { px_170x170?: string; px_50x50?: string };
  };
};

async function requestToken(params: Record<string, string>): Promise<OAuthResult> {
  const base = await getOauthBase();
  const body = formEncode({
    client_id: OAUTH_CLIENT_ID,
    client_secret: OAUTH_CLIENT_SECRET,
    get_secure_url: "1",
    include_policy: "true",
    ...params,
  });
  const res = await httpText(`${base}/auth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "PixivAndroidApp/5.0.234 (Android 13.0; Pixel 5)",
      "app-os": "android",
      "app-os-version": "13.0",
      "app-version": "5.0.234",
      "accept-language": "zh-cn",
    },
    body,
    timeoutMs: API_TIMEOUT_MS,
  });

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    parsed = null;
  }
  const obj = asObject(parsed) as TokenResponse;

  if (!res.ok || !str(obj.access_token)) {
    const detail = str(
      asObject(asObject(parsed).error).message ||
        asObject(parsed).message ||
        asObject(parsed).error_description ||
        res.text,
    );
    const hint =
      res.status === 401 || res.status === 400
        ? "refresh_token 无效或已过期，请重新获取"
        : `认证失败 (${res.status})`;
    throw new Error(`${hint}${detail ? `：${detail.slice(0, 120)}` : ""}`);
  }

  const user = asObject(obj.user);
  const avatar = asObject(user.profile_image_urls);
  const snapshot: TokenSnapshot = {
    accessToken: str(obj.access_token),
    refreshToken: str(obj.refresh_token) || str(params["refresh_token"]) || (await getSavedRefreshToken()),
    expireAt: Date.now() + Math.max(0, num(obj.expires_in, 3600) - 60) * 1000,
    userId: str(user.id),
    userName: str(user.name),
    userAccount: str(user.account),
    userAvatar: str(avatar.px_170x170 || avatar.px_50x50),
  };
  await writeTokenSnapshot(snapshot);
  if (snapshot.refreshToken) {
    await setConfig("auth.refreshToken", snapshot.refreshToken);
  }
  return { snapshot, raw: parsed };
}

export async function loginWithRefreshToken(refreshTokenInput: string): Promise<OAuthResult> {
  const refreshToken = str(refreshTokenInput).trim();
  if (!refreshToken) throw new Error("请填写 refresh_token");
  const result = await requestToken({ grant_type: "refresh_token", refresh_token: refreshToken });
  await setConfig("auth.account", result.snapshot.userAccount || result.snapshot.userName || "");
  return result;
}

export async function loginWithPassword(usernameInput: string, passwordInput: string): Promise<OAuthResult> {
  const username = str(usernameInput).trim();
  const password = str(passwordInput);
  if (!username || !password) throw new Error("请填写 pixiv 账号与密码");
  const result = await requestToken({ grant_type: "password", username, password });
  await setConfig("auth.account", username);
  return result;
}

export async function loginWithAccessToken(accessTokenInput: string): Promise<TokenSnapshot> {
  const accessToken = str(accessTokenInput).trim();
  if (!accessToken) throw new Error("请填写 access_token");
  const snapshot: TokenSnapshot = {
    accessToken,
    refreshToken: await getSavedRefreshToken(),
    // 手工粘贴的 token 通常 1 小时，先按 30 分钟用，401 时再走刷新
    expireAt: Date.now() + 30 * 60 * 1000,
    userId: "",
    userName: "",
    userAccount: "",
    userAvatar: "",
  };
  await writeTokenSnapshot(snapshot);
  return snapshot;
}

let refreshing: Promise<TokenSnapshot> | null = null;

/**
 * 取一个可用的 access_token。
 *
 * 顺序：进程内缓存 → cache 快照 → 用 refresh_token 换新的。
 * 都没有就抛 need-login 错误，宿主会弹插件自己声明的登录页。
 */
export async function ensureAccessToken(force = false): Promise<string> {
  const memory = readMemoryToken();
  if (!force && memory.token && memory.expireAt > Date.now() + TOKEN_EXPIRE_SKEW_MS) {
    return memory.token;
  }

  const snapshot = await readTokenSnapshot();
  if (!force && snapshot && snapshot.expireAt > Date.now() + TOKEN_EXPIRE_SKEW_MS) {
    return snapshot.accessToken;
  }

  const refreshToken = (snapshot?.refreshToken || (await getSavedRefreshToken())).trim();
  if (!refreshToken) {
    throw buildUnauthorizedError(PLUGIN_ID, "需要登录 pixiv 后才能搜索与浏览");
  }

  if (!refreshing) {
    refreshing = (async () => {
      const result = await loginWithRefreshToken(refreshToken);
      return result.snapshot;
    })().finally(() => {
      refreshing = null;
    });
  }

  try {
    const next = await refreshing;
    return next.accessToken;
  } catch (error) {
    const message = String((error as { message?: unknown } | null)?.message || error);
    // 断网/超时/被墙不是登录失效：保留 refresh_token，等网络恢复再试
    const networkLike = /fetch|network|timeout|abort|网络|超时|失败\s*\(/i.test(message);
    if (networkLike && !/401|invalid|无效|过期/.test(message)) {
      throw new Error(`登录状态暂时无法刷新（网络问题）：${message.slice(0, 80)}`);
    }
    // refresh_token 确实失效：清掉本地快照，让用户重新登录
    await dropTokenSnapshot();
    throw buildUnauthorizedError(PLUGIN_ID, "登录已过期，请重新登录 pixiv");
  }
}

export async function isLoggedIn(): Promise<boolean> {
  const memory = readMemoryToken();
  if (memory.token) return true;
  const snapshot = await readTokenSnapshot();
  if (snapshot?.accessToken) return true;
  return Boolean((await getSavedRefreshToken()).trim());
}

export async function clearAuth(): Promise<void> {
  await dropTokenSnapshot();
  await setConfig("auth.refreshToken", "");
}

/** 请求头：App API 只要少了 Referer / App-OS，很容易被判定成爬虫。 */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await ensureAccessToken();
  return { authorization: `Bearer ${token}` };
}
