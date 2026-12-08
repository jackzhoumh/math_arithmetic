"""Test-side access to build selectors and authenticated, isolated exercise fixtures."""
import hashlib
import hmac
import json
import re
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
NAMES = json.loads((ROOT / "out/dom-names.json").read_text())
KEY = "four-operations.practice.v1"
PROFILE = "four-operations.integrity.v1"


def dom(text):
    for prefix, group in ((".", "classes"), ("#", "ids")):
        pattern = r"(?<![\w)\]])" + re.escape(prefix) + r"([\w-]+)"
        text = re.sub(pattern, lambda m: prefix + NAMES[group].get(m[1], m[1]), text)
    for name, private in NAMES["attributes"].items():
        text = text.replace(name, private).replace("dataset." + name[5:], "dataset." + private[5:])
    return text


def saved(page):
    # These semantic attributes survive a change of the build's private DOM names.
    page.locator('[aria-busy="false"]').filter(has=page.locator('section[aria-label="练习题"]')).wait_for()


def install_practice_fixture(page, editor, arg):
    saved(page)
    record = page.evaluate(editor, arg)
    secret = page.evaluate("k => JSON.parse(localStorage.getItem(k)).key", PROFILE)
    revision = max(time.time_ns() // 1_000_000, record.pop("integrity")["revision"] + 1)
    if not record["entries"]:
        record["entries"] = [{"input": ["", ""]} for _ in range(record["config"]["count"])]
    payload = json.dumps(["four-operations.record", 1, KEY, revision, record], ensure_ascii=False, separators=(",", ":"))
    tag = hmac.new(bytes.fromhex(secret), payload.encode(), hashlib.sha256).hexdigest()
    record["integrity"] = {"v": 1, "revision": revision, "tag": tag}
    page.evaluate("([k,v]) => localStorage.setItem(k, JSON.stringify(v))", [KEY, record])
