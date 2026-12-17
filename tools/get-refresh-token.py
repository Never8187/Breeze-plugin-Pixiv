#!/usr/bin/env python3
"""用 PKCE 授权码流程换一个 pixiv refresh_token（无第三方依赖）。

用法：
    python3 tools/get-refresh-token.py

流程：
    1. 脚本生成 code_verifier / code_challenge，打印一个登录链接；
    2. 用浏览器打开链接、登录 pixiv（手机也能打开，登录后可能停在 pixiv:// 的回调页）；
    3. 复制浏览器地址栏里 `pixiv://account/login?code=...` 的 code；
    4. 粘贴回终端，脚本换出 refresh_token。

拿到 refresh_token 后，粘贴到 Breeze 里本插件的「设置 → 账号 → refresh_token」即可，
或直接用插件登录页的 refresh_token 输入框。

注意：这一步需要你的网络能访问 app-api.pixiv.net / oauth.secure.pixiv.net。
如果脚本因为参数变化失效，用抓包工具（如 mitmproxy / Reqable）从 pixiv App 登录请求里
拿 `refresh_token` 字段也一样。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

CLIENT_ID = "MOBrBDS8blbauoSck0Zf"
CLIENT_SECRET = "lsACyCD94FhDUtGTXi3QzcFE2uU1hqtDaKeqrdwj"
LOGIN_URL = "https://app-api.pixiv.net/web/v1/login"
REDIRECT_URI = "https://app-api.pixiv.net/web/v1/users/auth/pixiv/callback"
TOKEN_URL = "https://oauth.secure.pixiv.net/auth/token"

HEADERS = {
    "User-Agent": "PixivAndroidApp/5.0.234 (Android 13.0; Pixel 5)",
    "App-OS": "android",
    "App-OS-Version": "13.0",
    "App-Version": "5.0.234",
    "Accept-Language": "zh-cn",
    "Referer": "https://app-api.pixiv.net/",
}


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def generate_pkce() -> tuple[str, str]:
    verifier = b64url(os.urandom(32))
    challenge = b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    return verifier, challenge


def post_form(url: str, data: dict[str, str]) -> dict:
    body = urllib.parse.urlencode(data).encode("utf-8")
    headers = dict(HEADERS)
    headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def extract_code(pasted: str) -> str:
    text = pasted.strip()
    if not text:
        return ""
    if "code=" in text:
        query = urllib.parse.urlparse(text).query or text.split("?", 1)[-1]
        params = urllib.parse.parse_qs(query)
        return (params.get("code") or [""])[0]
    return text


def main() -> int:
    verifier, challenge = generate_pkce()
    login_url = (
        f"{LOGIN_URL}?code_challenge={challenge}"
        "&code_challenge_method=S256&client=pixiv-android"
    )

    print("=" * 72)
    print("1) 用浏览器打开下面的链接并登录 pixiv：")
    print()
    print(login_url)
    print()
    print("2) 登录完成后地址栏会跳到 pixiv://account/login?code=...")
    print("   把整段地址（或只复制 code= 后面那串）粘贴到这里：")
    print("=" * 72)

    try:
        pasted = input("\ncode> ")
    except (EOFError, KeyboardInterrupt):
        print("\n已取消")
        return 1

    code = extract_code(pasted)
    if not code:
        print("没有读到 code，退出。")
        return 1

    print("\n正在用 code 换 token …")
    try:
        result = post_form(
            TOKEN_URL,
            {
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "grant_type": "authorization_code",
                "include_policy": "true",
                "code": code,
                "code_verifier": verifier,
                "redirect_uri": REDIRECT_URI,
            },
        )
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:400]
        print(f"失败：HTTP {error.code}\n{detail}")
        print("\n常见原因：code 已用过 / 过期（5 分钟）、redirect_uri 不匹配、网络需要代理。")
        return 1
    except Exception as error:  # noqa: BLE001
        print(f"失败：{error}")
        print("如果你的网络访问不了 oauth.secure.pixiv.net，请先挂代理再试。")
        return 1

    refresh_token = result.get("refresh_token", "")
    access_token = result.get("access_token", "")
    user = result.get("user") or {}

    if not refresh_token:
        print("响应里没有 refresh_token：")
        print(json.dumps(result, ensure_ascii=False, indent=2)[:800])
        return 1

    print("\n登录成功：", user.get("name") or user.get("account") or user.get("id"))
    print("\nrefresh_token（长期有效，粘贴进插件设置）：\n")
    print(refresh_token)
    print("\naccess_token（约 1 小时，仅调试用）：\n")
    print(access_token)
    print("\n提醒：refresh_token 等同于账号登录凭据，别贴到公开的地方。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
