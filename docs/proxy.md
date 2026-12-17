# 使用反代访问 pixiv（网络连不上时）

如果你的网络连 `app-api.pixiv.net` / `oauth.secure.pixiv.net` 超时，可以用一个部署在境外的
反向代理。插件本身不需要改代码，只要在设置里填反代地址即可。

本文以开源的
[TheMyceliumOfAntan/pixiv-proxy-api](https://github.com/TheMyceliumOfAntan/pixiv-proxy-api)
为例（它是 [vmoranv/pixiv-proxy](https://github.com/vmoranv/pixiv-proxy) 的改进版，
额外修了 OAuth 路径、默认开启 OAuth 反代，并支持图片 / 网页版 ajax / 静态资源反代）。

## 它转发什么

```
你的程序 ──HTTPS──▶ 你的反代域名 ──HTTPS──▶ pixiv 官方主机
```

| 请求路径 | 转发到 | 用途 |
| --- | --- | --- |
| `/api/v1/...`、`/api/v2/...` | `app-api.pixiv.net/...` | 搜索、排行、详情、收藏、评论 |
| `/api/auth/token` | `oauth.secure.pixiv.net/auth/token` | refresh_token 换 access_token |
| `/api/image/...`、`/image/...` | `i.pximg.net/...` | 图片 |
| `/api/web/...`、`/web/...` | `www.pixiv.net/...` | 网页版 ajax（本插件暂未用） |

> 注意它是**反向代理**，只转发到固定的 pixiv 主机，不能当梯子用。

## 部署（选一个）

### 方式 A：Vercel（功能最全）

1. 打开仓库，点 **Deploy with Vercel**（或 Fork 后在 vercel.com/new 导入）；
2. 直接 Deploy，不需要环境变量、不需要构建；
3. 在项目 **Settings → Domains** 绑定自己的域名（根据提示加 CNAME）。

> 直接用 `*.vercel.app` 可能被 Deployment Protection 拦住（返回登录页），
> 建议绑定自定义域名。

### 方式 B：Cloudflare Workers

把仓库里的 `cloudflare-worker-pixiv-proxy.js` 贴到 Worker 编辑器，或点
**Deploy to Cloudflare Workers**。仓库里的 Worker 版是基础版（只有 API / 图片 / OAuth）。

> pixiv 会拦 `*.workers.dev`，Workers 方案**必须**绑定自定义域名。

部署完确认一下（把 `<BASE>` 换成 `https://你的域名/api`）：

```bash
curl -i "$BASE/v1/illust/ranking?mode=day"
# 返回 400 / 401 JSON 都算反代通了（说明请求到了 pixiv）；返回 HTML 登录页则没通
```

## 填进插件

设置 → 网络与镜像：

| 设置 | 值 |
| --- | --- |
| `net.apiBase` | `https://你的域名/api` |
| `net.oauthBase` | `https://你的域名/api` |
| `net.mirrorPool` | 默认池前面加 `https://你的域名/api/image` |

说明：

- 插件拼请求的方式是「base + 路径」：API 用 `/v1/...`，OAuth 用 `/auth/token`，
  与上面的路由表正好对上。
- 图片镜像是「换主机名、保留路径」：`https://i.pximg.net/img-original/...` 会变成
  `https://你的域名/api/image/img-original/...`，命中 `/api/image/*`。
- 三个字段都支持逗号分隔多个地址，插件会按顺序尝试、失败自动降级。
- 反代域名如果被公开、有人刷流量，Vercel 免费额度会被打满；建议按仓库 README 加
  `PROXY_TOKEN` 校验，或只自己用。

## 登录要注意的

- 插件的登录页只需要 **refresh_token**。pixiv 已关闭 `grant_type=password`
  （`1508 The grant type is unauthorized for this client_id`），账号密码登录不可用。
- 拿 refresh_token 的方式见 `tools/get-refresh-token.py`；它走的是
  `app-api.pixiv.net` 的网页登录页和 `oauth.secure.pixiv.net/auth/token`，
  在能直连的电脑上跑最稳。
- 插件登录请求如果还是超时：确认 `net.oauthBase` 已填反代地址并保存，
  然后回到登录页重新点一次登录（插件会对每个 OAuth 地址重试 2 次）。
- 反代只影响「取 token」和「请求 API」，图片走的是镜像池，两者互不影响。

## 已知限制（来自反代项目）

- 密码登录不可用，只能 refresh_token / PKCE。
- pixiv 登录页带域名绑定的验证码与 Cookie，不能通过反代做网页登录；
  需要网页会话时请在自己能直连的环境登录，再用 `X-Pixiv-Cookie` 传入 `PHPSESSID`。
- App API 的评论接口已下线；本插件的评论页在反代下可能返回空/失败，
  后续可改用网页版 `/web/ajax/street/comments/roots`。
- 反代只解决连通性，不绕过 pixiv 的账号权限（R-18、热门排序会员限制照旧）。
