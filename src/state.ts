import { cache, pluginConfig } from "breeze-plugin-kit";
import { MIRROR_CACHE_TTL_MS } from "./constants.ts";
import { asObject, num, str, type Unknown } from "./types.ts";

/**
 * 持久化配置（跨重启）与进程内缓存（随宿主进程）的统一入口。
 *
 * 约定：
 * - 长期数据（token、镜像池、画质偏好）走 pluginConfig
 * - 短期数据（access_token、作品元数据、镜像测速结果）走 cache
 * - 所有 key 带 `pv::` 前缀，避免和其他插件撞车
 */
const KEY_PREFIX = "pv::";

function scoped(key: string): string {
  return `${KEY_PREFIX}${key}`;
}

/**
 * 解出配置值。
 *
 * 宿主 Dart 端 `save` 时会尝试 jsonDecode：成功则把解码后的值存进库，
 * 失败（比如裸字符串）则存原字符串。所以 load 回来的 `value` 可能是对象，
 * 也可能是一段仍需要再解析一次的 JSON 文本——两种都要能读。
 */
function decodeValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text) return text;
  const first = text[0];
  if (first === "{" || first === "[" || first === '"') {
    try {
      return JSON.parse(text);
    } catch {
      return value;
    }
  }
  return value;
}

/** pluginConfig.load 返回 `{"ok":true,"value":...}`；这里统一拆信封并解码。 */
export async function getConfig<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await pluginConfig.load(scoped(key), "");
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    const env = asObject(parsed);
    const value = "value" in env ? env.value : parsed;
    const decoded = decodeValue(value);
    return decoded === undefined || decoded === null || decoded === "" ? fallback : (decoded as T);
  } catch {
    return fallback;
  }
}

export async function setConfig(key: string, value: unknown): Promise<void> {
  try {
    await pluginConfig.save(scoped(key), JSON.stringify(value));
  } catch (error) {
    console.warn("[pixiv] setConfig failed", key, error);
  }
}

export async function getConfigString(key: string, fallback = ""): Promise<string> {
  return str(await getConfig<unknown>(key, fallback), fallback);
}

export async function getConfigBool(key: string, fallback: boolean): Promise<boolean> {
  const value = await getConfig<unknown>(key, fallback);
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

/** 带 TTL 的缓存包装。 */
export async function cacheGetScoped<T>(key: string, ttlMs: number): Promise<T | null> {
  // ttlMs 只用于调用方表达意图；真实过期时间在写入时已经烙进信封
  void ttlMs;
  const raw = (await cache.get(scoped(key), null)) as unknown;
  const env = asObject(raw);
  if (!("value" in env)) return null;
  const expireAt = num(env.expireAt, 0);
  if (!expireAt || Date.now() > expireAt) {
    await cacheDeleteScoped(key);
    return null;
  }
  return env.value as T;
}

export async function cacheSetScoped(key: string, value: unknown, ttlMs: number): Promise<void> {
  try {
    await cache.set(scoped(key), { value, expireAt: Date.now() + ttlMs });
  } catch (error) {
    console.warn("[pixiv] cache set failed", key, error);
  }
}

export async function cacheDeleteScoped(key: string): Promise<void> {
  try {
    await cache.delete(scoped(key));
  } catch {
    /* ignore */
  }
}

export async function cacheClearAll(keys: string[]): Promise<void> {
  for (const key of keys) {
    await cacheDeleteScoped(key);
  }
}

/** 进程内的 access_token，避免每次请求都读缓存。 */
let memoryToken = "";
let memoryTokenExpireAt = 0;

export function readMemoryToken(): { token: string; expireAt: number } {
  return { token: memoryToken, expireAt: memoryTokenExpireAt };
}

export function writeMemoryToken(token: string, expireAt: number): void {
  memoryToken = token;
  memoryTokenExpireAt = expireAt;
}

export function clearMemoryToken(): void {
  memoryToken = "";
  memoryTokenExpireAt = 0;
}

export type TokenSnapshot = {
  accessToken: string;
  refreshToken: string;
  expireAt: number;
  userId: string;
  userName: string;
  userAccount: string;
  userAvatar: string;
};

export const TOKEN_CACHE_KEY = "auth.token";
export const TOKEN_CACHE_TTL = MIRROR_CACHE_TTL_MS * 24;

export async function readTokenSnapshot(): Promise<TokenSnapshot | null> {
  const raw = await cacheGetScoped<TokenSnapshot>(TOKEN_CACHE_KEY, TOKEN_CACHE_TTL);
  if (!raw || typeof raw !== "object") return null;
  const snap = raw as Partial<TokenSnapshot>;
  const accessToken = str(snap.accessToken);
  const expireAt = num(snap.expireAt, 0);
  if (!accessToken) return null;
  return {
    accessToken,
    refreshToken: str(snap.refreshToken),
    expireAt,
    userId: str(snap.userId),
    userName: str(snap.userName),
    userAccount: str(snap.userAccount),
    userAvatar: str(snap.userAvatar),
  };
}

export async function writeTokenSnapshot(snapshot: TokenSnapshot): Promise<void> {
  writeMemoryToken(snapshot.accessToken, snapshot.expireAt);
  await cacheSetScoped(TOKEN_CACHE_KEY, snapshot, TOKEN_CACHE_TTL);
}

export async function dropTokenSnapshot(): Promise<void> {
  clearMemoryToken();
  await cacheDeleteScoped(TOKEN_CACHE_KEY);
}

/** 运行时状态转储（设置页的「诊断」能力用）。 */
export type RuntimeInfo = Unknown;
