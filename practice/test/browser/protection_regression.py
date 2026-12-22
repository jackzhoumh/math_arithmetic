"""Exercise real single-file releases and upgrade them at one isolated browser origin."""
import argparse
import base64
import hashlib
import html as markup
import json
import lzma
import re
import statistics
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from browser import answer_of, first_use_password_flow, open_password_editor, save, set_first_password, settings
from release_helpers import KEY, dom, install_practice_fixture, saved
from preview_fixtures import KDOCS_COMMENT, PreviewHead, feishu_fixture, kdocs_fixture

URL = "http://localhost:8243/index.html"
PASSWORD = "four-operations.settings-password.v1"
BACKUP = "four-operations.backup.v1"
AUDIT = """(() => {
  const mode = new URL(location.href).searchParams.get('crypto');
  const usage = window.usage = {reads:0,storage:0,calls:[]};
  const api = crypto.subtle;
  Object.defineProperty(crypto, 'subtle', {get() {
    usage.reads++;
    if (mode==='forbidden') throw new Error('software release accessed SubtleCrypto');
    return mode==='missing' ? undefined : api;
  }});
  if (api) for (const name of ['digest','sign','deriveBits']) {
    const original = api[name].bind(api);
    api[name] = (...args) => {
      usage.calls.push(name);
      if (mode==='unsupported') return Promise.reject(new DOMException('test','NotSupportedError'));
      return original(...args);
    };
  }
  for (const [proto, name] of [[Storage.prototype,'getItem'],[Storage.prototype,'setItem'],[IDBFactory.prototype,'open']]) {
    const original = proto[name];
    proto[name] = function(...args) { usage.storage++; return original.apply(this,args); };
  }
})();"""


def render_context(browser, files, start):
    ctx = browser.new_context(viewport={"width": 1440, "height": 1100})
    ctx.add_init_script(AUDIT)
    current = [start]
    unexpected = []

    def serve(route):
        if route.request.url.split("?")[0] == URL:
            route.fulfill(content_type="text/html; charset=utf-8", body=files[current[0]])
        else:
            unexpected.append(route.request.url)
            route.abort()
    ctx.route("**/*", serve)
    return ctx, current, unexpected


def static_checks(versions):
    for name in ["native", "software"]:
        html = versions[name]
        manifest = json.loads(re.search(r'<script type="application/json">(.*?)</script>', html).group(1))
        assert manifest["webCrypto"] == (name == "native")
        chunks = re.findall(r'<script type="application/octet-stream">([^<]*)', html)
        clear = []
        for data, row in zip(chunks, manifest["sections"], strict=True):
            packed = base64.b64decode(data, validate=True)
            assert packed[:6] == b"\xfd7zXZ\0" and packed[7] == 1
            source = lzma.decompress(packed)
            for blob, size, digest in [(packed, "packedBytes", "packedSha512"), (source, "bytes", "sha512")]:
                assert len(blob) == row[size] and hashlib.sha512(blob).hexdigest() == row[digest]
            clear.append(source.decode())
        assert ".question-grid" not in clear[0] and "data-question" not in clear[1]
        if name == "software":
            assert all("subtle" not in code for code in [*clear, html.split("<script>")[-1]])
    print("XZ CRC32, all packed/raw SHA-512 values, DOM names and software-only code: OK", flush=True)


def damaged_files(browser, versions):
    source = versions["native"]
    cases = {"shell": source.replace("<title>四则运算", "<title>修改"),
             "manifest": source.replace('"webCrypto":true', '"webCrypto":false'),
             "loader": source.replace("<script>", "<script>/* changed */")}
    matches = list(re.finditer(r'<script type="application/octet-stream">([^<]+)', source))
    for name, block in zip(["style", "application", "calculator"], matches, strict=True):
        pos = block.start(1) + 80
        cases[name] = source[:pos] + ("B" if source[pos] == "A" else "A") + source[pos + 1:]
    ctx, current, unexpected = render_context(browser, cases, "shell")
    try:
        for name in cases:
            current[0] = name
            page = ctx.new_page()
            page.goto(URL, wait_until="networkidle")
            alert = page.get_by_role("alert")
            expect(alert).to_contain_text("重新获取完整的网页")
            if name == "loader":
                expect(alert).to_contain_text("打开原始 HTML 附件")
            else:
                expect(alert).to_contain_text("完整性校验失败")
            assert page.get_by_role("button", name="设置", exact=True).count() == 0
            assert page.evaluate("window.usage.storage") == 0
            page.close()
        assert not unexpected, unexpected
    finally:
        ctx.close()
    ctx, _, _ = render_context(browser, versions, "native")
    ctx.add_init_script("""document.addEventListener('DOMContentLoaded',()=>{
      document.querySelector('template').content.querySelector('pre').firstChild.splitText(13);
    },{once:true});""")
    try:
        page = ctx.new_page()
        page.goto(URL)
        saved(page)
    finally:
        ctx.close()
    print("Six file changes stopped before storage; equivalent split DOM text passed: OK", flush=True)


def enable_calculator(page):
    page.get_by_role("tab", name="显示与工具").click()
    toggle = page.get_by_role("switch", name="显示科学计算器")
    if toggle.get_attribute("aria-checked") != "true":
        toggle.click()
    save(page)


def decoded_sections(browser, files):
    ctx, _, unexpected = render_context(browser, files, "native")
    ctx.add_init_script("""(() => {
      const params = new URL(location.href).searchParams, fail = params.get('damageRaw');
      if (params.has('portableBase64')) Object.defineProperty(Uint8Array,'fromBase64',{value:undefined});
      const sizes = window.decodedSections = [0,0,0];
      const api = crypto.subtle, digest = api.digest.bind(api);
      api.digest = (algorithm, input) => {
        const text = document.querySelector('script[type="application/json"]')?.textContent;
        if (text && algorithm === 'SHA-512') {
          const section = JSON.parse(text).sections.findIndex(s => s.bytes === input.byteLength);
          if (section >= 0) {
            sizes[section]++;
            if (fail === String(section)) {
              const modified = new Uint8Array(input).slice();
              modified[0] ^= 1;
              return digest(algorithm, modified);
            }
          }
        }
        return digest(algorithm, input);
      };
    })()""")
    try:
        for which in (0, 1, 2, None):
            page = ctx.new_page()
            page.goto(URL + "?damageRaw=" + str(which) + ("&portableBase64" if which is None else ""))
            if which in (0, 1):
                expect(page.get_by_role("alert")).to_contain_text("完整性校验失败")
                assert page.evaluate("window.usage.storage") == 0
            else:
                settings(page)
                assert page.evaluate("window.decodedSections") == [1, 1, 0]
                enable_calculator(page)
                button = page.get_by_role("button", name="科学计算器", exact=True)
                button.click()
                if which == 2:
                    expect(page.get_by_text("计算器资源校验失败，请重新获取完整的网页。")).to_be_visible()
                    expect(page.locator("iframe")).to_have_count(0)
                else:
                    expect(page.frame_locator('iframe').locator('#expr')).to_be_visible()
                    page.locator(dom(".calculator-modal .ant-modal-close")).click()
                    button.click()
                    expect(page.frame_locator('iframe').locator('#expr')).to_be_visible()
                assert page.evaluate("window.decodedSections") == [1, 1, 1]
            page.close()
        assert not unexpected, unexpected
    finally:
        ctx.close()
    print("Raw SHA-512 gates for style, app and calculator; calculator decoded once on first request: OK", flush=True)


def preview_baselines(browser, html):
    """Exercise exact shell admission independently of XZ backend selection."""
    head = PreviewHead(html)
    start, end, _ = head.meta["policy"]
    tag, comment = html[start:end], KDOCS_COMMENT
    preview, policy = kdocs_fixture(html)
    title = '已匹配金山预览外壳'
    cases = [
        ('original', html, 'native', False), ('original-js', html, 'blocked', False),
        ('preview-native', preview, 'native', True), ('preview-js', preview, 'blocked', True),
        ('preview-absent', preview, 'absent', True),
    ]
    refs = head.fingerprints()
    assert len(set(refs[1:])) == 3
    switched = refs.copy()
    switched[1], switched[2] = switched[2], switched[1]
    for label, modified in [
        ('missing-csp', html.replace(tag, '', 1)),
        ('different-comment', preview.replace(comment, '<!--[sanitized: meta CSP removed]-->', 1)),
        ('extra-comment', preview.replace(comment, comment + '<!--extra-->', 1)),
        ('different-attribute', preview.replace('<html lang="zh-CN">', '<html lang="zh-CN" dir="ltr">', 1)),
        ('extra-script', preview.replace('</body>', '<script>/* extra */</script></body>', 1)),
        ('swapped-anchors', preview.replace(":".join(refs), ":".join(switched), 1)),
    ]:
        assert modified not in (html, preview)
        cases.append((label, modified, 'reject', False))

    for label, data, mode, warning in cases:
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        try:
            # A response CSP stays in force even for fixtures with a changed DOM.
            ctx.route("**/*", lambda r: r.fulfill(content_type="text/html; charset=utf-8", body=data,
                headers={'Content-Security-Policy': policy}) if r.request.url == URL else r.abort())
            ctx.add_init_script(AUDIT)
            ctx.add_init_script("""(() => {
              const mode=MODE;
              window.xzCompilations=0;
              if(mode==='absent') { Object.defineProperty(globalThis,'WebAssembly',{value:undefined}); return; }
              const instantiate=WebAssembly.instantiate.bind(WebAssembly);
              WebAssembly.instantiate=(...args)=>{
                window.xzCompilations++;
                if(mode==='blocked') return Promise.reject(new WebAssembly.CompileError('fixture'));
                return instantiate(...args);
              };
            })();""".replace('MODE', repr(mode)))
            page = ctx.new_page()
            warnings = []
            page.on('console', lambda message: warnings.append(message.text) if
                    message.type == 'warning' and title in message.text else None)
            page.goto(URL)
            if mode == 'reject':
                expect(page.get_by_role('alert')).to_contain_text('网页结构与已登记外壳不匹配')
                assert not warnings
                assert page.evaluate('[usage.storage, xzCompilations]') == [0, 0]
                continue
            saved(page)
            banner = page.get_by_role('alert').filter(has_text=title)
            expect(banner).to_have_count(int(warning))
            if warning:
                expect(banner).to_be_visible()
                expect(banner).to_contain_text('CSP')
                box = banner.bounding_box()
                assert box and 0 <= box['y'] and box['y'] + box['height'] <= 844
            assert len(warnings) == int(warning)
            if label == 'preview-js':
                first_use_password_flow(page, '练习验收7')
                expect(banner).to_be_visible()
                assert len(warnings) == 2  # One visible warning and console event per page load.
                settings(page, '练习验收7')
                enable_calculator(page)
                page.get_by_role('button', name='科学计算器', exact=True).click()
                expect(page.frame_locator('iframe').locator('#expr')).to_be_visible()
                page.locator(dom('.calculator-modal .ant-modal-close')).click()
                expect(banner).to_be_visible()
            assert page.evaluate('xzCompilations') == (0 if mode == 'absent' else 1)
        finally:
            ctx.close()
    print("Exact original and KDocs shell, visible warning, live XZ probe, lazy calculator and six refusals: OK", flush=True)


def feishu_baseline(browser, html, full=True):
    """Let the unmodified captured guard generate the actual sibling of <head> during parsing."""
    fixture, rule, guard_text, style_text, tag = feishu_fixture(html)
    cases = [("verified", fixture)]
    if full:
        cases += [
            ("guard text", fixture.replace(guard_text, guard_text + " ", 1)),
            ("head style", fixture.replace(style_text, style_text + " ", 1)),
            ("print style", fixture),
            ("extra node", fixture.replace("</head>", "<!--extra--></head>", 1)),
            ("policy", fixture.replace(tag, tag.replace(markup.escape(rule), markup.escape(rule + "form-action 'none';")), 1)),
            ("body", fixture.replace("<h1>四则运算</h1>", "<h1>更改的练习文件</h1>", 1)),
        ]
    for name, content in cases:
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        try:
            ctx.route("**/*", lambda r: r.fulfill(content_type="text/html; charset=utf-8", body=content,
                headers={"Content-Security-Policy": rule}) if r.request.url == URL else r.abort())
            ctx.add_init_script(AUDIT)
            ctx.add_init_script("""(() => {
              window.guardXZ = 0;
              const api = globalThis.WebAssembly;
              if (api) { const native = api.instantiate.bind(api);
                api.instantiate=(...args)=>{ window.guardXZ++; return native(...args) }; }
            })()""")
            if name == "print style":
                ctx.add_init_script("""document.addEventListener('DOMContentLoaded',()=>{
                  document.documentElement.childNodes[1].append(' ');
                }, {once:true})""")
            page = ctx.new_page()
            notes = []
            page.on("console", lambda m: notes.append(m.text) if m.type == "warning" and "已匹配飞书" in m.text else None)
            page.goto(URL)
            if name != "verified":
                expect(page.get_by_role("alert")).to_contain_text("网页结构与已登记外壳不匹配")
                assert page.evaluate("[usage.storage,guardXZ]") == [0, 0] and not notes
                continue
            saved(page)
            banner = page.get_by_role("alert").filter(has_text="已匹配飞书附件预览")
            expect(banner).to_be_visible()
            assert len(notes) == 1
            if full:
                first_use_password_flow(page, "预览练习7")
                settings(page, "预览练习7")
                enable_calculator(page)
                page.get_by_role("button", name="科学计算器", exact=True).click()
                expect(page.get_by_text("飞书附件预览限制嵌入页面。请下载原 HTML，用系统浏览器打开后使用科学计算器。")).to_be_visible()
                expect(page.locator("iframe")).to_have_count(0)
                expect(banner).to_be_visible()
        finally:
            ctx.close()
    if full:
        embedded_feishu(browser, [fixture])
    print("Exact Feishu capture, host CSP, worksheet entry" +
          (", grading/password, calculator notice, opaque origin and negatives: OK" if full else ": OK"), flush=True)


def embedded_feishu(browser, documents):
    """Reopen the attachment in a frame with an opaque origin, including after an update."""
    ctx = browser.new_context()
    try:
        wrapper = ""
        ctx.route("**/*", lambda r: r.fulfill(content_type="text/html; charset=utf-8", body=wrapper)
                  if r.request.url == URL else r.abort())
        page = ctx.new_page()
        for document in documents:
            wrapper = '<iframe title="附件" width="1000" height="520" sandbox="allow-scripts" srcdoc="' + markup.escape(document, quote=True) + '"></iframe>'
            page.goto(URL)
            child = page.frame_locator('iframe[title="附件"]')
            expect(child.get_by_role("alert").filter(has_text="已匹配飞书附件预览")).to_be_visible()
            entry = child.get_by_role("article", name="第 1 题", exact=True)
            entry.locator("input").first.fill(str(answer_of(entry)))
            child.get_by_role("button", name="检查答案").click()
            expect(entry.get_by_text("✓ 正确", exact=True)).to_be_visible()
            child.get_by_role("button", name="设置", exact=True).click()
            expect(child.get_by_text("浏览器存储不可用，正在使用页面内存。")).to_be_visible()
    finally:
        ctx.close()


def practice_checkpoint(page):
    return page.evaluate("""key => {const r=JSON.parse(localStorage.getItem(key));
      return {group:r.group, seed:r.seed, generator:r.generatorVersion ?? 1, uiSize:r.config.uiSize,
        entry:r.entries[0], points:r.points ?? '0'}; }""", KEY)


def preview_release_updates(browser, *releases):
    """Replace one URL repeatedly inside each host without relying on private DOM names."""
    assert len(releases) >= 2 and len(set(releases)) > 1, "请提供至少两个不同的预览成品"
    heads = [PreviewHead(html) for html in releases]
    digests = [head.fingerprints() for head in heads]
    hosts = [(kdocs_fixture, 2, "已匹配金山预览外壳"), (feishu_fixture, 3, "已匹配飞书附件预览")]
    for make, slot, title in hosts:
        attachments = [make(html)[:2] for html in releases]
        if make is feishu_fixture:
            embedded_feishu(browser, [document for document, _ in attachments])
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        try:
            active = attachments[0]
            unexpected = []

            def serve(route):
                if route.request.url == URL:
                    document, policy = active
                    route.fulfill(content_type="text/html; charset=utf-8", body=document,
                                  headers={"Content-Security-Policy": policy})
                else:
                    unexpected.append(route.request.url)
                    route.abort()

            ctx.route("**/*", serve)
            ctx.add_init_script(AUDIT)
            if make is kdocs_fixture:
                ctx.add_init_script("Object.defineProperty(globalThis, 'WebAssembly', {value:undefined})")
            page = ctx.new_page()
            page.goto(URL)
            saved(page)
            banner = page.get_by_role("alert").filter(has_text=title)
            expect(banner).to_be_visible()
            card = page.get_by_role("article", name="第 1 题", exact=True)
            expr = card.locator("span[aria-label]")
            original_expr = expr.get_attribute("aria-label")
            answer = answer_of(card)
            field = card.locator("input").first
            field.fill(str(answer + 1))
            page.get_by_role("button", name="检查答案").click()
            saved(page)
            pin = "换版🌙7"
            settings(page)
            set_first_password(page, pin)
            page.get_by_role("tab", name="显示与工具").click()
            page.get_by_role("spinbutton", name="界面字号").fill("17")
            save(page)
            state = practice_checkpoint(page)
            assert state["uiSize"] == 17 and state["entry"]["first"] == state["entry"]["latest"] == "wrong"

            for version, attachment in enumerate(attachments[1:], 1):
                if digests[version - 1][slot] != digests[version][slot]:
                    stale = heads[version].with_stale_ref(slot, digests[version - 1][slot])
                    active = make(stale)[:2]
                    page.reload()
                    expect(page.get_by_role("alert")).to_contain_text("网页结构与已登记外壳不匹配")
                    assert page.evaluate("usage.storage") == 0

                active = attachment
                page.reload()
                saved(page)
                expect(banner).to_be_visible()
                expect(expr).to_have_attribute("aria-label", original_expr)
                expect(field).to_have_value(state["entry"]["input"][0])
                assert practice_checkpoint(page) == state
                settings(page, pin, rejected="错误密码")
                page.get_by_role("tab", name="显示与工具").click()
                expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("17")
                page.get_by_role("button", name="取消", exact=True).click()
                correct = version % 2 == 1
                field.fill(str(answer if correct else answer + 1))
                page.get_by_role("button", name="检查答案").click()
                saved(page)
                updated = practice_checkpoint(page)
                assert updated["entry"]["first"] == "wrong" and updated["points"] == state["points"]
                assert updated["entry"]["latest"] == ("correct" if correct else "wrong")
                state = updated
            page.reload()
            saved(page)
            assert practice_checkpoint(page) == state and not unexpected
        finally:
            ctx.close()
    print(f"{len(releases)} releases at one URL in both hosts: stale refs rejected, settings/password/grades restored", flush=True)


def upgrade(browser, files, version):
    ctx, current, unexpected = render_context(browser, files, "baseline")
    pin = "旧版🌙" + str(version)
    try:
        page = ctx.new_page()
        page.goto(URL, wait_until="networkidle")
        page.get_by_role("button", name="设置", exact=True).wait_for()
        # Produce the signed build's input using the previous application's own replay and grading.
        fixture = """([key,v])=>{const s=JSON.parse(localStorage[key]);
          if(v===1) delete s.generatorVersion; else s.generatorVersion=v;
          Object.assign(s.config,{count:2,totalRange:[1,1],ranges:{'+':[1,1],'-':[0,0],'*':[0,0],'/':[0,0]}});
          s.entries=[{input:['','']},{input:['','']}];return s}"""
        if page.evaluate("key=>!!JSON.parse(localStorage[key]).integrity", KEY):
            install_practice_fixture(page, fixture, [KEY, version])
        else:
            record = page.evaluate(fixture, [KEY, version])
            page.evaluate("([key,s])=>localStorage.setItem(key,JSON.stringify(s))", [KEY, record])
        page.reload(wait_until="networkidle")
        card = page.get_by_role("article", name="第 1 题", exact=True)
        expression = card.locator("span[aria-label]").get_attribute("aria-label")
        page.get_by_role("button", name="检查答案").click()
        first, second = map(int, expression.split(" + "))
        card.locator("input").fill(str(first + second))
        page.get_by_role("button", name="检查答案").click()
        page.get_by_role("button", name="设置", exact=True).click()
        set_first_password(page, pin)
        get = lambda k: page.evaluate("k=>JSON.parse(localStorage[k])", k)
        old, credential = get(KEY), get(PASSWORD)
        old.pop("integrity", None)
        credential.pop("integrity", None)
        assert old["entries"][0]["first"] == "blank" and old["entries"][0]["latest"] == "correct"
        for mode, capability in [("native", "normal"), ("software", "forbidden"), ("native", "unsupported"), ("native", "missing")]:
            current[0] = mode
            page.goto(URL + "?crypto=" + capability)
            saved(page)
            record, auth = get(KEY), get(PASSWORD)
            assert record.pop("integrity")["v"] == 1 and auth.pop("integrity")["v"] == 1
            assert record == old and auth == credential
            assert card.locator("span[aria-label]").get_attribute("aria-label") == expression
            settings(page, pin, rejected="invalid")
            if mode == "software":
                editor = open_password_editor(page)
                pin = "更新🌙" + str(version)
                editor.get_by_label("新密码", exact=True).fill(pin)
                editor.get_by_label("确认新密码", exact=True).fill(pin)
                editor.get_by_role("button", name="保存新密码").click()
                expect(page.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible()
                before = credential
                credential = get(PASSWORD)
                credential.pop("integrity")
                assert before["salt"] != credential["salt"]
            data = page.evaluate("window.usage")
            if mode == "software":
                assert data["reads"] == 0
            elif capability != "missing":
                assert {"digest", "sign", "deriveBits"} <= set(data["calls"]), data
        assert not unexpected, unexpected
    finally:
        ctx.close()
    print("Historical generator v" + str(version) + ", grades, password, both releases and capability fallback: OK", flush=True)


def corrupt_all(page):
    page.evaluate("""async ([practice,pwd,backup]) => {
      const p=JSON.parse(localStorage[practice]); delete p.integrity; localStorage[practice]=JSON.stringify(p);
      localStorage.removeItem(pwd);
      function corrupt(c) { c[practice].time++; delete c[pwd]; return c; }
      sessionStorage[backup]=JSON.stringify(corrupt(JSON.parse(sessionStorage[backup])));
      await new Promise((resolve,reject)=>{
        const req=indexedDB.open(backup);
        req.onsuccess=()=>{const db=req.result, tx=db.transaction('cache','readwrite'), store=tx.objectStore('cache');
          const row=store.get('profile');row.onsuccess=()=>store.put(corrupt(row.result),'profile');
          tx.oncomplete=()=>{db.close();resolve()}; tx.onabort=()=>reject(tx.error)};
      });
    }""", [KEY, PASSWORD, BACKUP])


def records(browser, files):
    ctx, _, unexpected = render_context(browser, files, "native")
    try:
        page = ctx.new_page()
        page.goto(URL)
        settings(page)
        pin = "本机练习🌙"
        set_first_password(page, pin)
        page.get_by_role("button", name="取消", exact=True).click()
        for key, field in [(KEY, "group"), (KEY, "integrity"), (PASSWORD, "salt")]:
            old = page.evaluate("key=>localStorage[key]", key)
            page.evaluate("""([key,field])=>{const r=JSON.parse(localStorage[key]);
              if(field==='integrity') delete r.integrity;
              else if(field==='salt') r.salt='0'.repeat(32); else r.group++;
              localStorage[key]=JSON.stringify(r)}""", [key, field])
            page.reload()
            saved(page)
            expect(page.get_by_text("本地记录未通过校验，已从通过校验的副本恢复。")).to_be_visible()
            assert page.evaluate("key=>localStorage[key]", key) == old
        old = page.evaluate("key=>localStorage[key]", PASSWORD)
        settings(page, pin)
        editor = open_password_editor(page)
        pin = "更换🌙"
        editor.get_by_label("新密码", exact=True).fill(pin)
        editor.get_by_label("确认新密码", exact=True).fill(pin)
        editor.get_by_role("button", name="保存新密码").click()
        expect(page.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible()
        current = page.evaluate("key=>localStorage[key]", PASSWORD)
        page.evaluate("([k,v])=>localStorage.setItem(k,v)", [PASSWORD, old])
        page.reload()
        settings(page, pin, rejected="本机练习🌙")
        assert page.evaluate("key=>localStorage[key]", PASSWORD) == current
        corrupt_all(page)
        raw = page.evaluate("key=>localStorage[key]", KEY)
        page.reload()
        restart = page.get_by_role("button", name="开始新练习")
        expect(restart).to_be_visible()
        assert page.evaluate("key=>localStorage[key]", KEY) == raw
        restart.click()
        saved(page)
        assert page.evaluate("JSON.parse(localStorage['four-operations.rejected-practice.v1']).value") == raw
        page.reload()
        saved(page)
        page.get_by_role("button", name="设置", exact=True).click()
        expect(page.get_by_text("无法读取本浏览器的设置密码记录，请检查本地存储后重试。")).to_be_visible()
        expect(page.get_by_role("button", name="设置密码", exact=True)).to_have_count(0)
        assert not unexpected, unexpected
    finally:
        ctx.close()
    print("Authenticated recovery, stripped record, corrupted fallback metadata, retained original and credential lock: OK", flush=True)


def interrupted_password_write(browser, files):
    ctx, _, _ = render_context(browser, files, "native")
    ctx.add_init_script("""(() => {
      for(const name of ['indexedDB','sessionStorage']) Object.defineProperty(window,name,{value:undefined});
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if(window.interruptControl && key==='four-operations.integrity.v1')
          throw new DOMException('simulated interrupted commit','QuotaExceededError');
        return set.call(this,key,value);
      };
    })()""")
    try:
        page = ctx.new_page()
        page.goto(URL)
        settings(page)
        page.evaluate("window.interruptControl=true")
        set_first_password(page, "事务🌙")
        assert page.evaluate("localStorage.getItem('four-operations.integrity.v1.pending') !== null")
        page.reload()
        settings(page, "事务🌙", rejected="incorrect")
        assert page.evaluate("localStorage.getItem('four-operations.integrity.v1.pending') === null")
    finally:
        ctx.close()
    print("Interrupted multi-slot password commit recovered from its authenticated journal: OK", flush=True)


def benchmark(browser, paths):
    for name in ["baseline", "native", "software"]:
        starts, opens = [], []
        for _ in range(5):
            ctx = browser.new_context(viewport={"width": 1440, "height": 1100})
            ctx.set_offline(True)
            try:
                page = ctx.new_page()
                page.goto(paths[name].resolve().as_uri(), wait_until="commit")
                starts.append(round(page.evaluate("""() => new Promise((done,fail) => {
                  setTimeout(()=>fail('首题显示超时'),15000);
                  const ready=()=>document.querySelector('article[aria-label] input');
                  function tick(){ if(ready()) done(performance.now()); else requestAnimationFrame(tick) } tick()
                })""")))
                page.get_by_role("button", name="设置", exact=True).click()
                enable_calculator(page)
                button = page.get_by_role("button", name="科学计算器", exact=True)
                start = button.evaluate("b=>{const t=performance.now();b.click();return t}")
                opens.append(round(page.evaluate("""() => new Promise((done,fail) => {
                  setTimeout(()=>fail('计算器打开超时'),15000);
                  function tick() { if(document.querySelector('iframe')?.contentDocument?.getElementById('expr'))
                    done(performance.now()); else requestAnimationFrame(tick) } tick()
                })""") - start))
            finally:
                ctx.close()
        print(name, "ms to first question", starts, "median", statistics.median(starts),
              "ms click to calculator input", opens, "median", statistics.median(opens), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--native", type=Path)
    parser.add_argument("--software", type=Path)
    parser.add_argument("--browser", choices=["webkit", "chromium"], required=True)
    parser.add_argument("--executable")
    parser.add_argument("--measure", action="store_true")
    parser.add_argument("--preview-update", nargs="+", type=Path, metavar="HTML",
                        help="依次打开指定的 v3 或 v4 成品，运行飞书和金山的同址换版回归")
    args = parser.parse_args()
    paths = {name: getattr(args, name) for name in ["baseline", "native", "software"]}
    if args.preview_update:
        if len(args.preview_update) < 2 or any(paths.values()) or args.measure:
            parser.error("--preview-update 需要按顺序提供至少两个成品路径及浏览器选项")
    else:
        if not all(paths.values()):
            parser.error("完整验收需要 --baseline、--native 和 --software")
        files = {name: path.read_text(encoding="utf-8") for name, path in paths.items()}
        static_checks(files)
    with sync_playwright() as p:
        browser = getattr(p, args.browser).launch(headless=True, executable_path=args.executable)
        try:
            if args.preview_update:
                preview_release_updates(browser, *(path.read_text(encoding="utf-8") for path in args.preview_update))
            elif args.measure:
                benchmark(browser, paths)
            else:
                preview_release_updates(browser, files["native"], files["software"])
                preview_baselines(browser, files["native"])
                feishu_baseline(browser, files["native"])
                feishu_baseline(browser, files["software"], full=False)
                damaged_files(browser, files)
                decoded_sections(browser, files)
                for v in (1, 2, 3):
                    upgrade(browser, files, v)
                records(browser, files)
                interrupted_password_write(browser, files)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
