import {
  buildLoginBundle,
  buildUnauthorizedError,
  flutterTools,
  readLoginValues,
} from "breeze-plugin-kit";
import type {
  ActionItem,
  AdvancedSearchContract,
  CapabilitiesBundleContract,
  ChapterContentContract,
  ChapterSummary,
  ComicDetailContract,
  ComicDetailNormal,
  ComicListItem,
  ComicListSceneBundleContract,
  ComicPagedListContract,
  CommentFeedContract,
  CommentItem,
  DownloadConcurrencyResult,
  FavoriteWorkflowContinuePayload,
  FavoriteWorkflowResult,
  FavoriteWorkflowStartPayload,
  FetchImageBytesPayload,
  FilterBundleContract,
  FunctionPageContract,
  GetFunctionPagePayload,
  InfoContract,
  LoginBundleContract,
  LoginSubmitPayload,
  LoginSubmitResult,
  MetadataListItem,
  PluginCloudFavoritePagesBundleContract,
  PluginHomePagesBundleContract,
  PreviewContentContract,
  PreviewPayload,
  ReadSnapshotContract,
  ReadSnapshotPayload,
  RecommendItem,
  SearchComicPayload,
  SearchResultContract,
  SettingsBundleContract,
  ToggleLikePayload,
  UserInfoBundleContract,
} from "breeze-plugin-kit";

import {
  DEFAULT_API_BASE,
  DEFAULT_MIRROR_POOL,
  ILLUST_CACHE_TTL_MS,
  IMAGE_TIMEOUT_MS,
  PLUGIN_ID,
  PLUGIN_VERSION,
  WEB_ILLUST_URL,
} from "./constants.ts";
import {
  clearAuth,
  getSavedRefreshToken,
  isLoggedIn,
  loginWithPassword,
  loginWithRefreshToken,
} from "./auth.ts";
import {
  canonicalizeImageUrl,
  getMirrorPool,
  markMirrorFailed,
  parseMirrorList,
  probeAll,
  rewriteToMirror,
} from "./endpoint-pool.ts";
import {
  buildBookmarkFilterBundle,
  buildBookmarkScene,
  buildFollowScene,
  buildRankingFilterBundle,
  buildRankingScene,
  buildRecommendScene,
  buildUserWorksScene,
  buildAdvancedSearchScheme,
  externStr,
} from "./filters.ts";
import { buildDefaultScene, buildPluginInfo } from "./get-info.ts";
import { httpBinary } from "./http.ts";
import {
  makeImage,
  normalizeIllust,
  openSearchAction,
  parseQuality,
  toChapterPages,
  toChapterSummary,
  toComicListItem,
  toRecommendItem,
  type Quality,
} from "./mappers.ts";
import {
  addBookmark,
  currentUserId,
  deleteBookmark,
  followIllust,
  illustComments,
  illustDetail,
  illustRelated,
  illustSeries,
  rankingIllust,
  recommendedIllust,
  searchIllust,
  userBookmarks,
  userDetail,
  userIllusts,
} from "./pixiv-api.ts";
import {
  cacheDeleteScoped,
  cacheGetScoped,
  cacheSetScoped,
  getConfig,
  getConfigString,
} from "./state.ts";
import { asObject, formatDate, num, str, type NormalizedIllust, type Unknown } from "./types.ts";

/**
 * Breeze pixiv 插件入口。
 *
 * 设计要点：
 * 1. 一切数据请求都走 `/v1/*` App API，需要 access_token；
 * 2. 图片 URL 在插件内部只保存官方形式（i.pximg.net），下载时才按镜像池重写主机名；
 * 3. 作品 = 漫画，作品内的多页图 = 章节的 pages，系列作按「系列」分组。
 */

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

async function qualityPref(): Promise<Quality> {
  return parseQuality(await getConfig<unknown>("content.quality", "original"));
}

function asStringMap(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function openWebAction(title: string, url: string) {
  return { type: "openWeb" as const, payload: { title, url } };
}

// ---------------------------------------------------------------------------
// 作品缓存与章节装配
// ---------------------------------------------------------------------------

async function loadIllustItem(illustId: string): Promise<NormalizedIllust> {
  const quality = await qualityPref();
  const cacheKey = `illust:${illustId}:${quality}`;
  const cached = await cacheGetScoped<NormalizedIllust>(cacheKey, ILLUST_CACHE_TTL_MS);
  if (cached && cached.id) return cached;

  const detail = await illustDetail(illustId);
  const item = normalizeIllust(detail, quality);
  if (!item) throw new Error(`作品不存在或已被删除：${illustId}`);
  await cacheSetScoped(cacheKey, item, ILLUST_CACHE_TTL_MS);
  return item;
}

type ChapterList = {
  chapters: ChapterSummary[];
  index: number;
};

/**
 * 章节列表：单篇作品只有一章；属于系列（series）时把同系列作品全部列出来，
 * 用 groupTitle 分组，`order` 全局唯一。
 */
async function loadChapterList(current: NormalizedIllust): Promise<ChapterList> {
  const seriesId = current.seriesId;
  if (!seriesId) {
    return { chapters: [toChapterSummary(current, 1)], index: 1 };
  }

  const cacheKey = `series:${seriesId}`;
  type SeriesSnapshot = { items: NormalizedIllust[] };
  let snapshot = await cacheGetScoped<SeriesSnapshot>(cacheKey, ILLUST_CACHE_TTL_MS);
  if (!snapshot || !Array.isArray(snapshot.items) || snapshot.items.length === 0) {
    const quality = await qualityPref();
    const result = await illustSeries(current.id);
    const items = result.illusts
      .map((illust) => normalizeIllust(illust, quality))
      .filter((item): item is NormalizedIllust => Boolean(item));
    snapshot = { items };
    await cacheSetScoped(cacheKey, snapshot, ILLUST_CACHE_TTL_MS);
  }

  // 系列里可能没有当前作品（接口偶尔只回部分），补进去再排序
  const items = snapshot.items.slice();
  if (!items.some((item) => item.id === current.id)) items.push(current);
  items.sort((a, b) => (a.createDate < b.createDate ? -1 : a.createDate > b.createDate ? 1 : 0));

  const chapters: ChapterSummary[] = items.map((item, i) =>
    toChapterSummary(item, i + 1, current.seriesTitle || "系列"),
  );
  const index = Math.max(1, items.findIndex((item) => item.id === current.id) + 1);
  return { chapters, index };
}

function comicHeader(item: NormalizedIllust) {
  return {
    id: item.id,
    source: PLUGIN_ID,
    title: item.title,
    extern: { illustId: item.id, seriesId: item.seriesId },
  };
}

// ---------------------------------------------------------------------------
// 图片下载（镜像池 + 故障转移）
// ---------------------------------------------------------------------------

function isImageNetworkFailure(error: unknown): boolean {
  const message = str((error as { message?: unknown } | null)?.message || error).toLowerCase();
  return (
    message.includes("abort") ||
    message.includes("timeout") ||
    message.includes("network") ||
    message.includes("failed") ||
    message.includes("dns") ||
    message.includes("econn")
  );
}

/**
 * 阅读/下载时的图片获取。
 *
 * 传入的 `url` 是章节里保存的官方地址；这里按镜像池顺序重写成镜像地址逐个尝试，
 * 网络层失败就把该镜像挪到队尾（下次优先用别的），作品本身 404 则直接报错。
 */
async function fetchImageBytes({
  url = "",
  timeoutMs = IMAGE_TIMEOUT_MS,
}: FetchImageBytesPayload = {}): Promise<Uint8Array<ArrayBufferLike>> {
  const canonical = canonicalizeImageUrl(url);
  if (!canonical) throw new Error("图片地址为空");

  const { pool } = await getMirrorPool(false);
  const mirrors = pool.length > 0 ? pool : parseMirrorList(await getConfig<unknown>("net.mirrorPool", ""));
  const attemptTimeout = Math.max(3000, num(timeoutMs, IMAGE_TIMEOUT_MS));

  let lastError: unknown = null;
  for (const base of mirrors) {
    const target = rewriteToMirror(base, canonical);
    try {
      const res = await httpBinary(target, {
        timeoutMs: attemptTimeout,
        headers: { referer: "https://www.pixiv.net/" },
      });
      if (res.ok && res.bytes.byteLength > 0) {
        return res.bytes;
      }
      if (res.status === 403 || res.status === 404 || res.status === 410) {
        // 作品图本身不在了（或镜像拒绝对外）→ 换镜像也没意义的只有 404
        if (res.status === 404 || res.status === 410) {
          throw new ImageGoneError(`图片不存在（${res.status}）：${target}`);
        }
      }
      if (res.status >= 500) {
        await markMirrorFailed(base);
        lastError = new Error(`镜像异常 (${res.status})`);
        continue;
      }
      lastError = new Error(`图片下载失败 (${res.status})`);
    } catch (error) {
      if (error instanceof ImageGoneError) throw error;
      if (isImageNetworkFailure(error)) {
        await markMirrorFailed(base);
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  const message = str((lastError as { message?: unknown } | null)?.message || lastError);
  throw new Error(`所有图片镜像均失效${message ? `：${message}` : ""}，请在插件设置里调整镜像池`);
}

class ImageGoneError extends Error {}

// ---------------------------------------------------------------------------
// 生命周期与插件信息
// ---------------------------------------------------------------------------

async function init() {
  // 不做网络请求：init 会在热更新后重跑，重活留给真正需要的接口
  return { source: PLUGIN_ID, data: { ok: true } };
}

async function getInfo(): Promise<InfoContract> {
  return buildPluginInfo();
}

async function getPluginDetail() {
  return {
    source: PLUGIN_ID,
    data: {
      creator: { name: "Never8187", describe: "社区维护的 pixiv 图源插件", iconUrl: "https://raw.githubusercontent.com/Never8187/Breeze-plugin-Pixiv/main/assets/icon.png" },
      describe: [
        "## pixiv 插件",
        "",
        "- 数据来自 pixiv App API，需要登录（设置 → 账号 → refresh_token）。",
        "- 图片默认走社区镜像（i.pixiv.re / pixiv.nl / pximg.eu.org），可在设置里改成自己的反代或官方直连。",
        "- 镜像池首次使用会自动测速并缓存 30 分钟；某台失败会自动挪到队尾。",
        "",
        "### 为什么必须登录",
        "",
        "pixiv 的搜索、排行、作品详情都要求 Bearer token，游客态连搜索页都进不去，",
        "所以插件不做「匿名浏览」的假象，直接走官方登录流程。",
      ].join("\n"),
    },
  };
}

// ---------------------------------------------------------------------------
// 搜索
// ---------------------------------------------------------------------------

const PIXIV_PAGE_SIZE = 30;

async function searchComic(payload: SearchComicPayload = {}): Promise<SearchResultContract> {
  const extern = asStringMap(payload.extern);
  const keyword = str(payload.keyword ?? extern.keyword).trim();
  const page = Math.max(1, num(payload.page, 1));
  const searchTarget = externStr(extern, "searchTarget", "partial_match_for_tags");
  const sort = externStr(extern, "sort", "date_desc");

  const buildResult = (items: ComicListItem[], hasReachedMax: boolean, nextUrl: string): SearchResultContract => {
    const paging = {
      page,
      pages: hasReachedMax ? page : page + 1,
      total: items.length,
      hasReachedMax,
    };
    return {
      source: PLUGIN_ID,
      extern: { keyword, searchTarget, sort, currentUrl: "", nextUrl, prevUrl: "" },
      scheme: { version: "1.0.0", type: "searchResult", source: PLUGIN_ID, list: "comicGrid" },
      data: { paging, items },
      paging,
      items,
    };
  };

  if (!keyword) {
    return buildResult([], true, "");
  }

  const quality = await qualityPref();
  const result = await searchIllust({
    word: keyword,
    searchTarget,
    sort,
    offset: (page - 1) * PIXIV_PAGE_SIZE,
  });
  const items = result.items
    .map((illust) => normalizeIllust(illust, quality))
    .filter((item): item is NormalizedIllust => Boolean(item))
    .map(toComicListItem);

  const hasReachedMax = !result.nextUrl || items.length < PIXIV_PAGE_SIZE;
  return buildResult(items, hasReachedMax, result.nextUrl);
}

// ---------------------------------------------------------------------------
// 详情
// ---------------------------------------------------------------------------

function buildMetadata(item: NormalizedIllust): MetadataListItem[] {
  const metadata: MetadataListItem[] = [];
  metadata.push({
    type: "author",
    name: "作者",
    value: [
      {
        name: item.userName,
        onTap: openSearchAction(item.userName, { searchTarget: "partial_match_for_tags" }),
        extern: {},
      },
    ],
  });
  if (item.tags.length > 0) {
    metadata.push({
      type: "tag",
      name: "标签",
      value: item.tags.slice(0, 12).map((tag) => ({
        name: tag,
        onTap: openSearchAction(tag, { searchTarget: "partial_match_for_tags" }),
        extern: {},
      })),
    });
  }
  const info: ActionItem[] = [];
  info.push({ name: `${item.pageCount}P`, onTap: null, extern: {} });
  if (item.width && item.height) info.push({ name: `${item.width}×${item.height}`, onTap: null, extern: {} });
  if (item.xRestrict > 0) info.push({ name: "R-18", onTap: null, extern: {} });
  if (item.createDate) info.push({ name: item.createDate, onTap: null, extern: {} });
  metadata.push({ type: "info", name: "信息", value: info });
  return metadata;
}

async function getComicDetail(payload: { comicId?: string; extern?: Unknown } = {}): Promise<ComicDetailContract> {
  const comicId = str(payload.comicId ?? asStringMap(payload.extern).comicId);
  if (!comicId) throw new Error("缺少 comicId");

  const item = await loadIllustItem(comicId);
  const { chapters } = await loadChapterList(item);

  let recommend: RecommendItem[] = [];
  try {
    const quality = await qualityPref();
    const related = await illustRelated(comicId);
    recommend = related.items
      .map((illust) => normalizeIllust(illust, quality))
      .filter((entry): entry is NormalizedIllust => entry !== null && entry.id !== comicId)
      .slice(0, 12)
      .map(toRecommendItem);
  } catch (error) {
    console.warn("[pixiv] related failed", error);
  }

  const loggedIn = await isLoggedIn();
  const normal: ComicDetailNormal = {
    comicInfo: {
      id: item.id,
      title: item.title,
      titleMeta: [
        {
          name: "pixiv",
          onTap: openWebAction("在浏览器打开", `${WEB_ILLUST_URL}${item.id}`),
          onLongPress: `${WEB_ILLUST_URL}${item.id}`,
          extern: {},
        },
      ],
      creator: {
        id: item.userId,
        name: item.userName,
        avatar: item.userAvatar
          ? makeImage(`avatar-${item.userId}`, item.userAvatar, item.userName)
          : { id: "", url: "", name: "", path: "", extern: {} },
        onTap: item.userId
          ? { type: "openComicList", payload: { scene: buildUserWorksScene(item.userId, item.userName) } }
          : null,
        extern: { userId: item.userId },
      },
      description: item.caption || "（此作品没有简介）",
      cover: makeImage(`cover-${item.id}`, item.coverUrl, item.title),
      metadata: buildMetadata(item),
      extern: { illustId: item.id },
    },
    preview: { enabled: item.pageCount > 1 },
    eps: chapters,
    recommend,
    totalViews: item.totalView,
    totalLikes: item.totalBookmarks,
    totalComments: item.totalComments,
    isFavourite: item.isBookmarked,
    isLiked: item.isBookmarked,
    allowComments: loggedIn,
    // pixiv 没有独立的「点赞」，赞 = 收藏，所以这里关掉避免误导
    allowLike: false,
    allowLikeReason: "pixiv 没有独立点赞，收藏即点赞",
    allowCollected: loggedIn,
    allowCollectedReason: "登录后才能收藏",
    allowDownload: true,
    extern: { illustId: item.id, seriesId: item.seriesId },
  };

  return {
    source: PLUGIN_ID,
    comicId: item.id,
    extern: { illustId: item.id, seriesId: item.seriesId },
    scheme: { version: "1.0.0", type: "comicDetail", source: PLUGIN_ID },
    data: { normal, raw: { illustId: item.id } },
  };
}

// ---------------------------------------------------------------------------
// 预览 / 阅读 / 下载
// ---------------------------------------------------------------------------

const PREVIEW_PAGE_SIZE = 6;

async function getPreview(payload: PreviewPayload = {}): Promise<PreviewContentContract> {
  const comicId = str(payload.comicId);
  if (!comicId) throw new Error("缺少 comicId");
  const page = Math.max(1, num(payload.page, 1));
  const item = await loadIllustItem(comicId);
  const pages = item.pages.length > 0 ? item.pages : [item.largeUrl];
  const start = (page - 1) * PREVIEW_PAGE_SIZE;
  const slice = pages.slice(start, start + PREVIEW_PAGE_SIZE);
  const hasReachedMax = start + slice.length >= pages.length;

  return {
    source: PLUGIN_ID,
    comicId,
    extern: null,
    scheme: { version: "1.0.0", type: "previewContent", source: PLUGIN_ID },
    data: {
      preview: {
        items: slice.map((url, index) => ({
          id: `${comicId}-p${start + index}`,
          name: `第 ${start + index + 1} 页`,
          path: "",
          url,
          extern: { index: start + index },
        })),
        paging: { page, pages: Math.ceil(pages.length / PREVIEW_PAGE_SIZE), total: pages.length, hasReachedMax },
      },
    },
  };
}

async function resolveChapterTarget(payload: { comicId?: string; chapterId?: string | number }) {
  // 章节目录里一章就是一个作品，所以 chapterId 优先，缺省退回 comicId
  const chapterId = str(payload.chapterId) || str(payload.comicId);
  if (!chapterId) throw new Error("缺少 chapterId");
  const item = await loadIllustItem(chapterId);
  const { chapters, index } = await loadChapterList(item);
  const summary = chapters[index - 1] ?? toChapterSummary(item, 1);
  return {
    item,
    chapters,
    chapter: { ...summary, pages: toChapterPages(item) },
  };
}

async function getReadSnapshot(payload: ReadSnapshotPayload = {}): Promise<ReadSnapshotContract> {
  const { item, chapters, chapter } = await resolveChapterTarget(payload);
  return {
    source: PLUGIN_ID,
    extern: null,
    data: {
      comic: comicHeader(item),
      chapter,
      chapters,
    },
  };
}

async function getChapter(payload: {
  comicId?: string;
  chapterId?: string | number;
  page?: number;
  extern?: Unknown;
} = {}): Promise<ChapterContentContract> {
  const { item, chapters, chapter } = await resolveChapterTarget(payload);
  return {
    source: PLUGIN_ID,
    comicId: item.id,
    chapterId: chapter.requestId,
    extern: null,
    scheme: { version: "1.0.0", type: "chapterContent", source: PLUGIN_ID },
    data: {
      comic: comicHeader(item),
      chapter,
      chapters,
    },
  };
}

async function getDownloadConcurrency(): Promise<DownloadConcurrencyResult> {
  // pixiv 图床对并发比较敏感，走镜像时 3 个并发足够跑满带宽
  return { concurrency: 3 };
}

// ---------------------------------------------------------------------------
// 列表数据（发现页 / 排行 / 作者 / 收藏）
// ---------------------------------------------------------------------------

function pagedResult(
  items: ComicListItem[],
  hasReachedMax: boolean,
  extern: Record<string, unknown>,
): ComicPagedListContract {
  return {
    source: PLUGIN_ID,
    extern,
    scheme: { version: "1.0.0", type: "comicPagedList", source: PLUGIN_ID },
    data: { items, hasReachedMax },
  };
}

async function getRankingData(payload: SearchComicPayload = {}): Promise<ComicPagedListContract> {
  const extern = asStringMap(payload.extern);
  const page = Math.max(1, num(payload.page, 1));
  const mode = externStr(extern, "mode", "day");
  const date = externStr(extern, "date", "");
  const quality = await qualityPref();

  const result = await rankingIllust({
    mode,
    date,
    offset: (page - 1) * PIXIV_PAGE_SIZE,
  });
  const items = result.items
    .map((illust) => normalizeIllust(illust, quality))
    .filter((item): item is NormalizedIllust => Boolean(item))
    .map(toComicListItem);

  return pagedResult(items, !result.nextUrl || items.length < PIXIV_PAGE_SIZE, { source: "ranking", mode, date });
}

async function getRecommendData(payload: SearchComicPayload = {}): Promise<ComicPagedListContract> {
  const extern = asStringMap(payload.extern);
  const page = Math.max(1, num(payload.page, 1));
  const source = externStr(extern, "source", "recommend");
  const quality = await qualityPref();

  const result =
    source === "follow"
      ? await followIllust({ offset: (page - 1) * PIXIV_PAGE_SIZE })
      : await recommendedIllust({ offset: (page - 1) * PIXIV_PAGE_SIZE });

  const items = result.items
    .map((illust) => normalizeIllust(illust, quality))
    .filter((item): item is NormalizedIllust => Boolean(item))
    .map(toComicListItem);

  return pagedResult(items, !result.nextUrl || items.length < PIXIV_PAGE_SIZE, { source });
}

async function getUserWorksData(payload: SearchComicPayload = {}): Promise<ComicPagedListContract> {
  const extern = asStringMap(payload.extern);
  const page = Math.max(1, num(payload.page, 1));
  const userId = externStr(extern, "userId");
  if (!userId) throw new Error("缺少作者 id");
  const quality = await qualityPref();

  const result = await userIllusts(userId, { offset: (page - 1) * PIXIV_PAGE_SIZE });
  const items = result.items
    .map((illust) => normalizeIllust(illust, quality))
    .filter((item): item is NormalizedIllust => Boolean(item))
    .map(toComicListItem);

  return pagedResult(items, !result.nextUrl || items.length < PIXIV_PAGE_SIZE, { source: "userWorks", userId });
}

async function getBookmarkData(payload: SearchComicPayload = {}): Promise<ComicPagedListContract> {
  const extern = asStringMap(payload.extern);
  const page = Math.max(1, num(payload.page, 1));
  const restrict = externStr(extern, "restrict", "public");
  const userId = (await currentUserId()) || "";
  if (!userId) throw buildUnauthorizedError(PLUGIN_ID, "需要登录 pixiv 才能查看收藏");
  const quality = await qualityPref();

  const result = await userBookmarks(userId, { restrict, offset: (page - 1) * PIXIV_PAGE_SIZE });
  const items = result.items
    .map((illust) => normalizeIllust(illust, quality))
    .filter((item): item is NormalizedIllust => Boolean(item))
    .map(toComicListItem);

  return pagedResult(items, !result.nextUrl || items.length < PIXIV_PAGE_SIZE, { source: "bookmark", restrict });
}

// ---------------------------------------------------------------------------
// 评论（只读）
// ---------------------------------------------------------------------------

function toCommentItem(raw: Unknown): CommentItem {
  const user = asObject(raw.user);
  const avatar = asObject(user.profile_image_urls);
  const parent = asObject(raw.parent_comment);
  return {
    id: str(raw.id),
    author: {
      name: str(user.name, "匿名"),
      avatar: { url: str(avatar.px_50x50), path: "" },
    },
    content: str(raw.comment),
    createdAt: formatDate(raw.date),
    replyCount: 0,
    replies: [],
    extern: { parentId: str(parent.id) },
  };
}

async function getCommentFeed(payload: { comicId?: string; page?: number; extern?: Unknown } = {}): Promise<CommentFeedContract> {
  const comicId = str(payload.comicId);
  if (!comicId) throw new Error("缺少 comicId");
  const page = Math.max(1, num(payload.page, 1));
  const result = await illustComments({ illustId: comicId, offset: (page - 1) * 20, includeReplies: true });
  const items = result.comments.map(toCommentItem);

  return {
    source: PLUGIN_ID,
    extern: null,
    scheme: { version: "1.0.0", type: "commentFeed" },
    data: {
      topItems: [],
      items,
      paging: { hasReachedMax: !result.nextUrl || items.length === 0 },
      replyMode: "embedded",
      canComment: { comic: false, reply: false },
    },
  };
}

// ---------------------------------------------------------------------------
// 社交：收藏（云端收藏工作流）
// ---------------------------------------------------------------------------

type FavoriteToken = { comicId: string; action: string; restrict: string };

function encodeToken(token: FavoriteToken): string {
  return `pixiv|${token.action}|${token.restrict}|${token.comicId}`;
}

function decodeToken(value: string): FavoriteToken | null {
  const parts = str(value).split("|");
  if (parts.length < 4 || parts[0] !== "pixiv") return null;
  return { action: parts[1]!, restrict: parts[2]!, comicId: parts[3]! };
}

function bookmarkOptions() {
  return [
    { id: "public", label: "公开收藏", description: "所有人都能看到这个收藏", selected: true },
    { id: "private", label: "非公开收藏", description: "只有自己可见" },
  ];
}

async function startFavoriteAction(
  payload: FavoriteWorkflowStartPayload = {} as FavoriteWorkflowStartPayload,
): Promise<FavoriteWorkflowResult> {
  const comicId = str(payload.comicId);
  if (!comicId) return { status: "failed", message: "缺少作品 id" };

  if (!(await isLoggedIn())) {
    throw buildUnauthorizedError(PLUGIN_ID, "登录后才能收藏");
  }

  const action = str(payload.action, "add");

  if (action === "removeAll" || action === "removeFromTarget") {
    await deleteBookmark(comicId);
    return { status: "completed", favorited: false, committed: true, message: "已取消收藏" };
  }

  // add / move：pixiv 只有公开与非公开两个桶，让用户挑一个
  return {
    status: "awaitingInput",
    continuationToken: encodeToken({ comicId, action, restrict: "public" }),
    input: {
      type: "select",
      key: "restrict",
      title: "收藏到哪个收藏夹",
      description: "pixiv 只有公开与非公开两个收藏夹",
      required: true,
      selection: "single",
      options: bookmarkOptions(),
    },
  };
}

async function continueFavoriteAction(
  payload: FavoriteWorkflowContinuePayload = {} as FavoriteWorkflowContinuePayload,
): Promise<FavoriteWorkflowResult> {
  const token = decodeToken(str(payload.continuationToken));
  if (!token) return { status: "failed", message: "收藏流程已失效，请重试" };

  const input = asObject(payload.input);
  if (input.cancelled === true) {
    return { status: "cancelled", message: "已取消" };
  }

  const restrict = str(input.value, token.restrict) === "private" ? "private" : "public";
  await addBookmark(token.comicId, restrict);
  return {
    status: "completed",
    favorited: true,
    committed: true,
    message: restrict === "private" ? "已加入非公开收藏" : "已加入公开收藏",
  };
}

async function toggleLike(_payload: ToggleLikePayload = {}): Promise<{ liked: boolean }> {
  // 详情页 allowLike 为 false，宿主不会调用到这里；真被调用就明确说明原因
  throw new Error("pixiv 没有独立点赞接口，请使用收藏");
}

// ---------------------------------------------------------------------------
// 发现页 / 功能页
// ---------------------------------------------------------------------------

async function getComicListSceneBundle(): Promise<ComicListSceneBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: { version: "1.0.0", type: "comicListSceneBundle" },
    data: { scene: buildDefaultScene() },
  };
}

/** 排行筛选（`scene.filter.fnPath` 指向这里）。 */
async function getRankingFilterBundle(): Promise<FilterBundleContract> {
  return buildRankingFilterBundle();
}

/** 收藏夹筛选。 */
async function getBookmarkFilterBundle(): Promise<FilterBundleContract> {
  return buildBookmarkFilterBundle();
}

/** 搜索页高级筛选：值会通过 extern 回传给 searchComic。 */
async function getAdvancedSearchScheme(): Promise<AdvancedSearchContract> {
  return buildAdvancedSearchScheme();
}

function sectionAction(sceneTitle: string) {
  return { type: "openComicList", payload: { scene: { ...buildRankingScene(), title: sceneTitle } } };
}

async function getFunctionPage(payload: GetFunctionPagePayload = {}): Promise<FunctionPageContract> {
  const id = str(payload.id ?? asStringMap(payload.extern).id, "home");
  if (id !== "home") throw new Error(`未知功能: ${id}`);

  const quality = await qualityPref();
  const loggedIn = await isLoggedIn();

  const sections: Array<{
    title: string;
    subtitle: string;
    action: Unknown;
    items: ComicListItem[];
  }> = [];

  const pushItems = (
    title: string,
    subtitle: string,
    action: Unknown,
    items: NormalizedIllust[],
  ) => {
    if (items.length === 0) return;
    sections.push({ title, subtitle, action, items: items.slice(0, 18).map(toComicListItem) });
  };

  const jobs: Array<Promise<void>> = [
    (async () => {
      const result = await recommendedIllust({ offset: 0 });
      const items = result.items
        .map((illust) => normalizeIllust(illust, quality))
        .filter((item): item is NormalizedIllust => Boolean(item));
      pushItems("推荐给你", "pixiv 官方推荐", { type: "openComicList", payload: { scene: buildRecommendScene() } }, items);
    })(),
    (async () => {
      const result = await rankingIllust({ mode: "day", offset: 0 });
      const items = result.items
        .map((illust) => normalizeIllust(illust, quality))
        .filter((item): item is NormalizedIllust => Boolean(item));
      pushItems("今日排行榜", "每天更新", sectionAction("pixiv 排行榜"), items);
    })(),
  ];

  if (loggedIn) {
    jobs.push(
      (async () => {
        try {
          const result = await followIllust({ offset: 0 });
          const items = result.items
            .map((illust) => normalizeIllust(illust, quality))
            .filter((item): item is NormalizedIllust => Boolean(item));
          pushItems("关注的新作", "来自你关注的画师", { type: "openComicList", payload: { scene: buildFollowScene() } }, items);
        } catch (error) {
          console.warn("[pixiv] follow section failed", error);
        }
      })(),
    );
  }

  await Promise.allSettled(jobs);

  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "page",
      title: "pixiv 推荐",
      body: { type: "list", children: [{ type: "comic-section-list", key: "home" }] },
    },
    data: {
      home: { sections, hasReachedMax: true },
      sections,
      hasReachedMax: true,
    } as unknown as FunctionPageContract["data"],
  };
}

async function getPluginHomePagesBundle(
  _payload: Record<string, unknown> = {},
): Promise<PluginHomePagesBundleContract> {
  const homePage = await getFunctionPage({ id: "home", core: {}, extern: {} });
  return {
    source: PLUGIN_ID,
    scheme: { version: "1.0.0", type: "homePagesBundle" },
    data: {
      tabs: [
        { id: "home", title: "推荐", page: homePage },
        { id: "ranking", title: "排行榜", scene: buildRankingScene() },
        { id: "bookmark", title: "收藏", scene: buildBookmarkScene() },
      ],
    },
  };
}

async function getPluginCloudFavoritePagesBundle(): Promise<PluginCloudFavoritePagesBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: { version: "1.0.0", type: "cloudFavoritePagesBundle" },
    data: {
      tabs: [{ id: "bookmark", title: "我的收藏", scene: buildBookmarkScene() }],
    },
  };
}

// ---------------------------------------------------------------------------
// 设置 / 登录 / 用户信息
// ---------------------------------------------------------------------------

async function getSettingsBundle(): Promise<SettingsBundleContract> {
  const quality = await qualityPref();
  const apiBase = await getConfigString("net.apiBase", DEFAULT_API_BASE);
  const oauthBase = await getConfigString("net.oauthBase", "");
  const mirrorPool = await getConfigString("net.mirrorPool", DEFAULT_MIRROR_POOL.join(","));

  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "settings",
      sections: [
        {
          id: "auth",
          title: "账号",
          fields: [
            {
              key: "auth.refreshToken",
              kind: "password",
              label: "refresh_token（点上方登录填写更快）",
              fnPath: "onAuthChanged",
            },
          ],
        },
        {
          id: "net",
          title: "网络与镜像",
          fields: [
            { key: "net.apiBase", kind: "text", label: "API 地址（可填多个，逗号分隔）" },
            { key: "net.oauthBase", kind: "text", label: "OAuth 地址（留空用官方）" },
            { key: "net.mirrorPool", kind: "text", label: "图片镜像池（逗号分隔，首选在前）" },
          ],
        },
        {
          id: "content",
          title: "内容",
          fields: [
            {
              key: "content.quality",
              kind: "choice",
              label: "画质",
              options: [
                { label: "原图（最清晰，最慢）", value: "original" },
                { label: "1200px（推荐）", value: "large" },
                { label: "540px（省流量）", value: "medium" },
              ],
            },
          ],
        },
      ],
    },
    data: {
      canShowUserInfo: true,
      canLogin: true,
      loginTitle: "登录 pixiv",
      loginSubtitle: "支持 refresh_token 或账号密码",
      canShowDetail: true,
      values: {
        "net.apiBase": apiBase,
        "net.oauthBase": oauthBase,
        "net.mirrorPool": mirrorPool,
        "content.quality": quality,
      },
    },
  };
}

async function getCapabilitiesBundle(): Promise<CapabilitiesBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "capabilities",
      actions: [
        { key: "probe", title: "重新测速图片镜像", fnPath: "probeMirrors" },
        { key: "diag", title: "查看镜像状态", fnPath: "dumpRuntimeInfo" },
        { key: "clear", title: "清除缓存与登录态", fnPath: "clearPluginCache" },
      ],
    },
    data: {},
  };
}

async function getLoginBundle(): Promise<LoginBundleContract> {
  const saved = await getSavedRefreshToken();
  return buildLoginBundle(PLUGIN_ID, {
    title: "登录 pixiv",
    fields: [
      {
        key: "refreshToken",
        kind: "multiline",
        label: "refresh_token",
        required: false,
        placeholder: "填这里最稳，一次登录长期有效",
        help: "在 pixiv 网页版登录后用 oauth 换取；也可以改用下面的账号密码",
      },
      { key: "username", kind: "text", label: "pixiv 账号（邮箱/用户名）", required: false },
      { key: "password", kind: "password", label: "密码", required: false },
    ],
    submitFnPath: "loginWithPixiv",
    submitText: "登录",
    values: saved ? { refreshToken: saved } : {},
  });
}

/** 宿主把表单值放在 payload.values；少数版本会包在 core.values 里，两种都读。 */
function loginFormValues(payload: LoginSubmitPayload): Record<string, string> {
  const direct = readLoginValues(payload);
  if (Object.keys(direct).length > 0) return direct;
  const core = asObject(asObject(payload).core);
  const nested = asObject(core.values);
  const out: Record<string, string> = {};
  for (const key of Object.keys(nested)) {
    out[key] = str(nested[key]);
  }
  return out;
}

async function loginWithPixiv(payload: LoginSubmitPayload = {}): Promise<LoginSubmitResult> {
  const values = loginFormValues(payload);
  const refreshToken = str(values["refreshToken"]).trim();
  const username = str(values["username"]).trim();
  const password = str(values["password"]);

  if (refreshToken) {
    const result = await loginWithRefreshToken(refreshToken);
    return {
      source: PLUGIN_ID,
      message: `登录成功：${result.snapshot.userName || result.snapshot.userAccount || "pixiv 用户"}`,
      data: { userId: result.snapshot.userId },
    };
  }
  if (username && password) {
    const result = await loginWithPassword(username, password);
    return {
      source: PLUGIN_ID,
      message: `登录成功：${result.snapshot.userName || username}`,
      data: { userId: result.snapshot.userId },
    };
  }
  throw new Error("请填写 refresh_token，或账号 + 密码");
}

async function onAuthChanged(payload: { key?: string; value?: unknown } = {}) {
  const key = str(payload.key);
  const value = str(payload.value).trim();
  if (key === "auth.refreshToken") {
    if (!value) {
      await clearAuth();
      return { source: PLUGIN_ID, data: { ok: true, cleared: true } };
    }
    try {
      await loginWithRefreshToken(value);
      return { source: PLUGIN_ID, data: { ok: true } };
    } catch (error) {
      return { source: PLUGIN_ID, data: { ok: false, message: str((error as Error)?.message) } };
    }
  }
  if (key === "net.mirrorPool") {
    // 改池子就清掉旧的测速缓存，下次用新池重新探
    await cacheDeleteScoped("net.mirrors");
    return { source: PLUGIN_ID, data: { ok: true } };
  }
  if (key === "net.apiBase" || key === "net.oauthBase") {
    await cacheDeleteScoped("net.apiBaseActive");
    return { source: PLUGIN_ID, data: { ok: true } };
  }
  return { source: PLUGIN_ID, data: { ok: true } };
}

async function getUserInfoBundle(): Promise<UserInfoBundleContract> {
  const loggedIn = await isLoggedIn();
  if (!loggedIn) {
    return {
      source: PLUGIN_ID,
      scheme: { version: "1.0.0", type: "userInfo" },
      data: {
        title: "未登录",
        avatar: { id: "", url: "", name: "", path: "", extern: {} },
        lines: ["登录后可收藏、看关注新作", "设置 → 账号 → 登录 pixiv"],
      },
    };
  }

  const userId = await currentUserId();
  if (!userId) {
    return {
      source: PLUGIN_ID,
      scheme: { version: "1.0.0", type: "userInfo" },
      data: {
        title: "已登录",
        avatar: { id: "", url: "", name: "", path: "", extern: {} },
        lines: ["token 已就绪"],
      },
    };
  }

  try {
    const detail = await userDetail(userId);
    const user = detail.user;
    const profile = detail.profile;
    const avatar = asObject(asObject(user.profile_image_urls).px_170x170);
    return {
      source: PLUGIN_ID,
      scheme: { version: "1.0.0", type: "userInfo" },
      data: {
        title: str(user.name, "pixiv 用户"),
        avatar: makeImage(
          `me-${userId}`,
          canonicalizeImageUrl(str(avatar) || str(asObject(user.profile_image_urls).px_50x50)),
          str(user.name),
        ),
        lines: [
          `@${str(user.account, "-")}`,
          `作品 ${num(profile.total_illusts, 0)} · 漫画 ${num(profile.total_manga, 0)}`,
          `关注 ${num(profile.total_follow_users, 0)} 人`,
        ],
        extern: { userId },
      },
    };
  } catch (error) {
    return {
      source: PLUGIN_ID,
      scheme: { version: "1.0.0", type: "userInfo" },
      data: {
        title: "已登录",
        avatar: { id: "", url: "", name: "", path: "", extern: {} },
        lines: [`读取用户信息失败：${str((error as Error)?.message).slice(0, 60)}`],
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 能力动作
// ---------------------------------------------------------------------------

async function probeMirrors() {
  const configured = await getConfig<unknown>("net.mirrorPool", "");
  const bases = parseMirrorList(configured);
  const probes = await probeAll(bases);
  const { pool } = await getMirrorPool(true);
  await flutterTools.showToast({
    message: `可用 ${pool.length}/${bases.length}，首选 ${pool[0] || "无"}`,
    title: "镜像测速完成",
    seconds: 3,
    level: pool.length > 0 ? "success" : "warning",
  });
  return { source: PLUGIN_ID, data: { pool, probes } };
}

async function dumpRuntimeInfo() {
  const { pool, probes } = await getMirrorPool(false);
  const loggedIn = await isLoggedIn();
  const apiBase = await getConfigString("net.apiBase", DEFAULT_API_BASE);
  const lines = [
    `API: ${apiBase}`,
    `登录: ${loggedIn ? "已登录" : "未登录"}`,
    `镜像池: ${pool.join(" → ") || "空"}`,
    ...probes.map((probe) => `· ${probe.baseUrl} ${probe.status} ${probe.latencyMs}ms ${probe.reason}`),
  ];
  await flutterTools.showToast({
    message: lines.slice(0, 6).join("\n"),
    title: "pixiv 插件状态",
    seconds: 5,
    level: "info",
  });
  return { source: PLUGIN_ID, data: { apiBase, loggedIn, pool, probes, version: PLUGIN_VERSION } };
}

async function clearPluginCache() {
  const keys = ["net.mirrors", "net.apiBaseActive"];
  for (const key of keys) await cacheDeleteScoped(key);
  const quality = await qualityPref();
  await cacheDeleteScoped(`illust:x:${quality}`);
  await clearAuth();
  await flutterTools.showToast({
    message: "已清除缓存与登录态",
    title: "pixiv 插件",
    seconds: 2,
    level: "success",
  });
  return { source: PLUGIN_ID, data: { ok: true } };
}

// ---------------------------------------------------------------------------
// 导出表：键名必须与宿主调用的 fnPath 完全一致
// ---------------------------------------------------------------------------

export default {
  init,
  getInfo,
  getPluginDetail,

  // 核心链路
  searchComic,
  getComicDetail,
  getPreview,
  getReadSnapshot,
  getChapter,
  getDownloadConcurrency,
  fetchImageBytes,

  // 列表
  getRankingData,
  getRecommendData,
  getUserWorksData,
  getBookmarkData,
  getRankingFilterBundle,
  getBookmarkFilterBundle,
  getAdvancedSearchScheme,
  getComicListSceneBundle,
  getFunctionPage,
  getPluginHomePagesBundle,
  getPluginCloudFavoritePagesBundle,

  // 社交
  toggleLike,
  getCommentFeed,
  startFavoriteAction,
  continueFavoriteAction,

  // 设置与账号
  getSettingsBundle,
  getCapabilitiesBundle,
  getLoginBundle,
  loginWithPixiv,
  onAuthChanged,
  getUserInfoBundle,
  probeMirrors,
  dumpRuntimeInfo,
  clearPluginCache,

};
