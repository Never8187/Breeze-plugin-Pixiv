import type {
  ChapterPage,
  ChapterSummary,
  ComicListItem,
  ImageItem,
  MetadataListItem,
  OpenSearchAction,
  RecommendItem,
} from "breeze-plugin-kit";
import { PLUGIN_ID } from "./constants.ts";
import { canonicalizeImageUrl } from "./endpoint-pool.ts";
import {
  asArray,
  asObject,
  bool,
  formatDate,
  num,
  str,
  stripHtml,
  type PixivIllust,
  type PixivUser,
  type Unknown,
} from "./types.ts";

/** 画质偏好：original = 原图，large = 1200px 主图，medium = 540px。 */
export type Quality = "original" | "large" | "medium";

export function parseQuality(input: unknown): Quality {
  const value = str(input, "original");
  return value === "large" || value === "medium" ? value : "original";
}

function pickUrl(urls: Unknown, quality: Quality): string {
  const original = str(urls.original);
  const large = str(urls.large);
  const medium = str(urls.medium);
  const square = str(urls.square_medium);
  if (quality === "medium") return medium || large || original || square;
  if (quality === "large") return large || original || medium || square;
  return original || large || medium || square;
}

/** 取作品的每一页地址（已规范成 i.pximg.net 形式）。 */
export function extractPageUrls(illust: PixivIllust, quality: Quality): string[] {
  const metaPages = asArray(illust.meta_pages);
  if (metaPages.length > 0) {
    const urls = metaPages
      .map((page) => pickUrl(asObject(asObject(page).image_urls), quality))
      .map((url) => canonicalizeImageUrl(url))
      .filter(Boolean);
    if (urls.length > 0) return urls;
  }

  const single = str(asObject(illust.meta_single_page).original_image_url);
  if (single) return [canonicalizeImageUrl(single)];

  // 兜底：列表接口只有 image_urls，没有分页信息，只能当单页处理
  const fallback = pickUrl(asObject(illust.image_urls), quality);
  return fallback ? [canonicalizeImageUrl(fallback)] : [];
}

export function normalizeIllust(
  illust: PixivIllust,
  quality: Quality,
  pagesOverride?: string[],
): import("./types.ts").NormalizedIllust | null {
  const id = str(illust.id);
  if (!id) return null;
  const urls = asObject(illust.image_urls);
  const user = asObject(illust.user) as PixivUser;
  const avatarUrls = asObject(user.profile_image_urls);
  const series = asObject(illust.series);
  const tags = asArray(illust.tags)
    .map((tag) => {
      const obj = asObject(tag);
      return str(obj.translated_name).trim() || str(obj.name).trim();
    })
    .filter(Boolean);

  return {
    id,
    title: str(illust.title, `作品 ${id}`),
    caption: stripHtml(illust.caption),
    createDate: formatDate(illust.create_date),
    pageCount: num(illust.page_count, 0),
    width: num(illust.width, 0),
    height: num(illust.height, 0),
    xRestrict: num(illust.x_restrict, 0),
    sanityLevel: num(illust.sanity_level, 0),
    totalView: num(illust.total_view, 0),
    totalBookmarks: num(illust.total_bookmarks, 0),
    totalComments: num(illust.total_comments, 0),
    isBookmarked: bool(illust.is_bookmarked, false),
    aiType: num(illust.illust_ai_type, 0),
    coverUrl: canonicalizeImageUrl(pickUrl(urls, "large")),
    largeUrl: canonicalizeImageUrl(pickUrl(urls, "large")),
    squareUrl: canonicalizeImageUrl(pickUrl(urls, "medium")),
    originalUrl: canonicalizeImageUrl(
      str(asObject(illust.meta_single_page).original_image_url) || pickUrl(urls, "original"),
    ),
    pages: pagesOverride ?? extractPageUrls(illust, quality),
    userId: str(user.id),
    userName: str(user.name, "未知作者"),
    userAccount: str(user.account),
    userAvatar: canonicalizeImageUrl(str(avatarUrls.px_170x170 || avatarUrls.px_50x50)),
    tags,
    seriesId: str(series.id),
    seriesTitle: str(series.title),
    tools: asArray(illust.tools).map((tool) => str(tool)).filter(Boolean),
    isMuted: bool(illust.is_muted, false),
  };
}

export function makeImage(id: string, url: string, name: string): ImageItem {
  // 注意：url 必须是非空、格式正确的字符串；宿主不会用它下载，只做校验。
  // 真实图源由 fetchImageBytes 按镜像池重写后下载。
  return {
    id,
    url: url || `https://i.pximg.net/placeholder/${encodeURIComponent(id)}.jpg`,
    name,
    path: "",
    extern: {},
  };
}

export function openSearchAction(keyword: string, extern: Unknown = {}): OpenSearchAction {
  return { type: "openSearch", payload: { source: PLUGIN_ID, keyword, extern } };
}

function tagChips(tags: string[], limit = 6): MetadataListItem {
  return {
    type: "tag",
    name: "标签",
    value: tags.slice(0, limit).map((tag) => ({
      name: tag,
      onTap: openSearchAction(tag, { searchTarget: "partial_match_for_tags" }),
      extern: {},
    })),
  };
}

function authorChip(item: import("./types.ts").NormalizedIllust): MetadataListItem {
  return {
    type: "author",
    name: "作者",
    value: [
      {
        name: item.userName,
        onTap: openSearchAction(item.userName, { searchTarget: "partial_match_for_tags" }),
        extern: {},
      },
    ],
  };
}

/** 列表卡片（搜索结果 / 排行 / 首页分区共用）。 */
export function toComicListItem(item: import("./types.ts").NormalizedIllust): ComicListItem {
  const metadata: MetadataListItem[] = [authorChip(item)];
  if (item.tags.length > 0) metadata.push(tagChips(item.tags, 4));

  const subtitleParts: string[] = [item.userName];
  if (item.pageCount > 1) subtitleParts.push(`${item.pageCount}P`);
  if (item.xRestrict > 0) subtitleParts.push("R-18");

  return {
    source: PLUGIN_ID,
    id: item.id,
    title: item.title,
    subtitle: subtitleParts.filter(Boolean).join(" · "),
    finished: true,
    likesCount: item.totalBookmarks,
    viewsCount: item.totalView,
    updatedAt: item.createDate,
    cover: makeImage(`cover-${item.id}`, item.coverUrl, item.title),
    metadata,
    raw: { id: item.id, type: "illust" },
    extern: { illustId: item.id, seriesId: item.seriesId },
  };
}

export function toRecommendItem(item: import("./types.ts").NormalizedIllust): RecommendItem {
  const base = toComicListItem(item);
  return { ...base };
}

/** 章节：一个 pixiv 作品 = 一章（多页作品的多张图放在 pages 里）。 */
export function toChapterSummary(
  item: import("./types.ts").NormalizedIllust,
  order: number,
  groupTitle: string | null = null,
): ChapterSummary {
  return {
    id: item.id,
    requestId: item.id,
    logicalKey: `pixiv:${item.id}`,
    storageChapterId: `pixiv-${item.id}`,
    name: item.title,
    order,
    groupTitle,
    extern: { illustId: item.id, seriesId: item.seriesId },
  };
}

export function toChapterPages(item: import("./types.ts").NormalizedIllust): ChapterPage[] {
  const urls = item.pages.length > 0 ? item.pages : [item.largeUrl];
  return urls.map((url, index) => ({
    id: `${item.id}-p${index}`,
    name: `第 ${index + 1} 页`,
    path: "",
    url,
    extern: { index },
  }));
}
