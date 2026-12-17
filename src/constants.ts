/**
 * 插件级常量。
 *
 * 这里的 pixiv 客户端凭据是 pixiv Android 官方 App 内嵌的公开客户端标识，
 * 只用于把用户自己的 refresh_token 换成 access_token（OAuth 密码/刷新授权），
 * 不含任何用户隐私数据。
 */

/** 插件唯一 ID（UUID v4）。与 getInfo().uuid、manifest.uuid 保持一致。 */
export const PLUGIN_ID = "3f7c1a58-9d24-4b6e-8a10-6c0e2f5d7b93";

/** npm 包名：用于 jsDelivr 加速分发与「同步」检查更新。 */
export const NPM_NAME = "breeze-plugin-pixiv";

/** 插件版本。构建时会同步进 manifest.json 与 package.json。 */
export const PLUGIN_VERSION = "0.1.1";

/** 作品详情页（用于「在浏览器中打开」等场景）。 */
export const WEB_ILLUST_URL = "https://www.pixiv.net/artworks/";
export const WEB_USER_URL = "https://www.pixiv.net/users/";

/** pixiv App API 客户端凭据（公开值，pixivpy / pixiv-app-api 等均使用同一组）。 */
export const OAUTH_CLIENT_ID = "MOBrBDS8blbauoSck0ZfDbtuzpyT";
export const OAUTH_CLIENT_SECRET = "lsACyCD94FhDUtGTXi3QzcFE2uU1hqtDaKeqrdwj";

/** 默认 API 入口。可被设置项 net.apiBase 覆盖成自建反代。 */
export const DEFAULT_API_BASE = "https://app-api.pixiv.net";
/** 默认 OAuth 入口。可被设置项 net.oauthBase 覆盖（自建反代填 https://你的域名/api）。 */
export const DEFAULT_OAUTH_BASE = "https://oauth.secure.pixiv.net";

/**
 * 图片镜像池说明：镜像按「换主机名」方式工作，路径保持不变。
 * 若用自建反代（如 pixiv-proxy-api），把 https://你的域名/api/image 加进镜像池即可。
 */

/**
 * 官方图床域名。所有页面 URL 都会先规范成这个域下的地址，
 * 真正下载时再按镜像池重写主机名，这样切换镜像不需要重建章节数据。
 */
export const ORIGIN_IMAGE_HOST = "https://i.pximg.net";

/**
 * 默认图片镜像池（按顺序尝试）。
 *
 * - i.pixiv.re / pixiv.nl / pximg.eu.org：社区维护的 i.pximg.net 反代，
 *   路径与官方一致，直接把主机名换掉即可。
 * - i.pximg.net：官方直连，部分网络环境需要代理才通，放在最后兜底。
 */
export const DEFAULT_MIRROR_POOL = [
  "https://i.pixiv.re",
  "https://pixiv.nl",
  "https://pximg.eu.org",
  "https://i.pximg.net",
];

/**
 * 镜像探针路径：只要拿到 HTTP 响应（2xx/3xx/4xx）就算这台镜像活着，
 * 因为 404 同样证明 TLS + 服务端正常，只是这张测试图不在而已。
 * 用固定路径而不是随机作品，避免把「作品被删」误判成「镜像挂了」。
 */
export const MIRROR_PROBE_PATH = "/img-original/img/2019/11/29/18/09/49/78177272_p0.jpg";

/** 探针超时与并发。 */
export const PROBE_TIMEOUT_MS = 6000;
export const PROBE_CONCURRENCY = 4;

/** 镜像探测结果缓存时长（30 分钟）。 */
export const MIRROR_CACHE_TTL_MS = 30 * 60 * 1000;

/** 作品元数据缓存时长。 */
export const ILLUST_CACHE_TTL_MS = 15 * 60 * 1000;

/** 单次 API 请求超时。 */
export const API_TIMEOUT_MS = 15000;
/** OAuth 单次尝试超时：短一点，失败好快速换下一个反代/重试。 */
export const OAUTH_TIMEOUT_MS = 8000;

/** 单张图片默认超时。 */
export const IMAGE_TIMEOUT_MS = 30000;

/** 官方客户端的 UA / 头：App API 会校验 Referer 与 App 头，缺了容易被 403。 */
export const APP_HEADERS: Record<string, string> = {
  "app-os": "android",
  "app-os-version": "13.0",
  "app-version": "5.0.234",
  "user-agent": "PixivAndroidApp/5.0.234 (Android 13.0; Pixel 5)",
  "accept-language": "zh-cn",
  referer: "https://app-api.pixiv.net/",
};

/** 收藏夹（pixiv 只有「公开 / 非公开」两个桶）。 */
export const BOOKMARK_RESTRICT = {
  public: { id: "public", name: "公开收藏" },
  private: { id: "private", name: "非公开收藏" },
} as const;

/** 排行 mode（/v1/illust/ranking 的 mode 参数合法取值）。 */
export const RANKING_MODES = [
  { value: "day", label: "日榜" },
  { value: "week", label: "周榜" },
  { value: "month", label: "月榜" },
  { value: "day_male", label: "男性向" },
  { value: "day_female", label: "女性向" },
  { value: "week_original", label: "原创" },
  { value: "week_rookie", label: "新人" },
  { value: "day_r18", label: "R-18 日榜" },
  { value: "week_r18", label: "R-18 周榜" },
] as const;
