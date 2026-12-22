"""Apply reviewed host changes to the current attachment's source in browser regressions."""
import gzip
import hashlib
import os
import json
import re
from html import escape
from html.parser import HTMLParser
from pathlib import Path


class PreviewHead(HTMLParser):
    """Locate the actual head and meta tags, preserving all other source bytes."""
    def __init__(self, source):
        super().__init__()
        self.source = source
        self.offsets = [0, *(match.end() for match in re.finditer("\n", source))]
        self.inside = False
        self.start = None
        self.meta = {}
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attributes):
        if tag != "head" and not (self.inside and tag == "meta"):
            return
        line, col = self.getpos()
        pos = self.offsets[line - 1] + col
        end = pos + len(self.get_starttag_text())
        if tag == "head":
            self.inside = True
            self.start = end
            return
        attrs = dict(attributes)
        if attrs.get("http-equiv", "").lower() == "content-security-policy":
            name = "policy"
        elif attrs.get("name") == "math-integrity":
            name = "anchor"
        else:
            return
        assert name not in self.meta, f"duplicate {name} meta"
        self.meta[name] = (pos, end, attrs["content"])

    def handle_endtag(self, tag):
        if tag == "head":
            self.inside = False

    def fingerprints(self):
        refs = self.meta["anchor"][2].split(":")
        assert len(refs) == 4 and refs[0] in ("v3", "v4") and all(re.fullmatch("[0-9a-f]{128}", s) for s in refs[1:])
        return refs

    def with_stale_ref(self, index, old_digest):
        refs = self.fingerprints()
        refs[index] = old_digest
        start, end, current = self.meta["anchor"]
        tag = self.source[start:end].replace(current, ":".join(refs), 1)
        return self.source[:start] + tag + self.source[end:]


KDOCS_COMMENT = "<!-- [sanitized: meta CSP removed] -->"


def kdocs_fixture(source):
    start, end, policy = PreviewHead(source).meta["policy"]
    return source[:start] + KDOCS_COMMENT + source[end:], policy


def feishu_fixture(source):
    head = PreviewHead(source)
    pos, end, _ = head.meta["policy"]
    capture = os.environ.get("FEISHU_TEST_CAPTURE")
    if not capture:
        raise RuntimeError("Set FEISHU_TEST_CAPTURE to the approved local replay fixture")
    raw = gzip.decompress(Path(capture).read_bytes())
    if hashlib.sha512(raw).hexdigest() != "f2f054aa32893f2c6126795bc449886e10efd3f605437de3387e6251ba0e34253134a8d03a8029672d938fc3646055f941e0ca00fa2f6d7a0fe42ec0662457ae":
        raise ValueError("Unrecognized Feishu replay fixture")
    policy, guard, style, _ = json.loads(raw)["nodes"]

    def tag(node):
        name, attrs, children = node
        opening = "<" + name + "".join(f' {k}="{escape(v, quote=True)}"' for k, v in attrs) + ">"
        return opening if name == "meta" else opening + "".join(children) + "</" + name + ">"

    # The captured guard itself inserts the fourth node during real HTML parsing.
    prefix = tag(policy) + tag(guard) + tag(style)
    document = source[:head.start] + prefix + source[head.start:pos] + source[end:]
    assert guard[2][0] not in source
    return document, dict(policy[1])["content"], guard[2][0], style[2][0], tag(policy)
