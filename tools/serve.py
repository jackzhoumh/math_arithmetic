"""Serve the built exercise page to browsers on the same LAN."""
import argparse
import json
import re
import socket
import subprocess
from functools import partial
from html import unescape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
RELEASE = "index.html"
DIST_RELEASE = "dist/index.html"
PUBLIC_FILES = {
    "/": RELEASE,
    "/index.html": RELEASE,
    "/dist/index.html": DIST_RELEASE,
    "/dist/math_arithmetic.html": "dist/math_arithmetic.html",
    "/math.html": RELEASE,
    "/dist/math.html": DIST_RELEASE,
}
# Previously opened split-file pages may still request these resources.
LEGACY_ASSETS = {
    "/assets/app.js": ("text/javascript", "location.replace('/math.html');\n"),
    "/assets/app.css": ("text/css", "/* Styles are embedded in index.html. */\n"),
    "/assets/calculator/index.html": (
        "text/html", '<!doctype html><meta charset="utf-8">'
        '<a href="/math.html" target="_top">打开四则运算</a>',
    ),
}


def lan_addresses():
    """Prefer physical Wi-Fi and Ethernet interfaces on a machine that also has VPNs."""
    try:
        rows = json.loads(subprocess.check_output(["ip", "-j", "-4", "addr", "show", "up"], stderr=subprocess.DEVNULL))
        physical = [r for r in rows if (Path("/sys/class/net") / r["ifname"] / "device").exists()]
        physical.sort(key=lambda r: not (Path("/sys/class/net") / r["ifname"] / "wireless").exists())
        result = [a["local"] for r in physical for a in r["addr_info"] if a["scope"] == "global"]
        if result:
            return list(dict.fromkeys(result))
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        pass
    try:
        return sorted({a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
                       if not a[4][0].startswith("127.")})
    except OSError:
        return []


class PracticeFiles(SimpleHTTPRequestHandler):
    def send_head(self):
        requested = unquote(urlsplit(self.path).path)
        target = PUBLIC_FILES.get(requested)
        if target is not None:
            self.path = "/" + target
            return super().send_head()
        asset = LEGACY_ASSETS.get(requested)
        if requested == "/assets/THIRD-PARTY-NOTICES.txt":
            try:
                source = (Path(self.directory) / RELEASE).read_bytes().decode("utf-8")
            except (OSError, UnicodeError):
                source = ""
            notices = re.search(r'<template id="[^"]+"><pre>(.*?)</pre></template>', source, re.DOTALL)
            if notices:
                asset = ("text/plain", unescape(notices[1]))
        if asset is None:
            self.send_error(404)
            return None
        media_type, text = asset
        content = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", media_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        return BytesIO(content)


def main():
    parser = argparse.ArgumentParser(description="四则运算局域网服务")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--bind", default="0.0.0.0")
    args = parser.parse_args()
    handler = partial(PracticeFiles, directory=str(ROOT))
    with ThreadingHTTPServer((args.bind, args.port), handler) as httpd:
        port = httpd.server_port
        if args.bind in ("127.0.0.1", "0.0.0.0"):
            print(f"本机打开 http://127.0.0.1:{port}/", flush=True)
        hosts = lan_addresses() if args.bind == "0.0.0.0" else [args.bind]
        for host in hosts:
            if host != "127.0.0.1":
                print(f"局域网打开 http://{host}:{port}/", flush=True)
        if not hosts:
            print(f"同一 Wi-Fi 下访问 http://电脑的局域网IP:{port}/", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
