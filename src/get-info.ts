import type { ComicListScene, InfoContract, PluginFunctionItem } from "breeze-plugin-kit";
import { NPM_NAME, PLUGIN_ID, PLUGIN_VERSION } from "./constants.ts";
import {
  buildBookmarkScene,
  buildFollowScene,
  buildRankingScene,
} from "./filters.ts";

/**
 * 插件静态信息。
 *
 * 这个文件同时被 `getInfo()`（运行时）和 `build/build.mjs`（生成 manifest.json）使用，
 * 所以: 只允许依赖常量与场景构造函数，不要在这里做网络请求。
 */

const ICON_URL = "https://raw.githubusercontent.com/Never8187/Breeze-plugin-Pixiv/main/assets/icon.png";

function buildFunctions(): PluginFunctionItem[] {
  return [
    {
      id: "home",
      title: "推荐",
      action: {
        type: "openPluginFunction",
        payload: { id: "home", title: "pixiv 推荐", presentation: "page", source: PLUGIN_ID },
      },
    },
    {
      id: "ranking",
      title: "排行榜",
      action: { type: "openComicList", payload: { scene: buildRankingScene() } },
    },
    {
      id: "bookmark",
      title: "我的收藏",
      action: { type: "openComicList", payload: { scene: buildBookmarkScene() } },
    },
    {
      id: "follow",
      title: "关注新作",
      action: { type: "openComicList", payload: { scene: buildFollowScene() } },
    },
  ];
}

export function buildPluginInfo(): InfoContract & {
  haveHome: boolean;
  haveCloudFavorite: boolean;
} {
  return {
    name: "pixiv",
    uuid: PLUGIN_ID,
    iconUrl: ICON_URL,
    describe:
      "pixiv 图源插件。支持排行榜 / 推荐 / 搜索 / 多页作品阅读、图片镜像源池自动测速与故障转移；需要登录（refresh_token）才能拉取数据。",
    version: PLUGIN_VERSION,
    home: "https://github.com/Never8187/Breeze-plugin-Pixiv",
    updateUrl: "https://api.github.com/repos/Never8187/Breeze-plugin-Pixiv/releases/latest",
    npmName: NPM_NAME,
    function: buildFunctions(),
    haveHome: true,
    haveCloudFavorite: true,
  };
}

/** 发现页默认场景（宿主未指定 source 时用）。 */
export function buildDefaultScene(): ComicListScene {
  return buildRecommendSceneCompat();
}

function buildRecommendSceneCompat(): ComicListScene {
  return {
    title: "pixiv 推荐",
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: { fnPath: "getRecommendData", core: {}, extern: { source: "recommend" } },
    },
  };
}

/** manifest.json 用的静态快照（不能含函数/运行时值）。 */
export function buildManifestInfo() {
  const info = buildPluginInfo();
  return {
    name: info.name,
    uuid: info.uuid,
    iconUrl: info.iconUrl,
    describe: info.describe,
    version: info.version,
    home: info.home,
    updateUrl: info.updateUrl,
    npmName: info.npmName,
    haveHome: true,
    haveCloudFavorite: true,
    function: info.function,
  };
}
