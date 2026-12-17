// 构建：TS -> 单文件 CJS bundle -> brotli -> manifest.json
//
// 与官方插件一致：产物是 dist/<npmName>.bundle.cjs（QuickJS 直接 eval），
// 另外压一份 .br，manifest.json 由 src/get-info.ts 的静态快照生成。

import { build } from "esbuild";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf-8"));
const bundleName = `${pkg.name}.bundle.cjs`;

await mkdir(resolve(root, "dist"), { recursive: true });

const result = await build({
  entryPoints: [resolve(root, "src/index.ts")],
  outfile: resolve(root, "dist", bundleName),
  bundle: true,
  format: "cjs",
  platform: "neutral",
  target: "es2020",
  minify: true,
  sourcemap: false,
  legalComments: "none",
  // QuickJS-NG 没有 node 内建模块，也不能有运行时 npm 外部依赖
  external: [],
  logLevel: "warning",
  metafile: true,
});

const outPath = resolve(root, "dist", bundleName);
const source = await readFile(outPath);
const compressed = brotliCompressSync(source, {
  params: {
    [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
    [zlibConstants.BROTLI_PARAM_SIZE_HINT]: source.length,
  },
});
await writeFile(`${outPath}.br`, compressed);

// manifest：直接 import src/get-info.ts（Node 24 原生支持类型擦除）
const { buildManifestInfo } = await import(resolve(root, "src/get-info.ts"));
const manifest = buildManifestInfo();
manifest.version = pkg.version;
await writeFile(resolve(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");

// 版本一致性检查：getInfo 与 package.json 必须同版本
const info = await readFile(resolve(root, "src/constants.ts"), "utf-8");
const versionMatch = info.match(/PLUGIN_VERSION\s*=\s*"([^"]+)"/);
if (versionMatch && versionMatch[1] !== pkg.version) {
  console.warn(
    `[warn] PLUGIN_VERSION=${versionMatch[1]} 与 package.json=${pkg.version} 不一致，请同步`,
  );
}

const size = (await stat(outPath)).size;
const ratio = size ? ((compressed.length / size) * 100).toFixed(1) : "0.0";
console.log(`[build] ${bundleName}  ${size} B → br ${compressed.length} B (${ratio}%)`);
console.log(`[build] manifest.json  ${manifest.function.length} 个入口  v${manifest.version}`);
