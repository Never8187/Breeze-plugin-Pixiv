import type {
  AdvancedSearchContract,
  ComicListScene,
  FilterBundleContract,
  FilterOption,
} from "breeze-plugin-kit";
import { PLUGIN_ID, RANKING_MODES } from "./constants.ts";
import { str, type Unknown } from "./types.ts";

/**
 * 列表场景 / 筛选器 / 高级搜索的定义。
 *
 * 约定（跟官方文档一致）：
 * - 列表数据函数名写在 `scene.body.request.fnPath`
 * - 筛选项的 `result.core` 平铺到下一次请求顶层，`result.extern` 合并进 extern
 * - `data.values` 一定给默认值，宿主不会补
 */

export function buildRankingScene(): ComicListScene {
  return {
    title: "pixiv 排行榜",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getRankingData",
        core: {},
        extern: { source: "ranking", mode: "day" },
      },
    },
    filter: {
      fnPath: "getRankingFilterBundle",
      core: {},
      extern: { source: "ranking" },
    },
  };
}

export function buildRecommendScene(): ComicListScene {
  return {
    title: "pixiv 推荐",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getRecommendData",
        core: {},
        extern: { source: "recommend" },
      },
    },
  };
}

export function buildFollowScene(): ComicListScene {
  return {
    title: "关注的新作",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getRecommendData",
        core: {},
        extern: { source: "follow" },
      },
    },
  };
}

export function buildUserWorksScene(userId: string, userName: string): ComicListScene {
  return {
    title: userName ? `${userName} 的作品` : "作者作品",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getUserWorksData",
        core: {},
        extern: { source: "userWorks", userId },
      },
    },
  };
}

export function buildBookmarkScene(): ComicListScene {
  return {
    title: "我的收藏",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getBookmarkData",
        core: {},
        extern: { source: "bookmark", restrict: "public" },
      },
    },
    filter: {
      fnPath: "getBookmarkFilterBundle",
      core: {},
      extern: { source: "bookmark" },
    },
  };
}

function modeOptions(): FilterOption[] {
  return RANKING_MODES.map((mode) => ({
    label: mode.label,
    value: mode.value,
    result: { extern: { mode: mode.value } },
  }));
}

export function buildRankingFilterBundle(): FilterBundleContract {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "rankingFilter",
      title: "排行榜筛选",
      fields: [
        { key: "mode", kind: "choice", label: "榜单", options: modeOptions() },
      ],
    },
    data: { values: { mode: "day" } },
  };
}

export function buildBookmarkFilterBundle(): FilterBundleContract {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "bookmarkFilter",
      title: "收藏筛选",
      fields: [
        {
          key: "restrict",
          kind: "choice",
          label: "收藏夹",
          options: [
            { label: "公开收藏", value: "public", result: { extern: { restrict: "public" } } },
            { label: "非公开收藏", value: "private", result: { extern: { restrict: "private" } } },
          ],
        },
      ],
    },
    data: { values: { restrict: "public" } },
  };
}

export function buildAdvancedSearchScheme(): AdvancedSearchContract {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "advancedSearch",
      title: "pixiv 高级搜索",
      fields: [
        {
          key: "searchTarget",
          kind: "choice",
          label: "匹配方式",
          options: [
            { label: "标签部分匹配", value: "partial_match_for_tags" },
            { label: "标签完全匹配", value: "exact_match_for_tags" },
            { label: "标题 / 简介", value: "title_and_caption" },
          ],
        },
        {
          key: "sort",
          kind: "choice",
          label: "排序",
          options: [
            { label: "最新", value: "date_desc" },
            { label: "最早", value: "date_asc" },
            { label: "热门（需会员）", value: "popular_desc" },
          ],
        },
      ],
    },
    data: { values: { searchTarget: "partial_match_for_tags", sort: "date_desc" } },
  };
}

/** 从 extern 里取字符串，带默认值。 */
export function externStr(extern: Unknown | undefined, key: string, fallback = ""): string {
  return str(extern?.[key], fallback).trim() || fallback;
}
