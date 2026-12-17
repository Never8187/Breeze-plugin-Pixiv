// 本地联调服务器：把 dist bundle 挂在 http 上，Breeze 里用「网络安装」填这个地址。
//
//   node build/dev-server.mjs        # 默认 7878
//   PORT=8080 node build/dev-server.mjs
//
// 修改 src 后自动重建（不重启进程）。

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { watch } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf-8"));
const bundleName = `${pkg.name}.bundle.cjs`;
const bundlePath = resolve(root, "dist", bundleName);
const port = Number(process.env.PORT || 7878);

const logs = [];

function buildOnce() {
  return new Promise((resolveBuild) => {
    const child = spawn(process.execPath, [resolve(root, "build/build.mjs")], { stdio: "inherit" });
    child.on("exit", () => resolveBuild());
  });
}

await buildOnce();

let building = false;
watch(resolve(root, "src"), { recursive: true }, async () => {
  if (building) return;
  building = true;
  try {
    await buildOnce();
  } finally {
    building = false;
  }
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (url.pathname === "/log" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      logs.push(body);
      if (logs.length > 500) logs.shift();
      try {
        console.log("[plugin]", body.slice(0, 2000));
      } catch {
        /* ignore */
      }
      res.writeHead(204).end();
    });
    return;
  }

  if (url.pathname === "/" || url.pathname.endsWith(".json")) {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(await readFile(resolve(root, "manifest.json"), "utf-8"));
    return;
  }

  if (url.pathname.endsWith(".br")) {
    try {
      const body = await readFile(`${bundlePath}.br`);
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("no bundle");
    }
    return;
  }

  try {
    const body = await readFile(bundlePath);
    const info = await stat(bundlePath);
    res.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "content-length": body.length,
      "x-bundle-mtime": String(info.mtimeMs),
    });
    res.end(body);
  } catch {
    res.writeHead(404).end(`bundle not found: ${bundleName}`);
  }
});

server.listen(port, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((net) => net && net.family === "IPv4" && !net.internal)
    .map((net) => net.address);
  console.log(`[dev] bundle: http://localhost:${port}/${bundleName}`);
  for (const ip of ips) console.log(`[dev] bundle: http://${ip}:${port}/${bundleName}`);
  console.log(`[dev] log:    http://localhost:${port}/log`);
  console.log("[dev] 在 Breeze 插件商店 → 浏览安装 → 网络安装 里填上面的 bundle 地址");
});
