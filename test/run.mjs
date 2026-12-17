// 端到端冒烟测试：在 Node 里跑打包后的 bundle，用 mock fetch 模拟 pixiv API 与镜像。
//
//   node test/run.mjs
//
// 覆盖：登录/未登录分支、搜索分页、详情+系列章节、阅读快照、预览、图片下载与镜像故障转移、
// 排行筛选、高级搜索透传、收藏工作流、评论、设置与能力动作。

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installNodePolyfill } from "breeze-plugin-kit/node";
import { pluginConfig } from "breeze-plugin-kit";

installNodePolyfill();

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------- mock 数据
const API = "https://app-api.test";
const MIRROR_A = "https://mirror-a.test";
const MIRROR_B = "https://mirror-b.test";
const IMG = "https://i.pximg.net";

const calls = [];

function illust(id, extra = {}) {
  return {
    id: String(id),
    title: `作品 ${id}`,
    type: "illust",
    caption: "<p>测试简介 <b>加粗</b></p>",
    create_date: `2024-03-0${(Number(id) % 9) + 1}T10:00:00+09:00`,
    page_count: 1,
    width: 1200,
    height: 1600,
    x_restrict: id % 2 === 0 ? 1 : 0,
    total_view: 1000 + Number(id),
    total_bookmarks: 100 + Number(id),
    total_comments: 3,
    is_bookmarked: false,
    image_urls: {
      square_medium: `${IMG}/c/540x540_70/img-master/img/2024/03/01/10/00/00/${id}_p0_master1200.jpg`,
      medium: `${IMG}/c/540x540_70/img-master/img/2024/03/01/10/00/00/${id}_p0_master1200.jpg`,
      large: `${IMG}/c/1200x1200_70/img-master/img/2024/03/01/10/00/00/${id}_p0_master1200.jpg`,
    },
    meta_single_page: { original_image_url: `${IMG}/img-original/img/2024/03/01/10/00/00/${id}_p0.png` },
    user: {
      id: "42",
      name: "测试画师",
      account: "tester",
      profile_image_urls: { px_170x170: `${IMG}/user-profile/img/42/avatar.jpg` },
    },
    tags: [{ name: "オリジナル", translated_name: "原创" }, { name: "女の子" }],
    series: null,
    tools: ["Photoshop"],
    ...extra,
  };
}

function multiPageIllust(id) {
  const base = illust(id, { page_count: 3, series: { id: "9", title: "测试系列" } });
  base.meta_pages = [0, 1, 2].map((index) => ({
    image_urls: {
      original: `${IMG}/img-original/img/2024/03/01/10/00/00/${id}_p${index}.png`,
      large: `${IMG}/c/1200x1200_70/img-master/img/2024/03/01/10/00/00/${id}_p${index}_master1200.jpg`,
    },
  }));
  return base;
}

const seriesItems = [illust(99), multiPageIllust(100), illust(101)];

async function route(url) {
  const u = new URL(url);
  const host = u.host;
  const path = u.pathname;

  if (host === "oauth.secure.pixiv.net" && path === "/auth/token") {
    return json({
      access_token: "AT-TEST",
      refresh_token: "RT-TEST",
      expires_in: 3600,
      user: {
        id: "42",
        name: "测试画师",
        account: "tester",
        profile_image_urls: { px_170x170: `${IMG}/user-profile/img/42/avatar.jpg` },
      },
    });
  }

  if (host === new URL(API).host) {
    if (path === "/v1/search/illust") {
      const offset = Number(u.searchParams.get("offset") || 0);
      const items =
        offset === 0
          ? Array.from({ length: 30 }, (_, i) => illust(i + 1))
          : [6, 7].map((n) => illust(n));
      return json({
        illusts: items,
        next_url: offset === 0 ? `${API}/v1/search/illust?word=x&offset=30` : null,
      });
    }
    if (path === "/v1/illust/ranking") {
      return json({ illusts: [11, 12].map((n) => illust(n)), next_url: null });
    }
    if (path === "/v1/illust/recommended" || path === "/v1/illust/follow") {
      return json({ illusts: [21, 22, 23].map((n) => illust(n)), next_url: null });
    }
    if (path === "/v1/illust/detail") {
      const id = u.searchParams.get("illust_id");
      const found = seriesItems.find((item) => item.id === id);
      return json({ illust: found || illust(id) });
    }
    if (path === "/v1/illust/series") {
      return json({
        illust_series_detail: { id: "9", title: "测试系列" },
        illusts: seriesItems,
      });
    }
    if (path === "/v1/illust/related") {
      return json({ illusts: [31, 32, 100].map((n) => illust(n)), next_url: null });
    }
    if (path === "/v1/illust/comments") {
      return json({
        comments: [
          { id: "1", comment: "好看", date: "2024-03-01T10:00:00+09:00", user: { name: "路人" } },
        ],
        next_url: null,
      });
    }
    if (path === "/v1/user/detail") {
      return json({
        user: {
          id: "42",
          name: "测试画师",
          account: "tester",
          profile_image_urls: { px_170x170: `${IMG}/user-profile/img/42/avatar.jpg` },
        },
        profile: { total_illusts: 12, total_manga: 3, total_follow_users: 8 },
      });
    }
    if (path === "/v1/user/illusts" || path === "/v1/user/bookmarks/illust") {
      return json({ illusts: [41, 42].map((n) => illust(n)), next_url: null });
    }
    if (path === "/v2/illust/bookmark/add" || path === "/v2/illust/bookmark/delete") {
      return json({});
    }
    return json({ error: { message: `unmocked path ${path}` } }, 404);
  }

  // 镜像
  if (host === new URL(MIRROR_A).host || host === new URL(MIRROR_B).host) {
    // 探针：任何响应即视为镜像存活；给 B 加一点延迟，让 A 稳定排在池首（测试要确定性）
    if (path.startsWith("/img-original/img/2019/11/29/18/09/49/78177272_p0.jpg")) {
      if (host === new URL(MIRROR_B).host) await sleep(25);
      return text404();
    }
    if (host === new URL(MIRROR_A).host) {
      throw new TypeError("fetch failed (mirror-a down)");
    }
    return png();
  }

  if (host === new URL(IMG).host) {
    throw new TypeError("fetch failed (official image host blocked)");
  }

  throw new TypeError(`unmocked host ${host}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function text404() {
  return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
}
function png() {
  return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : String(input?.url ?? input);
  calls.push({ url, method: init?.method || "GET", headers: init?.headers || {}, body: init?.body || "" });
  return route(url);
};

// ---------------------------------------------------------------- 载入插件
await pluginConfig.save("pv::net.apiBase", JSON.stringify(API));
await pluginConfig.save("pv::net.mirrorPool", JSON.stringify(`${MIRROR_A},${MIRROR_B}`));
await pluginConfig.save("pv::net.oauthBase", JSON.stringify("https://oauth.secure.pixiv.net"));

const plugin = require(resolve(root, "dist/breeze-plugin-pixiv.bundle.cjs")).default;

let passed = 0;
function ok(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ✓ ${name}`);
    })
    .catch((error) => {
      console.error(`  ✗ ${name}`);
      console.error(error);
      process.exitCode = 1;
    });
}

console.log("[1] 插件元信息与设置");
await ok("getInfo 结构完整", async () => {
  const info = await plugin.getInfo();
  assert.equal(info.name, "pixiv");
  assert.match(info.uuid, /^[0-9a-f-]{36}$/);
  assert.equal(info.function.length, 4);
  assert.equal(info.function[0].action.type, "openPluginFunction");
  assert.equal(info.function[1].action.payload.scene.body.request.fnPath, "getRankingData");
});
await ok("getSettingsBundle 必调不报错", async () => {
  const bundle = await plugin.getSettingsBundle();
  assert.equal(bundle.scheme.type, "settings");
  assert.equal(bundle.data.canLogin, true);
  assert.ok(bundle.scheme.sections.length >= 3);
});
await ok("getCapabilitiesBundle", async () => {
  const bundle = await plugin.getCapabilitiesBundle();
  assert.ok(bundle.scheme.actions.some((a) => a.fnPath === "probeMirrors"));
});
await ok("getLoginBundle 声明 refresh_token 字段", async () => {
  const bundle = await plugin.getLoginBundle();
  assert.equal(bundle.scheme.type, "login");
  assert.deepEqual(bundle.scheme.fields.map((f) => f.key), ["refreshToken"]);
  assert.equal(bundle.scheme.action.fnPath, "loginWithPixiv");
});

console.log("[2] 未登录分支");
await ok("未登录搜索抛 need-login", async () => {
  let error = null;
  try {
    await plugin.searchComic({ keyword: "测试", page: 1 });
  } catch (e) {
    error = e;
  }
  assert.ok(error, "应抛错");
  assert.equal(String(error.message).includes("unauthorized") || String(error).length > 0, true);
  assert.match(String(error.message), /unauthorized/);
});

console.log("[3] 登录与搜索");
await ok("refresh_token 登录", async () => {
  const result = await plugin.loginWithPixiv({ values: { refreshToken: "RT-TEST" } });
  assert.match(result.message, /登录成功/);
  const tokenCall = calls.find((c) => c.url.endsWith("/auth/token"));
  assert.ok(tokenCall, "应请求 oauth");
  assert.equal(tokenCall.method, "POST");
  assert.match(String(tokenCall.body || ""), /grant_type=refresh_token/);
  assert.match(String(tokenCall.body || ""), /refresh_token=RT-TEST/);
  assert.match(String(tokenCall.body || ""), /client_id=MOBrBDS8blbauoSck0ZfDbtuzpyT/);
});

await ok("搜索第 1 页（有下一页）", async () => {
  const result = await plugin.searchComic({
    keyword: "テスト",
    page: 1,
    extern: { searchTarget: "exact_match_for_tags", sort: "date_desc" },
  });
  assert.equal(result.scheme.type, "searchResult");
  assert.equal(result.items.length, 30);
  assert.equal(result.data.paging.hasReachedMax, false);
  assert.equal(result.items[0].source, result.source);
  assert.ok(result.items[0].cover.url.startsWith(IMG), "封面应保存官方形式");
  assert.equal(result.items[0].subtitle.includes("测试画师"), true);

  const searchCall = calls.filter((c) => c.url.includes("/v1/search/illust")).at(-1);
  assert.match(searchCall.url, /search_target=exact_match_for_tags/);
  assert.match(searchCall.url, /sort=date_desc/);
  assert.match(String(searchCall.headers.authorization), /^Bearer AT-TEST/);
  assert.match(String(searchCall.headers.referer), /app-api\.pixiv\.net/);
});

await ok("搜索第 2 页（无下一页）", async () => {
  const result = await plugin.searchComic({ keyword: "テスト", page: 2 });
  assert.equal(result.items.length, 2);
  assert.equal(result.data.paging.hasReachedMax, true);
});

console.log("[4] 详情 / 系列章节");
await ok("多页作品详情：系列 3 章、当前第 2 章", async () => {
  const detail = await plugin.getComicDetail({ comicId: "100" });
  const normal = detail.data.normal;
  assert.equal(normal.comicInfo.id, "100");
  assert.equal(normal.eps.length, 3);
  assert.equal(normal.eps[0].groupTitle, "测试系列");
  assert.equal(normal.eps[1].order, 2);
  assert.equal(normal.eps[1].requestId, "100");
  assert.equal(normal.allowLike, false, "pixiv 没有独立点赞");
  assert.equal(normal.allowCollected, true);
  assert.equal(normal.comicInfo.creator.name, "测试画师");
  assert.equal(normal.preview.enabled, true);
  assert.equal(normal.recommend.length > 0, true);
  assert.ok(!normal.recommend.some((r) => r.id === "100"), "推荐里不应包含自己");
  assert.match(normal.comicInfo.description, /测试简介/);
  assert.ok(!normal.comicInfo.description.includes("<"), "简介应去 HTML");
});

await ok("单篇作品：1 章", async () => {
  const detail = await plugin.getComicDetail({ comicId: "99" });
  assert.equal(detail.data.normal.eps.length, 1);
  assert.equal(detail.data.normal.preview.enabled, false);
});

console.log("[5] 阅读快照 / 下载内容");
await ok("getReadSnapshot 返回 3 页", async () => {
  const snap = await plugin.getReadSnapshot({ comicId: "100", chapterId: "100" });
  assert.equal(snap.data.chapter.pages.length, 3);
  assert.equal(snap.data.chapters.length, 3);
  assert.ok(snap.data.chapter.pages[0].url.startsWith(`${IMG}/img-original`), "页地址应是原图官方形式");
  assert.equal(snap.data.chapter.order, 2);
});

await ok("getChapter 结构符合 chapterContent", async () => {
  const chapter = await plugin.getChapter({ comicId: "100", chapterId: "101" });
  assert.equal(chapter.scheme.type, "chapterContent");
  assert.equal(chapter.chapterId, "101");
  assert.ok(chapter.data.chapter.pages.length >= 1);
});

console.log("[6] 预览");
await ok("getPreview 分页", async () => {
  const preview = await plugin.getPreview({ comicId: "100", page: 1 });
  assert.equal(preview.scheme.type, "previewContent");
  assert.equal(preview.data.preview.items.length, 3);
  assert.equal(preview.data.preview.paging.hasReachedMax, true);
});

console.log("[7] 图片下载与镜像故障转移");
await ok("首台镜像下载失败后自动换线成功", async () => {
  const bytes = await plugin.fetchImageBytes({
    url: `${IMG}/img-original/img/2024/03/01/10/00/00/100_p0.png`,
    timeoutMs: 5000,
  });
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(bytes.length, 8);

  const imageCalls = calls.filter((c) => c.url.includes("100_p0.png"));
  assert.ok(imageCalls.length >= 2, `应尝试至少两台镜像，实际 ${imageCalls.length}`);
  assert.ok(imageCalls[0].url.startsWith(MIRROR_A), "第一台应按池顺序");
  assert.ok(imageCalls.at(-1).url.startsWith(MIRROR_B), "最终应落到可用镜像");
  assert.equal(String(imageCalls.at(-1).headers["x-rquickjs-host-offload-binary-v1"]), "1");
});

await ok("坏镜像被降级后不再优先使用", async () => {
  calls.length = 0;
  await plugin.fetchImageBytes({ url: `${IMG}/img-original/img/2024/03/01/10/00/00/101_p0.png` });
  const first = calls.find((c) => c.url.includes("101_p0.png"));
  assert.ok(first, "应有图片请求");
  assert.ok(first.url.startsWith(MIRROR_B), "坏镜像应已降到队尾");
});

console.log("[8] 列表 / 筛选");
await ok("排行透传 mode", async () => {
  const list = await plugin.getRankingData({ page: 1, extern: { source: "ranking", mode: "week" } });
  assert.equal(list.data.items.length, 2);
  assert.equal(list.data.hasReachedMax, true);
  const call = calls.filter((c) => c.url.includes("/v1/illust/ranking")).at(-1);
  assert.match(call.url, /mode=week/);
});

await ok("排行筛选 bundle 带默认值", async () => {
  const bundle = await plugin.getRankingFilterBundle();
  assert.equal(bundle.scheme.fields[0].kind, "choice");
  assert.equal(bundle.data.values.mode, "day");
  assert.ok(bundle.scheme.fields[0].options.some((o) => o.result.extern.mode === "week"));
});

await ok("高级搜索字段", async () => {
  const bundle = await plugin.getAdvancedSearchScheme();
  assert.equal(bundle.scheme.type, "advancedSearch");
  assert.deepEqual(
    bundle.scheme.fields.map((f) => f.key),
    ["searchTarget", "sort"],
  );
});

await ok("收藏列表需要登录且能取数", async () => {
  const list = await plugin.getBookmarkData({ page: 1, extern: { source: "bookmark", restrict: "private" } });
  assert.equal(list.data.items.length, 2);
  const call = calls.filter((c) => c.url.includes("/v1/user/bookmarks/illust")).at(-1);
  assert.match(call.url, /restrict=private/);
});

console.log("[9] 收藏工作流");
await ok("start → awaitingInput（公开/非公开）", async () => {
  const start = await plugin.startFavoriteAction({ comicId: "100", action: "add" });
  assert.equal(start.status, "awaitingInput");
  assert.equal(start.input.type, "select");
  assert.equal(start.input.options.length, 2);
  assert.ok(start.continuationToken);
});

await ok("continue → completed（非公开）", async () => {
  const start = await plugin.startFavoriteAction({ comicId: "100", action: "add" });
  const done = await plugin.continueFavoriteAction({
    comicId: "100",
    action: "add",
    continuationToken: start.continuationToken,
    input: { value: "private" },
  });
  assert.equal(done.status, "completed");
  assert.equal(done.favorited, true);
  const call = calls.filter((c) => c.url.includes("/v2/illust/bookmark/add")).at(-1);
  assert.ok(call, "应调用收藏接口");
});

await ok("取消收藏", async () => {
  const done = await plugin.startFavoriteAction({ comicId: "100", action: "removeAll" });
  assert.equal(done.status, "completed");
  assert.equal(done.favorited, false);
});

await ok("取消流程返回 cancelled", async () => {
  const start = await plugin.startFavoriteAction({ comicId: "101", action: "add" });
  const done = await plugin.continueFavoriteAction({
    comicId: "101",
    action: "add",
    continuationToken: start.continuationToken,
    input: { cancelled: true },
  });
  assert.equal(done.status, "cancelled");
});

console.log("[10] 评论 / 功能页 / 用户");
await ok("getCommentFeed", async () => {
  const feed = await plugin.getCommentFeed({ comicId: "100", page: 1 });
  assert.equal(feed.data.items.length, 1);
  assert.equal(feed.data.canComment.comic, false);
  assert.equal(feed.data.replyMode, "embedded");
});

await ok("getFunctionPage home 分区", async () => {
  const page = await plugin.getFunctionPage({ id: "home" });
  assert.equal(page.scheme.type, "page");
  const data = page.data;
  assert.ok(Array.isArray(data.sections) && data.sections.length >= 2);
  assert.ok(data.sections[0].items.length > 0);
});

await ok("getPluginHomePagesBundle tabs", async () => {
  const bundle = await plugin.getPluginHomePagesBundle({});
  assert.equal(bundle.scheme.type, "homePagesBundle");
  assert.equal(bundle.data.tabs.length, 3);
  assert.ok(bundle.data.tabs[1].scene);
});

await ok("getUserInfoBundle 已登录", async () => {
  const info = await plugin.getUserInfoBundle();
  assert.equal(info.scheme.type, "userInfo");
  assert.match(info.data.lines.join(" "), /作品/);
});

await ok("toggleLike 明确拒绝", async () => {
  let error = null;
  try {
    await plugin.toggleLike({ comicId: "100" });
  } catch (e) {
    error = e;
  }
  assert.ok(error);
  assert.match(String(error.message), /点赞/);
});

console.log("[11] 能力动作");
await ok("dumpRuntimeInfo 返回镜像池", async () => {
  const info = await plugin.dumpRuntimeInfo();
  assert.ok(Array.isArray(info.data.pool));
  assert.equal(info.data.pool[0], MIRROR_B, "坏镜像应排在后面");
});

await ok("probeMirrors 重新测速", async () => {
  const result = await plugin.probeMirrors();
  assert.equal(result.data.probes.length, 2);
});

console.log(`\n${passed} 项通过${process.exitCode ? "，存在失败项" : ""}`);
