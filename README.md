# Breeze-plugin-Pixiv

[pixiv 插件](https://github.com/Never8187/Breeze-plugin-Pixiv) · 适用 [Breeze](https://github.com/breeze-project-org/Breeze)

给 [Breeze](https://github.com/breeze-project-org/Breeze) 用的 **pixiv 图源插件**，接口与工程结构对齐
[Breeze-plugin-JmComic](https://github.com/deretame/Breeze-plugin-JmComic) 的规范：
单文件 CJS bundle、`export default` 导出 `fnPath` 表、`getInfo` / `searchComic` / `getReadSnapshot` /
`fetchImageBytes` 一条完整链路，加 `manifest.json` 与 npm 更新通道。

额外做了 **图片镜像源池**：`i.pximg.net` 在不少网络下直连不通，插件会把页面地址里的主机名
换成社区反代（`i.pixiv.re` / `pixiv.nl` / `pximg.eu.org` …），首次使用自动测速排序，
某台失败自动降级到下一台。

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 搜索 | 关键词 + 匹配方式（标签部分/完全/标题简介）+ 排序（最新/最早/热门） |
| 排行榜 | 日/周/月/男性向/女性向/原创/新人/R-18 日榜/R-18 周榜（列表页可筛选） |
| 推荐 / 关注新作 | 功能页分区 + 独立列表 |
| 作者作品 | 详情页点作者直接进该作者的作品列表 |
| 阅读 | 多页作品按页拆 `pages`；系列作按 `series` 分组章节 |
| 预览 | 详情页下滑预览后续页（每页 6 张） |
| 下载 | `getChapter` + `getDownloadConcurrency`（默认 3 并发） |
| 云端收藏 | `startFavoriteAction` / `continueFavoriteAction`，对应公开 / 非公开收藏夹 |
| 评论 | 只读（pixiv 的评论接口需要登录） |
| 设置 | 账号、API 反代、镜像池、画质；能力区可重新测速 / 看状态 / 清缓存 |

## 安装

### 方式零：网络安装（已发布 bundle，最快）

Breeze → 发现页 → 设置 → 插件商店 → 浏览安装 → **网络安装**，填：

```
https://fastly.jsdelivr.net/gh/Never8187/Breeze-plugin-Pixiv@v0.1.1/dist/breeze-plugin-pixiv.bundle.cjs
```

（`cdn.jsdelivr.net` 走不通时换 `fastly.jsdelivr.net`。）

### 方式一：网络安装（开发调试）

```bash
pnpm install          # 或 npm install
pnpm build            # 产物在 dist/
pnpm dev              # 起本地服务，终端会打印 bundle 地址
```

Breeze → 发现页 → 右上角设置 → 插件商店 → 浏览安装 → **网络安装**，填入终端打印的
`http://<你的内网 IP>:7878/breeze-plugin-pixiv.bundle.cjs`。

### 方式二：本地文件

把 `dist/breeze-plugin-pixiv.bundle.cjs` 传到手机，在插件管理的「更新 → 本地文件」里装。

### 方式三：发到自己的仓库后走 CDN

把 `dist/*.bundle.cjs` 推到 GitHub，`getInfo().npmName` / `updateUrl` 指向自己的包或 Release，
插件就会走 jsDelivr / GitHub 更新通道。本仓库的 `home` / `updateUrl` / `iconUrl` 已指向
`Never8187/Breeze-plugin-Pixiv`，发 Release 后即可在 Breeze 里「同步」更新。

## 登录（必须）

pixiv 的 App API 对搜索、排行、详情全部要求 `Authorization: Bearer <token>`，
游客态连搜索都进不去，所以插件不做「匿名浏览」的假象，直接走官方登录流程：
任何数据接口遇到未登录都会抛 `unauthorized`，宿主弹出插件自己声明的登录页。

**现在只能用 refresh_token 登录。** pixiv 已经关闭了 `grant_type=password`
（返回 1508 `The grant type is unauthorized for this client_id`），插件的登录页因此只保留
refresh_token 一个字段。

拿 refresh_token：见 `tools/get-refresh-token.py`（PKCE 授权码流程，无第三方依赖）：

```bash
python3 tools/get-refresh-token.py
```

脚本会打印一个登录链接，浏览器登录后把跳转地址里的 `code=` 粘贴回去，即可换出
`refresh_token`。拿到后填进「设置 → 账号 → refresh_token」或登录页即可。

> 这一步不需要手机能直连 pixiv（脚本在你电脑上跑），只要运行脚本的网络能访问
> `oauth.secure.pixiv.net` 就行。若确认插件里请求登录服务超时，先在
> 「网络与镜像」里填 OAuth 反代，或改用自建反代（见下节）。

## 镜像源与 API 反代

设置 → 网络与镜像：

- **图片镜像池**（`net.mirrorPool`）：逗号分隔，首选在前。默认
  `https://i.pixiv.re,https://pixiv.nl,https://pximg.eu.org,https://i.pximg.net`。
  规则是「主机名替换」：`https://i.pximg.net/img-original/img/.../1_p0.png`
  → `https://i.pixiv.re/img-original/img/.../1_p0.png`。
- **API 地址**（`net.apiBase`）：默认 `https://app-api.pixiv.net`。如果你的网络连不上，
  可填自建反代（同一个反代可填多个做故障转移，逗号分隔）。
- **OAuth 地址**（`net.oauthBase`）：默认官方，留空即官方；同样支持逗号分隔多个。

### 用现成的网站做反代（pixiv-proxy-api）

[TheMyceliumOfAntan/pixiv-proxy-api](https://github.com/TheMyceliumOfAntan/pixiv-proxy-api)
是开源的 pixiv 反向代理，可一键部署到 Vercel / Cloudflare Workers（建议绑定自己的域名，
`*.vercel.app` / `*.workers.dev` 容易被拦）。部署好 `https://你的域名` 后，在插件里填：

| 设置 | 值 |
| --- | --- |
| `net.apiBase` | `https://你的域名/api` |
| `net.oauthBase` | `https://你的域名/api` |
| 图片镜像池 | 在默认池最前面加 `https://你的域名/api/image` |

它的路由是：`/api/*` → app-api、`/api/auth/token` → oauth、`/api/image/*` → i.pximg.net，
与插件「填 base + 拼路径」的用法正好对应，不需要改代码。
部署步骤见 [`docs/proxy.md`](docs/proxy.md)。

镜像的存活判定是「拿到任何 HTTP 响应就算活着」（404 也算），因为 pixiv 图床对不存在的作品
本来就回 404；只有超时 / 连接失败才算死。死掉的镜像会被持久化到队尾，池子里只剩一台时不再降级。

## 设置项

| key | 类型 | 说明 |
| --- | --- | --- |
| `auth.refreshToken` | password | 直接粘贴 refresh_token，变更时立即验证并落盘 |
| `net.apiBase` | text | pixiv API 入口（可多个，逗号分隔，做故障转移） |
| `net.oauthBase` | text | OAuth 入口，留空用官方，可填多个（逗号分隔） |
| `net.mirrorPool` | text | 图片镜像池，逗号分隔 |
| `content.quality` | choice | `original` 原图 / `large` 1200px / `medium` 540px |

能力区按钮：

- **重新测速图片镜像** → `probeMirrors`
- **查看镜像状态** → `dumpRuntimeInfo`（toast 展示当前池与延迟）
- **清除缓存与登录态** → `clearPluginCache`

## 目录结构

```
src/
  index.ts           # fnPath 实现 + export default 导出表
  constants.ts       # 插件 ID、客户端凭据、默认镜像池、探针参数
  types.ts           # pixiv 返回的宽松类型与安全取值工具
  http.ts            # fetch 封装（二进制透传头、超时、byteOffset 修正）
  auth.ts            # refresh_token / 密码 / access_token 三种登录 + 自动续期
  pixiv-api.ts       # App API 客户端（401 刷 token、403/5xx 换 base）
  endpoint-pool.ts   # 镜像池：测速、排序、失败降级、URL 重写
  state.ts           # pluginConfig / cache 的统一读写
  mappers.ts         # illust -> ComicListItem / 章节 / pages
  filters.ts         # 列表场景、排行筛选、高级搜索
  get-info.ts        # 插件信息（同时供 manifest 生成）
build/
  build.mjs          # esbuild 打包 + brotli + manifest
  dev-server.mjs     # 本地联调服务器（/bundle + /log）
test/run.mjs         # mock pixiv API 的端到端冒烟测试
tools/get-refresh-token.py
```

## 开发

```bash
pnpm install
pnpm typecheck    # tsc --noEmit
pnpm test         # 30 项冒烟测试（mock fetch，不联网）
pnpm build        # dist/breeze-plugin-pixiv.bundle.cjs + .br + manifest.json
pnpm dev          # 7878 端口，改 src 自动重建
```

测试在 Node 里直接加载打包后的 bundle，用 `breeze-plugin-kit/node` 的 polyfill 补
`bridge` / `cache` / `pluginConfig`，再把 `globalThis.fetch` 换成 mock，
覆盖登录、分页、系列章节、预览、镜像故障转移、收藏工作流等路径。

## 实现要点

1. **图片地址只有一种形态**：章节里存的永远是官方 `i.pximg.net` 地址，
   下载时才按当前镜像池重写主机名。切换镜像不需要重建章节、不会让已下载的缓存错位。
2. **二进制透传头**：`fetchImageBytes` 一律带 `x-rquickjs-host-offload-binary-v1: 1`，
   并按 `byteOffset` 构造 `Uint8Array`（宿主 `arrayBuffer()` 可能带偏移）。
3. **章节模型**：一个作品 = 一章，作品内多页 = `pages`；
   属于系列（`series`）时把同系列作品列成多章，`groupTitle` 统一为系列名，`order` 全局递增。
4. **不用 axios**：宿主是 QuickJS，`fetch` 是原生能力，少 40KB 依赖，也少一层适配风险。
5. **配置信封**：宿主 Dart 端 `pluginConfig.save` 会尝试 `jsonDecode`，
   所以 `state.ts` 对「对象 / JSON 文本」两种回读形态都做兼容。

## 已知限制

- **必须登录**：这是 pixiv 的接口限制，不是插件选择。
- **没有独立点赞**：pixiv 的「赞」就是收藏，所以 `allowLike: false`，收藏即点赞。
- **热门排序需会员**：`sort=popular_desc` 对非会员会报错，插件按原样透传，失败时宿主会显示服务端文案。
- **R-18**：能否看到取决于 pixiv 账号设置与榜单模式，插件不额外过滤。
- **镜像可用性随时变化**：社区反代挂了就换一个填进设置，或在 `net.apiBase` 填自建反代。

## 许可

插件代码 MIT。pixiv 的内容版权归原作者与 pixiv 所有，本插件只做接口适配，不存储、不分发任何作品。
