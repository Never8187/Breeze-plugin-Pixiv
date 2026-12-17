import {
  DEFAULT_MIRROR_POOL,
  MIRROR_CACHE_TTL_MS,
  MIRROR_PROBE_PATH,
  ORIGIN_IMAGE_HOST,
  PROBE_CONCURRENCY,
  PROBE_TIMEOUT_MS,
} from "./constants.ts";
import { httpBinary } from "./http.ts";
import { cacheGetScoped, cacheSetScoped, getConfig } from "./state.ts";
import { str } from "./types.ts";

/**
 * 图片镜像池。
 *
 * 为什么需要它：pixiv 官方图床 `i.pximg.net` 在部分网络（尤其国内直连）不可达，
 * 社区有若干把主机名替换掉就能用的反代。插件的做法是：
 * 1. 章节里的图片 URL 永远保存「官方形式」（i.pximg.net），与镜像无关；
 * 2. 真正下载时按镜像池顺序重写主机名；
 * 3. 某台镜像失败就把它挪到队尾并持久化，下次优先试别的。
 */

export type MirrorStatus = "ok" | "dead" | "slow";

export type MirrorProbe = {
  baseUrl: string;
  status: MirrorStatus;
  latencyMs: number;
  reason: string;
};

const MIRROR_STATE_KEY = "net.mirrors";

export type MirrorState = {
  pool: string[];
  probes: MirrorProbe[];
  updatedAt: number;
};

export function normalizeBase(input: unknown): string {
  const raw = str(input).trim().replace(/\/+$/g, "");
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://${raw}`.replace(/\/+$/g, "");
}

/** 设置项里的镜像池是逗号/换行/空格分隔的字符串。 */
export function parseMirrorList(input: unknown): string[] {
  const raw = str(input).trim();
  const source = raw ? raw : DEFAULT_MIRROR_POOL.join(",");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of source.split(/[\s,;]+/)) {
    const base = normalizeBase(part);
    if (!base || seen.has(base)) continue;
    seen.add(base);
    out.push(base);
  }
  return out.length > 0 ? out : [...DEFAULT_MIRROR_POOL];
}

/**
 * 单台镜像探针。
 *
 * 判定规则与 JmComic 的「必须 200」不同：pixiv 图床对不存在的作品返回 404，
 * 但那依然说明镜像活着（TLS 通、服务端在响应）。所以：
 * - 任何 2xx/3xx/4xx → 可用
 * - 5xx → 降级（Cloudflare 521/522 之类，能用但大概率不好用）
 * - 超时 / 连接失败 / DNS 失败 → 不可用
 */
export async function probeMirror(
  baseInput: string,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<MirrorProbe> {
  const baseUrl = normalizeBase(baseInput);
  if (!baseUrl) {
    return { baseUrl: "", status: "dead", latencyMs: 0, reason: "empty" };
  }
  const start = Date.now();
  try {
    const res = await httpBinary(`${baseUrl}${MIRROR_PROBE_PATH}`, {
      timeoutMs,
      headers: { referer: "https://www.pixiv.net/" },
    });
    const latencyMs = Date.now() - start;
    if (res.status >= 500) {
      return { baseUrl, status: "slow", latencyMs, reason: `http=${res.status}` };
    }
    if (res.status >= 200 && res.status < 500) {
      return { baseUrl, status: "ok", latencyMs, reason: `http=${res.status}` };
    }
    return { baseUrl, status: "dead", latencyMs, reason: `http=${res.status}` };
  } catch (error) {
    const message = str((error as { message?: unknown } | null)?.message || error);
    return {
      baseUrl,
      status: "dead",
      latencyMs: Date.now() - start,
      reason: message.includes("abort") ? `timeout@${timeoutMs}ms` : message.slice(0, 60),
    };
  }
}

/** 有限并发探完整个池，避免一次打出十几个连接。 */
export async function probeAll(
  bases: string[],
  options: { timeoutMs?: number; concurrency?: number } = {},
): Promise<MirrorProbe[]> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? PROBE_CONCURRENCY);
  const queue = [...bases];
  const results: MirrorProbe[] = [];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) || 1 }, async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      results.push(await probeMirror(next, timeoutMs));
    }
  });
  await Promise.all(workers);
  // 保持输入顺序，便于展示
  const rank = new Map(results.map((item) => [item.baseUrl, item] as const));
  return bases.map(
    (base) =>
      rank.get(normalizeBase(base)) ?? {
        baseUrl: normalizeBase(base),
        status: "dead" as MirrorStatus,
        latencyMs: 0,
        reason: "unprobed",
      },
  );
}

/** 可用 → 降级 → 不可用，同级按延迟升序；dead 不入池。 */
export function orderMirrors(probes: MirrorProbe[]): string[] {
  const weight = (status: MirrorStatus) => (status === "ok" ? 0 : status === "slow" ? 1 : 2);
  return probes
    .filter((probe) => probe.status !== "dead" && probe.baseUrl)
    .slice()
    .sort((a, b) => weight(a.status) - weight(b.status) || a.latencyMs - b.latencyMs)
    .map((probe) => probe.baseUrl);
}

let probingPromise: Promise<MirrorState> | null = null;

async function readMirrorState(): Promise<MirrorState | null> {
  const raw = await cacheGetScoped<MirrorState>(MIRROR_STATE_KEY, MIRROR_CACHE_TTL_MS);
  if (!raw || typeof raw !== "object") return null;
  const pool = Array.isArray(raw.pool) ? raw.pool.map(normalizeBase).filter(Boolean) : [];
  if (pool.length === 0) return null;
  return {
    pool,
    probes: Array.isArray(raw.probes) ? (raw.probes as MirrorProbe[]) : [],
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

async function writeMirrorState(state: MirrorState): Promise<void> {
  await cacheSetScoped(MIRROR_STATE_KEY, state, MIRROR_CACHE_TTL_MS);
}

async function configuredBases(): Promise<string[]> {
  const configured = await getConfig<unknown>("net.mirrorPool", "");
  return parseMirrorList(configured);
}

/**
 * 取当前镜像池（首选在前）。
 *
 * - `force`: 无视缓存重新测速（设置页「重新测速镜像」按钮走这里）
 * - 有缓存且未过期：直接返回缓存池，不产生额外请求
 * - 没缓存：探一次并缓存；全部探死时退回配置顺序，至少让请求有机会试一遍
 */
export async function getMirrorPool(force = false): Promise<{ pool: string[]; probes: MirrorProbe[] }> {
  const bases = await configuredBases();
  if (!force) {
    const cached = await readMirrorState();
    if (cached) {
      // 配置变了（用户改了镜像池）就别用旧缓存
      const sameSet =
        cached.pool.length === bases.length && cached.pool.every((base) => bases.includes(base));
      if (sameSet) return { pool: cached.pool, probes: cached.probes };
    }
  }

  if (!probingPromise) {
    probingPromise = (async (): Promise<MirrorState> => {
      const probes = await probeAll(bases);
      const ordered = orderMirrors(probes);
      const pool = ordered.length > 0 ? ordered : [...bases];
      const state: MirrorState = { pool, probes, updatedAt: Date.now() };
      await writeMirrorState(state);
      return state;
    })().finally(() => {
      probingPromise = null;
    });
  }
  const state = await probingPromise;
  return { pool: state.pool, probes: state.probes };
}

/** 把失败镜像挪到队尾并持久化；池里只剩一台时不做任何事。 */
export async function markMirrorFailed(baseInput: string): Promise<string[]> {
  const failed = normalizeBase(baseInput);
  const state = (await readMirrorState()) ?? {
    pool: await configuredBases(),
    probes: [],
    updatedAt: Date.now(),
  };
  if (state.pool.length <= 1) return state.pool;
  if (!state.pool.includes(failed)) return state.pool;
  const rest = state.pool.filter((base) => base !== failed);
  const next: MirrorState = {
    pool: [...rest, failed],
    probes: state.probes,
    updatedAt: Date.now(),
  };
  await writeMirrorState(next);
  return next.pool;
}

/**
 * 把「官方形式」的图片地址重写成镜像地址。
 *
 * 官方形式：https://i.pximg.net/img-original/img/.../123_p0.png
 * 镜像形式：https://i.pixiv.re/img-original/img/.../123_p0.png
 */
export function rewriteToMirror(baseInput: string, canonicalUrl: string): string {
  const base = normalizeBase(baseInput);
  const url = str(canonicalUrl).trim();
  if (!url) return url;
  if (!base || base === ORIGIN_IMAGE_HOST) return url;
  if (url.startsWith(ORIGIN_IMAGE_HOST)) {
    return `${base}${url.slice(ORIGIN_IMAGE_HOST.length)}`;
  }
  // 已经是某个镜像域：剥掉协议+主机，留路径再挂到目标镜像
  const m = url.match(/^https?:\/\/[^/]+(\/.*)$/i);
  if (m && m[1]) return `${base}${m[1]}`;
  return url;
}

/** 把任意镜像地址还原成官方形式，保证内部只存一种坐标。 */
export function canonicalizeImageUrl(urlInput: unknown): string {
  const url = str(urlInput).trim();
  if (!url) return "";
  if (url.startsWith(ORIGIN_IMAGE_HOST)) return url;
  const m = url.match(/^https?:\/\/[^/]+(\/.*)$/i);
  const path = m && m[1] ? m[1] : "";
  // 只有保持官方路径结构的镜像才能无损还原（/img-original、/c/、/img-master ...）
  if (path.startsWith("/img-original/") || path.startsWith("/img-master/") || path.startsWith("/c/")) {
    return `${ORIGIN_IMAGE_HOST}${path}`;
  }
  return url;
}
