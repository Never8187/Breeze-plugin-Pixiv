/**
 * 宿主 fetch 的薄封装。
 *
 * 注意（Breeze 运行时约定）：
 * - 二进制响应必须带 `x-rquickjs-host-offload-binary-v1: 1`，否则宿主会做字符串化预处理
 * - `arrayBuffer()` 的 byteOffset 可能非 0，构造 Uint8Array 时必须带 offset
 * - QuickJS 里没有 Node 的 http 模块，也不要依赖 axios 之类的包
 */

export type HttpResult = {
  status: number;
  ok: boolean;
  text: string;
  url: string;
};

export type BinaryResult = {
  status: number;
  ok: boolean;
  bytes: Uint8Array;
  url: string;
};

export const BINARY_HEADER = "x-rquickjs-host-offload-binary-v1";

let requestSeq = 0;

function abortSignal(timeoutMs: number): AbortSignal | undefined {
  if (!(timeoutMs > 0)) return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function mergeHeaders(base: Record<string, string>, extra?: Record<string, string>) {
  return { ...base, ...(extra || {}) };
}

/** 文本请求（JSON 也走这里，避免宿主对非 JSON 内容做多余处理）。 */
export async function httpText(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<HttpResult> {
  requestSeq += 1;
  const res = await fetch(url, {
    method: init.method || "GET",
    headers: mergeHeaders({}, init.headers),
    body: init.body,
    signal: abortSignal(init.timeoutMs ?? 15000),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, text, url };
}

/** 二进制请求：必须带 offload 头，返回的字节已按 byteOffset 修正。 */
export async function httpBinary(
  url: string,
  init: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<BinaryResult> {
  requestSeq += 1;
  const res = await fetch(url, {
    method: "GET",
    headers: mergeHeaders({ [BINARY_HEADER]: "1", accept: "image/*,*/*;q=0.8" }, init.headers),
    signal: abortSignal(init.timeoutMs ?? 30000),
  });
  const buffer = await res.arrayBuffer();
  // arrayBuffer() 底层可能带偏移（宿主实现差异），必须显式按 offset 切片
  const view = buffer as unknown as { byteOffset?: number; byteLength: number };
  const offset = typeof view.byteOffset === "number" ? view.byteOffset : 0;
  const bytes = new Uint8Array(buffer as ArrayBuffer, offset, view.byteLength);
  return { status: res.status, ok: res.ok, bytes, url };
}

export function lastRequestSeq(): number {
  return requestSeq;
}
