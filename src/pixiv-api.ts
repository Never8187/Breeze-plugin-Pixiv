import { buildUnauthorizedError } from "breeze-plugin-kit";
import {
  API_TIMEOUT_MS,
  APP_HEADERS,
  DEFAULT_API_BASE,
  PLUGIN_ID,
} from "./constants.ts";
import { ensureAccessToken, isLoggedIn } from "./auth.ts";
import { httpText } from "./http.ts";
import { cacheGetScoped, cacheSetScoped, getConfig } from "./state.ts";
import { asArray, asObject, num, str, type PixivIllust, type PixivPage, type Unknown } from "./types.ts";

/**
 * pixiv App API 客户端。
 *
 * 为什么不用 axios：宿主跑 QuickJS，`fetch` 是原生能力，额外打包 HTTP 库只是增大
 * bundle。这里只做三件事：拼 URL、加官方 App 头、401 时刷新 token 重试一次。
 */

const API_BASE_CACHE_KEY = "net.apiBaseActive";
const API_BASE_TTL = 60 * 60 * 1000;

export function parseApiBases(input: unknown): string[] {
  const raw = str(input).trim();
  const source = raw || DEFAULT_API_BASE;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of source.split(/[\s,;]+/)) {
    const value = part.trim().replace(/\/+$/g, "");
    if (!value) continue;
    const base = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    if (seen.has(base)) continue;
    seen.add(base);
    out.push(base);
  }
  return out.length > 0 ? out : [DEFAULT_API_BASE];
}

async function getApiBases(): Promise<string[]> {
  const configured = await getConfig<unknown>("net.apiBase", "");
  return parseApiBases(configured);
}

async function getPreferredBase(bases: string[]): Promise<string> {
  const cached = str(await cacheGetScoped<string>(API_BASE_CACHE_KEY, API_BASE_TTL));
  if (cached && bases.includes(cached)) return cached;
  return bases[0]!;
}

function buildQuery(params: Record<string, unknown> | undefined): string {
  if (!params) return "";
  const pairs: string[] = [];
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value === undefined || value === null || value === "") continue;
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.length > 0 ? `?${pairs.join("&")}` : "";
}

export type ApiError = Error & { status?: number; network?: boolean };

function apiError(message: string, status?: number, network = false): ApiError {
  const err = new Error(message) as ApiError;
  if (status !== undefined) err.status = status;
  if (network) err.network = true;
  return err;
}

/** 网络层/线路层失败：值得换个 API base 再试。 */
export function isRetryableApiError(error: unknown): boolean {
  const err = error as ApiError | null;
  if (!err) return false;
  if (err.network) return true;
  const status = num(err.status, 0);
  return status === 0 || status === 403 || status >= 500;
}

async function rawRequest(
  base: string,
  path: string,
  init: { method?: string; body?: string; withAuth: boolean },
): Promise<{ status: number; text: string; ok: boolean }> {
  const headers: Record<string, string> = { ...APP_HEADERS };
  if (init.body) headers["content-type"] = "application/x-www-form-urlencoded";
  if (init.withAuth) {
    headers.authorization = `Bearer ${await ensureAccessToken()}`;
  }
  try {
    const res = await httpText(`${base}${path}`, {
      method: init.method || "GET",
      headers,
      body: init.body,
      timeoutMs: API_TIMEOUT_MS,
    });
    return { status: res.status, text: res.text, ok: res.ok };
  } catch (error) {
    const message = str((error as { message?: unknown } | null)?.message || error);
    throw apiError(
      message.includes("abort") ? "请求超时，请检查网络或换一个 API 反代" : `网络错误：${message.slice(0, 80)}`,
      0,
      true,
    );
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export type ApiRequestOptions = {
  method?: "GET" | "POST";
  form?: Record<string, unknown>;
  /** 这个接口是否必须登录；true 且未登录时直接抛 need-login。 */
  requireAuth?: boolean;
};

/**
 * 发一次 API 请求。
 *
 * - 401：强制刷新 token 后重试一次，仍失败就抛 need-login
 * - 403/5xx/网络错误：换下一个 API base 重试（自建反代挂掉时能自动降级）
 */
export async function apiRequest(path: string, options: ApiRequestOptions = {}): Promise<unknown> {
  const needAuth = options.requireAuth !== false;
  const method = options.method || "GET";
  const body =
    options.form && method === "POST"
      ? Object.keys(options.form)
          .filter((key) => options.form![key] !== undefined && options.form![key] !== null)
          .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(options.form![key]))}`)
          .join("&")
      : undefined;

  if (needAuth && !(await isLoggedIn())) {
    throw buildUnauthorizedError(PLUGIN_ID, "需要登录 pixiv 后才能使用该功能");
  }

  const bases = await getApiBases();
  const preferred = await getPreferredBase(bases);
  const ordered = [preferred, ...bases.filter((base) => base !== preferred)];

  let lastError: unknown = null;
  let authRetried = false;

  for (const base of ordered) {
    try {
      const res = await rawRequest(base, path, { method, body, withAuth: needAuth });
      if (res.status === 401) {
        if (!authRetried) {
          authRetried = true;
          await ensureAccessToken(true);
          // 用刷新后的 token 在同一 base 上重试
          const retry = await rawRequest(base, path, { method, body, withAuth: needAuth });
          if (retry.status === 401) {
            throw buildUnauthorizedError(PLUGIN_ID, "登录已过期，请重新登录 pixiv");
          }
          if (retry.ok) {
            await cacheSetScoped(API_BASE_CACHE_KEY, base, API_BASE_TTL);
            return parseJson(retry.text);
          }
          throw apiError(`服务器响应异常 (${retry.status})`, retry.status);
        }
        throw buildUnauthorizedError(PLUGIN_ID, "登录已过期，请重新登录 pixiv");
      }

      if (!res.ok) {
        const error = apiError(`pixiv 接口异常 (${res.status})`, res.status);
        if (!isRetryableApiError(error)) throw error;
        lastError = error;
        continue;
      }

      const parsed = parseJson(res.text);
      if (parsed === null) {
        lastError = apiError("接口返回不是 JSON（多半是反代挂到了错误页面）", res.status, true);
        continue;
      }
      await cacheSetScoped(API_BASE_CACHE_KEY, base, API_BASE_TTL);
      return parsed;
    } catch (error) {
      if ((error as { type?: string })?.type === "unauthorized") throw error;
      if (!isRetryableApiError(error)) throw error;
      lastError = error;
    }
  }

  if (lastError) throw lastError;
  throw apiError("请求失败");
}

/** 把 API 返回里的 `next_url`（绝对地址，指向 app-api.pixiv.net）收敛成相对路径。 */
export function nextPathOf(nextUrl: unknown): string {
  const raw = str(nextUrl).trim();
  if (!raw) return "";
  const m = raw.match(/^https?:\/\/[^/]+(\/.*)$/i);
  return m && m[1] ? m[1] : raw.startsWith("/") ? raw : "";
}

function pageOf<T>(parsed: unknown, mapper: (item: unknown) => T): PixivPage<T> {
  const obj = asObject(parsed);
  const illusts = asArray(obj.illusts);
  return {
    items: illusts.map(mapper),
    nextUrl: nextPathOf(obj.next_url),
  };
}

export type IllustPage = PixivPage<PixivIllust>;

export async function searchIllust(params: {
  word: string;
  searchTarget?: string;
  sort?: string;
  offset?: number;
  filter?: string;
}): Promise<IllustPage> {
  const query = buildQuery({
    word: params.word,
    search_target: params.searchTarget || "partial_match_for_tags",
    sort: params.sort || "date_desc",
    filter: params.filter || "for_ios",
    offset: params.offset || 0,
  });
  const parsed = await apiRequest(`/v1/search/illust${query}`);
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function rankingIllust(params: {
  mode?: string;
  date?: string;
  offset?: number;
  filter?: string;
}): Promise<IllustPage> {
  const query = buildQuery({
    mode: params.mode || "day",
    date: params.date || "",
    filter: params.filter || "for_ios",
    offset: params.offset || 0,
  });
  const parsed = await apiRequest(`/v1/illust/ranking${query}`);
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function recommendedIllust(params: { offset?: number; filter?: string }): Promise<IllustPage> {
  const query = buildQuery({
    include_ranking_illusts: "true",
    include_privacy_policy: "false",
    filter: params.filter || "for_ios",
    offset: params.offset || 0,
  });
  const parsed = await apiRequest(`/v1/illust/recommended${query}`);
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function followIllust(params: { restrict?: string; offset?: number }): Promise<IllustPage> {
  const query = buildQuery({ restrict: params.restrict || "public", offset: params.offset || 0 });
  const parsed = await apiRequest(`/v1/illust/follow${query}`, { requireAuth: true });
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function illustDetail(illustId: string): Promise<PixivIllust> {
  const parsed = await apiRequest(`/v1/illust/detail?illust_id=${encodeURIComponent(illustId)}`);
  return asObject(asObject(parsed).illust) as PixivIllust;
}

export async function illustSeries(illustId: string): Promise<{ detail: Unknown; illusts: PixivIllust[] }> {
  const parsed = await apiRequest(`/v1/illust/series?illust_id=${encodeURIComponent(illustId)}`);
  const obj = asObject(parsed);
  return {
    detail: asObject(obj.illust_series_detail),
    illusts: asArray(obj.illusts).map((item) => asObject(item) as PixivIllust),
  };
}

export async function illustRelated(illustId: string): Promise<IllustPage> {
  const parsed = await apiRequest(
    `/v1/illust/related?illust_id=${encodeURIComponent(illustId)}&filter=for_ios`,
  );
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function illustComments(params: {
  illustId: string;
  offset?: number;
  includeReplies?: boolean;
}): Promise<{ comments: Unknown[]; nextUrl: string }> {
  const query = buildQuery({
    illust_id: params.illustId,
    offset: params.offset || 0,
    include_replies: params.includeReplies === false ? "false" : "true",
  });
  const parsed = await apiRequest(`/v1/illust/comments${query}`, { requireAuth: true });
  const obj = asObject(parsed);
  return {
    comments: asArray(obj.comments).map((item) => asObject(item)),
    nextUrl: nextPathOf(obj.next_url),
  };
}

export async function userDetail(userId: string): Promise<{ user: Unknown; profile: Unknown }> {
  const parsed = await apiRequest(`/v1/user/detail?user_id=${encodeURIComponent(userId)}`);
  const obj = asObject(parsed);
  return { user: asObject(obj.user), profile: asObject(obj.profile) };
}

export async function userBookmarks(
  userId: string,
  params: { restrict?: string; offset?: number; tag?: string },
): Promise<IllustPage> {
  const query = buildQuery({
    user_id: userId,
    restrict: params.restrict || "public",
    offset: params.offset || 0,
    tag: params.tag || "",
  });
  const parsed = await apiRequest(`/v1/user/bookmarks/illust${query}`, { requireAuth: true });
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function userIllusts(
  userId: string,
  params: { type?: string; offset?: number; filter?: string },
): Promise<IllustPage> {
  const query = buildQuery({
    user_id: userId,
    type: params.type || "illust",
    filter: params.filter || "for_ios",
    offset: params.offset || 0,
  });
  const parsed = await apiRequest(`/v1/user/illusts${query}`);
  return pageOf(parsed, (item) => asObject(item) as PixivIllust);
}

export async function addBookmark(illustId: string, restrict: string): Promise<unknown> {
  return apiRequest("/v2/illust/bookmark/add", {
    method: "POST",
    form: { illust_id: illustId, restrict },
    requireAuth: true,
  });
}

export async function deleteBookmark(illustId: string): Promise<unknown> {
  return apiRequest("/v2/illust/bookmark/delete", {
    method: "POST",
    form: { illust_id: illustId },
    requireAuth: true,
  });
}

/** 当前登录用户 id（来自 token 快照，登录后才有）。 */
export async function currentUserId(): Promise<string> {
  const { readTokenSnapshot } = await import("./state.ts");
  const snapshot = await readTokenSnapshot();
  return str(snapshot?.userId);
}
