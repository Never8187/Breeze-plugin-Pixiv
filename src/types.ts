/**
 * pixiv App API 的宽松类型与安全取值工具。
 *
 * API 返回随版本变化，这里只声明会用到的字段，其余走 `unknown` + 防御式读取，
 * 任何字段缺失都不应该让整页崩掉。
 */

export type Unknown = Record<string, unknown>;

export type PixivImageUrls = {
  square_medium?: string;
  medium?: string;
  large?: string;
  original?: string;
};

export type PixivMetaPage = {
  image_urls?: PixivImageUrls;
};

export type PixivTag = {
  name?: string;
  translated_name?: string | null;
};

export type PixivUser = {
  id?: string | number;
  name?: string;
  account?: string;
  profile_image_urls?: PixivImageUrls;
  is_followed?: boolean;
};

export type PixivSeries = {
  id?: string | number;
  title?: string;
};

export type PixivIllust = {
  id?: string | number;
  title?: string;
  type?: string;
  caption?: string;
  create_date?: string;
  page_count?: number;
  width?: number;
  height?: number;
  x_restrict?: number;
  sanity_level?: number;
  total_view?: number;
  total_bookmarks?: number;
  total_comments?: number;
  is_bookmarked?: boolean;
  visible?: boolean;
  is_muted?: boolean;
  illust_ai_type?: number;
  image_urls?: PixivImageUrls;
  meta_single_page?: { original_image_url?: string };
  meta_pages?: PixivMetaPage[];
  user?: PixivUser;
  tags?: PixivTag[];
  series?: PixivSeries | null;
  tools?: string[];
};

export type PixivProfile = {
  webpage?: string | null;
  total_illusts?: number;
  total_manga?: number;
  total_novel_series?: number;
  total_follow_users?: number;
};

export type PixivComment = {
  id?: string | number;
  comment?: string;
  date?: string;
  user?: PixivUser;
  has_replies?: boolean;
  parent_comment?: { id?: string | number } | null;
};

export type PixivPage<T> = {
  items: T[];
  nextUrl: string;
};

export type NormalizedIllust = {
  id: string;
  title: string;
  caption: string;
  createDate: string;
  pageCount: number;
  width: number;
  height: number;
  xRestrict: number;
  sanityLevel: number;
  totalView: number;
  totalBookmarks: number;
  totalComments: number;
  isBookmarked: boolean;
  aiType: number;
  coverUrl: string;
  largeUrl: string;
  squareUrl: string;
  originalUrl: string;
  pages: string[];
  userId: string;
  userName: string;
  userAccount: string;
  userAvatar: string;
  tags: string[];
  seriesId: string;
  seriesTitle: string;
  tools: string[];
  isMuted: boolean;
};

export function asObject(value: unknown): Unknown {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Unknown) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  const text = String(value);
  return text === "undefined" || text === "null" ? fallback : text;
}

export function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function bool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1) return true;
  if (value === "false" || value === 0) return false;
  return fallback;
}

/** pixiv 的 caption 是 HTML 片段，阅读器只显示纯文本。 */
export function stripHtml(value: unknown): string {
  const text = str(value);
  if (!text) return "";
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

/** 统一成 `YYYY-MM-DD HH:mm`，宿主只做展示。 */
export function formatDate(value: unknown): string {
  const raw = str(value);
  if (!raw) return "";
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  return raw.slice(0, 16).replace("T", " ");
}

/** 从任意 URL 里取「主机名之后」的部分，用于把官方链接锚定到当前 API base。 */
export function urlPathOf(url: string): string {
  const text = str(url);
  if (!text) return "";
  const m = text.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+(\/.*)$/);
  return m && m[1] ? m[1] : text.startsWith("/") ? text : `/${text}`;
}
