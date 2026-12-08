"""Exercise the distributed page using fresh browser contexts and temporary test passwords."""
from release_helpers import dom, install_practice_fixture, saved
import argparse
import re
import secrets
import shutil
import tempfile
from fractions import Fraction
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[3]
KEY = "four-operations.practice.v1"
PASSWORD_KEY = "four-operations.settings-password.v1"
STANDARD_COUNT = 20


def answer_of(card):
    tokens = iter(card.locator("span[aria-label]").get_attribute("aria-label").split())
    token = next(tokens, None)

    def take():
        nonlocal token
        old, token = token, next(tokens, None)
        return old

    def atom():
        part = take()
        if part != "(":
            return Fraction(part)
        value = addition()
        assert take() == ")"
        return value

    def product():
        value = atom()
        while token in ("×", "÷"):
            op = take()
            rhs = atom()
            value = value * rhs if op == "×" else value / rhs
        return value

    def addition():
        value = product()
        while token in ("+", "−"):
            op = take()
            rhs = product()
            value = value + rhs if op == "+" else value - rhs
        return value

    result = addition()
    assert token is None
    return result


def settle_dialog(dialog):
    # A visible dialog can still be zooming; wait for the final button position.
    expect(dialog).to_be_visible()
    dialog.evaluate("""async dialog => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.allSettled(dialog.getAnimations({subtree: true})
        .filter(a => Number.isFinite(a.effect?.getComputedTiming().iterations)).map(a => a.finished));
    }""")


def open_password_prompt(page, action="设置"):
    page.get_by_role("button", name=action, exact=True).click()
    dialog = page.get_by_role("dialog", name=re.compile("解锁设置"))
    settle_dialog(dialog)
    expect(page.get_by_role("tab", name="出题规则")).to_have_count(0)
    return dialog.get_by_label("设置密码", exact=True)


def open_password_editor(page, creating=False):
    action = "设置密码" if creating else "修改密码"
    page.get_by_role("button", name=action, exact=True).click()
    dialog = page.get_by_role("dialog", name="设置密码" if creating else "修改设置密码", exact=True)
    settle_dialog(dialog)
    return dialog


def settings(page, pin=None, rejected=None, action="设置"):
    saved(page)
    if pin is None:
        audit = page.evaluate_handle("""() => {
          const reads = [], original = Storage.prototype.getItem;
          Storage.prototype.getItem = function(key) {
            if (this === localStorage) reads.push(key);
            return original.call(this, key);
          };
          return () => { Storage.prototype.getItem = original; return reads; };
        }""")
        try:
            page.get_by_role("button", name=action, exact=True).click()
            expect(page.get_by_role("button", name="设置密码", exact=True)).to_be_visible()
            expect(page.get_by_role("dialog", name=re.compile("解锁设置"))).to_have_count(0)
        finally:
            reads = audit.evaluate("finish => finish()")
            audit.dispose()
        assert not reads, f"Opening passwordless settings read browser storage: {reads}"
    else:
        field = open_password_prompt(page, action)
        if rejected is not None:
            field.fill(rejected)
            page.get_by_role("button", name="进入设置").click()
            expect(page.get_by_text("设置密码不正确，请输入本浏览器保存的密码。", exact=True)).to_be_visible()
        field.fill(pin)
        page.get_by_role("button", name="进入设置").click()
    expect(page.get_by_role("tab", name="出题规则")).to_be_visible(timeout=15000)


def native_fill(field, value):
    # Model a password manager that only changes the native input's displayed value.
    field.evaluate("(input, text) => { input.value = text; }", value)


def set_first_password(page, pin):
    dialog = open_password_editor(page, creating=True)
    dialog.get_by_label("新密码", exact=True).fill(pin)
    dialog.get_by_label("确认新密码", exact=True).fill(pin)
    dialog.get_by_role("button", name="保存密码").click()
    expect(page.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible(timeout=15000)
    expect(page.get_by_role("button", name="修改密码", exact=True)).to_be_visible()


def first_use_password_flow(page, pin):
    settings(page)
    dialog = open_password_editor(page, creating=True)
    dialog.get_by_role("button", name="保存密码").click()
    expect(dialog.get_by_text("密码长度须为 1～10 个字符。")).to_be_visible()
    dialog.get_by_label("新密码", exact=True).fill(pin)
    dialog.get_by_role("button", name="取消", exact=True).click()
    expect(dialog).not_to_be_visible()
    setting_tab(page, "显示与工具")
    page.get_by_role("spinbutton", name="界面字号").fill("17")
    save(page)
    assert page.evaluate("k=>localStorage.getItem(k)", PASSWORD_KEY) is None
    card = page.locator(dom('[data-question="0"]'))
    expression = card.locator(dom(".expression")).get_attribute("aria-label")
    answer = str(answer_of(card))
    card.locator("input").fill(answer)
    page.get_by_role("button", name="检查答案").click()
    scores(page, f"1/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
    exercise = page.evaluate("k=>localStorage.getItem(k)", KEY)
    page.reload(wait_until="networkidle")
    assert card.locator(dom(".expression")).get_attribute("aria-label") == expression
    expect(card.locator("input")).to_have_value(answer)
    scores(page, f"1/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
    assert page.evaluate("k=>localStorage.getItem(k)", KEY) == exercise
    assert page.evaluate("k=>JSON.parse(localStorage[k]).config.uiSize", KEY) == 17
    settings(page)
    set_first_password(page, pin)
    page.get_by_role("button", name="取消", exact=True).click()
    field = open_password_prompt(page)
    field.fill("old-entry")
    native_fill(field, pin)
    field.press("Enter")
    expect(page.get_by_role("tab", name="出题规则")).to_be_visible(timeout=15000)
    page.get_by_role("button", name="取消", exact=True).click()


def save(page, fresh=False):
    page.get_by_role("button", name="保存并换一组" if fresh else "保存设置", exact=True).click()
    expect(page.get_by_role("tab", name="出题规则")).not_to_be_visible()


def setting_tab(page, label):
    drawer = page.get_by_role("dialog", name="练习设置")
    # The tab bar moves with the drawer wrapper during its opening animation.
    settle_dialog(drawer.locator(".."))
    tab = drawer.get_by_role("tab", name=label, exact=True)
    tab.click()
    expect(tab).to_have_attribute("aria-selected", "true")


def change_scheme(page, pin, label, gain=None, loss=None):
    settings(page, pin)
    setting_tab(page, "批改与计分")
    page.get_by_role("radio", name=label, exact=True).check()
    if gain:
        page.get_by_role("textbox", name="每题加分").fill(gain)
        page.get_by_role("textbox", name="每题扣分").fill(loss)
    save(page)


def scores(page, first, latest):
    saved(page)
    for name, value in [("first", first), ("latest", latest)]:
        loc = page.locator(dom(f'[data-score="{name}"]:visible'))
        expect(loc).to_have_text(re.compile("^" + re.escape(value).replace("/", r"\s*/\s*") + "$"))


def points(page, amount):
    expect(page.locator(dom('[data-score="points"]:visible'))).to_have_text(amount)


def next_group(page):
    number = page.locator(dom(".paper h2 b"))
    expected = int(number.inner_text()) + 1
    page.get_by_role("button", name="换一组", exact=True).click()
    expect(number).to_have_text(f"{expected:02d}")
    expect(page.get_by_role("dialog")).to_have_count(0)
    saved(page)


def next_group_interval(browser, url):
    context = browser.new_context(viewport={"width": 320, "height": 568}, has_touch=True)
    try:
        page = context.new_page()
        page.clock.install()
        page.goto(url, wait_until="networkidle")
        saved(page)
        button = page.get_by_role("button", name="换一组", exact=True)
        number = page.locator(dom(".paper h2 b"))
        icon = button.locator("svg")
        gray = re.compile(r"^rgb\((\d+),\s*\1,\s*\1\)$")
        expect(icon).not_to_have_css("fill", gray)
        page.clock.pause_at(page.evaluate("Date.now() / 1000 + 2"))
        button.tap(force=True)
        page.clock.run_for(100)
        expect(number).to_have_text("02")
        expect(button).to_be_enabled()
        expect(icon).not_to_have_css("fill", gray)
        button.press("Enter")
        page.clock.run_for(899)
        button.click(force=True)
        page.clock.run_for(1)
        expect(number).to_have_text("02")
        # The click at 1,000 ms must be admitted even after the click at 999 ms.
        # Hold its layout preflight to observe the actual busy state.
        area = page.locator(dom(".question-space"))
        area.evaluate("el => { el.style.display = 'none'; window.dispatchEvent(new Event('resize')); }")
        button.press("Enter")
        page.clock.run_for(1100)
        expect(number).to_have_text("02")
        expect(button).to_be_disabled()
        expect(icon).to_have_css("fill", gray)
        button.evaluate("b => b.click()")
        area.evaluate("el => { el.style.removeProperty('display'); window.dispatchEvent(new Event('resize')); }")
        page.clock.run_for(32)
        expect(number).to_have_text("03")
        expect(button).to_be_enabled()
        expect(icon).not_to_have_css("fill", gray)
        button.press("Enter")
        page.clock.resume()
        expect(number).to_have_text("04")
        saved(page)
    finally:
        context.close()


def points_and_logs(browser, url):
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    try:
        page, other = context.new_page(), context.new_page()
        page.clock.install()
        page.goto(url, wait_until="networkidle")
        settings(page)
        setting_tab(page, "日志")
        log = page.get_by_role("list", name="最近运行记录")
        for operation in ("外壳校验", "资源校验", "启动资源解压", "存储初始化", "首次出题", "首题显示"):
            expect(log.get_by_text(operation, exact=True)).to_be_visible()
        assert all(re.search(r"\d+\.\d ms", text) for text in log.get_by_role("listitem").all_text_contents())
        setting_tab(page, "批改与计分")
        page.get_by_role("textbox", name="每题加分").fill("2")
        page.get_by_role("textbox", name="每题扣分").fill("0.5")
        setting_tab(page, "显示与工具")
        page.get_by_role("spinbutton", name="总题数", exact=True).fill("4")
        page.get_by_role("switch", name="显示科学计算器").click()
        save(page, True)
        other.goto(url, wait_until="networkidle")
        cards = page.locator(dom("[data-question]"))
        for i in range(3):
            card = cards.nth(i)
            card.locator("input").fill(str(answer_of(card) + (i == 2)))
        check = page.get_by_role("button", name="检查答案")
        check.click()
        scores(page, "2/4", "2/4")
        points(page, "3"); points(other, "3")
        cards.nth(2).locator("input").fill(str(answer_of(cards.nth(2))))
        check.click()
        scores(page, "2/4", "3/4"); points(page, "3")
        page.get_by_role("button", name="科学计算器", exact=True).click()
        expect(page.frame_locator("iframe").locator("#expr")).to_be_visible()
        page.locator(dom(".calculator-modal .ant-modal-close")).click()
        settings(page)
        setting_tab(page, "日志")
        expect(log.get_by_text("打开计算器", exact=True)).to_be_visible()
        setting_tab(page, "显示与工具")
        page.get_by_role("spinbutton", name="界面字号").fill("17")
        setting_tab(page, "批改与计分")
        clear = page.get_by_role("button", name="清除积分", exact=True)
        dialog = page.get_by_role("dialog", name="清除累计积分？")
        clear.click()
        settle_dialog(dialog)
        dialog.get_by_role("button", name="取消").click()
        expect(dialog).not_to_be_visible()
        expect(page.get_by_label("累计积分余额")).to_have_text("3")
        clear.click()
        settle_dialog(dialog)
        dialog.get_by_role("button", name="确认清除").click()
        expect(page.get_by_label("累计积分余额")).to_have_text("0")
        points(other, "0")
        setting_tab(page, "显示与工具")
        expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("17")
        save(page)
        scores(page, "2/4", "3/4")
        other.get_by_role("button", name="检查答案").click()
        saved(other); points(other, "0")
        other.close()
        page.reload(wait_until="networkidle")
        points(page, "0")
        settings(page)
        setting_tab(page, "日志")
        expect(log.get_by_role("listitem").filter(has_text="清除积分")).to_contain_text("历史")
        expect(log.get_by_role("listitem").filter(has_text="练习恢复").first).to_contain_text("本次")
        page.get_by_role("button", name="取消", exact=True).click()
        for expected in ("0", "-2"):
            if expected == "-2":
                page.clock.fast_forward(1000)
            next_group(page)
            points(page, expected)
            if expected == "0":
                check.click(); saved(page); points(page, "-2")
        page.set_viewport_size({"width": 320, "height": 568})
        points(page, "-2")
        settings(page)
        setting_tab(page, "日志")
        expect(log).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    finally:
        context.close()


def log_retention(browser, url):
    context = browser.new_context()
    try:
        page = context.new_page()
        page.add_init_script("""(() => {
          const prefix='four-operations.runtime-log.v1/', now=Date.now();
          for(let i=0;i<1003;i++) {
            const id='fixture.'+i, at=now-(i===0 ? 8*86400000 : i*1000);
            localStorage.setItem(prefix+id,JSON.stringify({id,run:'fixture',at,operation:'留存测试',status:'完成',duration:1,detail:'',count:1}));
          }
          window.historyReads=0;
          const get=Storage.prototype.getItem;
          Storage.prototype.getItem=function(key){
            if(this===localStorage && key.startsWith(prefix+'fixture.')) window.historyReads++;
            return get.call(this,key);
          };
        })()""")
        page.goto(url, wait_until="networkidle")
        saved(page)
        assert page.evaluate("window.historyReads") == 1003
        page.wait_for_function("""() => {
          const p='four-operations.runtime-log.v1/';
          return Object.keys(localStorage).filter(k=>k.startsWith(p)).length===1000 &&
            !localStorage.getItem(p+'fixture.0') && !localStorage.getItem(p+'fixture.1002') && !!localStorage.getItem(p+'fixture.1');
        }""")
        settings(page); setting_tab(page, "日志")
        expect(page.get_by_role("list", name="最近运行记录").get_by_role("listitem")).to_have_count(20)
    finally:
        context.close()


def log_events_during_restore(browser, url, fail_local_write=False):
    context = browser.new_context()
    try:
        peer = context.new_page()
        peer_url = url.rstrip("/") + "/log-test-peer"
        peer.route(peer_url, lambda route: route.fulfill(content_type="text/html", body="<title>Log peer</title>"))
        peer.goto(peer_url)
        # A pending database deletion holds the app's open request until the peer releases it.
        peer.evaluate("""async () => {
          const name='four-operations.runtime-log.v1', open=indexedDB.open(name,1);
          open.onupgradeneeded=()=>open.result.createObjectStore('cache');
          const db=await new Promise(resolve=>{open.onsuccess=()=>resolve(open.result)});
          window.releaseLogDb=()=>db.close();
          const del=indexedDB.deleteDatabase(name);
          await new Promise(resolve=>{del.onblocked=resolve});
          window.peerChannel=new BroadcastChannel(name);
        }""")
        page = context.new_page()
        page.add_init_script("""(() => {
          const open=IDBFactory.prototype.open;
          window.openingLogs=new Promise(resolve=>{
            IDBFactory.prototype.open=function(name,...args){
              if(name==='four-operations.runtime-log.v1') resolve();
              return open.call(this,name,...args);
            };
          });
          const monitor=new BroadcastChannel('four-operations.runtime-log.v1');
          window.sawPeer=new Promise(resolve=>{monitor.onmessage=e=>{if(e.data.at(-1)?.id==='peer.2')resolve()}});
          const row={id:'peer.1',run:'peer',at:Date.now()-1000,operation:'自动保存',status:'完成',duration:1,detail:'',count:1};
          localStorage.setItem('four-operations.runtime-log.v1/'+row.id,JSON.stringify(row));
          if(FAIL_LOCAL){
            const put=Storage.prototype.setItem;
            Storage.prototype.setItem=function(key,value){
              if(this===localStorage && key.startsWith('four-operations.runtime-log.v1/')) throw new DOMException('full','QuotaExceededError');
              return put.call(this,key,value);
            };
          }
        })()""".replace("FAIL_LOCAL", "true" if fail_local_write else "false"))
        page.goto(url, wait_until="domcontentloaded")
        wait_signal = """name=>Promise.race([window[name],new Promise((_,fail)=>setTimeout(()=>fail(Error(name)),5000))])"""
        page.evaluate(wait_signal, "openingLogs")
        peer.evaluate("""()=>{
          const row={id:'peer.1',run:'peer',at:Date.now(),operation:'自动保存',status:'完成',duration:2,detail:'',count:2};
          peerChannel.postMessage([row,{...row,id:'peer.2',count:1}]);
        }""")
        page.evaluate(wait_signal, "sawPeer")
        peer.evaluate("releaseLogDb()")
        saved(page)
        if fail_local_write:
            settings(page)
            setting_tab(page, "日志")
            expect(page.get_by_text("日志存储", exact=True).locator("..")).to_contain_text("IndexedDB")
            rows = page.evaluate("""async ()=>{
              const open=indexedDB.open('four-operations.runtime-log.v1',1);
              const db=await new Promise(resolve=>{open.onsuccess=()=>resolve(open.result)});
              try{
                const get=db.transaction('cache').objectStore('cache').getAll();
                return await new Promise(resolve=>{get.onsuccess=()=>resolve(get.result)});
              }finally{db.close()}
            }""")
            counts = {row["id"]: row["count"] for row in rows}
            assert (counts.get("peer.1"), counts.get("peer.2")) == (2, 1)
        else:
            page.wait_for_function("""()=>{
              const prefix='four-operations.runtime-log.v1/';
              return JSON.parse(localStorage.getItem(prefix+'peer.1'))?.count===2 &&
                JSON.parse(localStorage.getItem(prefix+'peer.2'))?.count===1;
            }""")
    finally:
        context.close()


def upgrade_points(browser, previous):
    url = "http://points-upgrade.test/math.html"
    current = [previous.read_bytes()]
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    context.route("**/*", lambda route: route.fulfill(body=current[0], content_type="text/html; charset=utf-8")
                  if route.request.url == url else route.abort())
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        settings(page); setting_tab(page, "批改与计分")
        page.get_by_role("radio", name=re.compile("^实时批改")).check()
        page.get_by_role("switch", name="启用计分").click()
        save(page)
        first = page.get_by_role("article", name="第 1 题", exact=True)
        value = answer_of(first)
        first.locator("input").fill(str(value)); first.locator("input").press("Enter")
        scores(page, "1/10", "1/10")
        old = page.evaluate("k => localStorage.getItem(k)", KEY)
        current[0] = (ROOT / "index.html").read_bytes()
        page.reload(wait_until="networkidle")
        scores(page, "1/10", "1/10"); points(page, "0")
        assert page.evaluate("k => localStorage.getItem(k)", KEY) == old
        first.locator("input").fill(str(value + 1)); first.locator("input").press("Enter")
        scores(page, "1/10", "0/10"); points(page, "0")
        second = page.get_by_role("article", name="第 2 题", exact=True)
        second.locator("input").fill(str(answer_of(second))); second.locator("input").press("Enter")
        scores(page, "2/10", "1/10"); points(page, "1")
    finally:
        context.close()


def geometry(page):
    # Wait for the paper to fit its current viewport, including the keypad.
    page.wait_for_function(dom("""() => {
      const stage=document.querySelector('.question-space'), grid=document.querySelector('.question-grid');
      if (!stage || !grid || !grid.children.length) return false;
      const r=stage.getBoundingClientRect(), viewport=window.visualViewport;
      const W=viewport?.width || innerWidth, H=viewport?.height || innerHeight;
      if(document.documentElement.scrollWidth>Math.ceil(W)+2 || document.documentElement.scrollHeight>Math.ceil(H)+2) return false;
      return [...grid.querySelectorAll('[data-question],input')].every(e=>{
        const b=e.getBoundingClientRect();
        return b.left>=r.left-1 && b.right<=r.right+1 && b.top>=r.top-1 && b.bottom<=r.bottom+1;
      }) && [...document.querySelectorAll('.paper-footer,.keypad')].every(e=>e.getBoundingClientRect().bottom<=H+2);
    }"""), timeout=5000)


def check_page_packing(page, total):
    """Read real rendered rows across page turns and check that the next row could not fit."""
    counts, indices, room_for_next = [], [], None
    while True:
        geometry(page)
        ids, rows, height, gap = page.locator(dom(".question-grid")).evaluate(dom("""grid => {
          const cards = Array.from(grid.children), heights = new Map();
          for (const card of cards) {
            const r = card.getBoundingClientRect();
            heights.set(r.top, Math.max(heights.get(r.top) || 0, Math.ceil(r.height)));
          }
          return [cards.map(c => Number(c.dataset.question)), [...heights.values()],
            Math.floor(grid.parentElement.getBoundingClientRect().height), parseFloat(getComputedStyle(grid).rowGap)];
        }"""))
        if room_for_next is not None:
            assert rows[0] > room_for_next, (counts, room_for_next, rows[0])
        indices.extend(ids)
        counts.append(len(ids))
        room_for_next = height - sum(rows) - len(rows) * gap
        nxt = page.get_by_role("button", name="下一页")
        if nxt.is_disabled():
            break
        nxt.click()
    assert indices == list(range(total)), indices
    return counts


def sheet_expressions(page):
    expressions = []
    while True:
        geometry(page)
        expressions.extend(page.locator(dom(".question-grid .expression")).evaluate_all(
            "nodes => nodes.map(node => node.getAttribute('aria-label'))"))
        nxt = page.get_by_role("button", name="下一页")
        if nxt.is_disabled():
            return expressions
        nxt.click()


def choose_difficulty(page, name):
    page.get_by_role("combobox", name="难度模式").click()
    page.get_by_role("option", name=re.compile("^" + re.escape(name) + " · ")).click()


def name_preset(page, name):
    page.get_by_role("button", name="另存为自定义", exact=True).click()
    dialog = page.get_by_role("dialog", name="另存为自定义", exact=True)
    settle_dialog(dialog)
    dialog.get_by_role("textbox", name="方案名称").fill(name)
    return dialog


def difficulty_flow(browser, url):
    context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True)
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        label = page.get_by_label("本组难度")
        expect(label).to_have_text("标准")
        field = page.get_by_role("article", name="第 1 题", exact=True).locator("input").first
        field.fill("17")
        page.get_by_role("button", name="检查答案").click()

        def record():
            saved(page)
            return page.evaluate("""key => {const {integrity, customPresets, ...sheet} =
              JSON.parse(localStorage.getItem(key)); return sheet}""", KEY)

        original = record()
        settings(page)
        pin = "难度7"
        set_first_password(page, pin)
        choose_difficulty(page, "入门")
        steps = page.get_by_role("spinbutton", name="总运算最多次数")
        expect(steps).to_have_value("1")
        brackets = page.get_by_role("switch", name="允许括号")
        brackets.click()
        expect(page.get_by_text("自定义", exact=True)).to_be_visible()
        brackets.click()
        expect(page.get_by_role("tabpanel", name="出题规则").get_by_text("入门 · 10 题 · 每题 1 次", exact=True)).to_be_visible()
        setting_tab(page, "显示与工具")
        count = page.get_by_role("spinbutton", name="总题数", exact=True)
        expect(count).to_have_value("10")
        count.fill("12")
        setting_tab(page, "出题规则")
        expect(page.get_by_text("自定义", exact=True)).to_be_visible()
        alias = "周末四则运算口算练习" * 3
        for name in ("口算热身", alias):
            dialog = name_preset(page, name)
            dialog.get_by_role("button", name="保存方案").click()
            expect(dialog).not_to_be_visible()
        page.get_by_role("button", name="取消", exact=True).click()
        page.get_by_role("button", name="放弃更改").click()
        assert record() == original
        page.reload(wait_until="networkidle")
        expect(label).to_have_text("标准")
        expect(field).to_have_value("17")

        settings(page, pin, rejected="错误")
        choose_difficulty(page, "口算热身")
        save(page, fresh=True)
        expect(label).to_have_text("口算热身")
        expect(field).to_have_value("")
        field.fill("8")
        applied = record()
        assert applied["config"]["count"] == 12 and applied["points"] == original["points"]
        assert applied["group"] == original["group"] + 1 and applied["seed"] != original["seed"]
        settings(page, pin)
        choose_difficulty(page, alias)
        save(page)
        page.reload(wait_until="networkidle")
        expect(label).to_have_text(alias)
        page.set_viewport_size({"width": 568, "height": 320})
        geometry(page)
        assert label.evaluate("e => e.clientWidth > 0 && e.scrollWidth > e.clientWidth")
        page.set_viewport_size({"width": 390, "height": 844})
        renamed = record()
        assert all(renamed[key] == applied[key] for key in ("group", "seed", "entries", "points"))

        settings(page, pin)
        choose_difficulty(page, "困难")
        expect(page.get_by_role("spinbutton", name="加减合计最少次数")).to_have_value("2")
        dialog = name_preset(page, "口算热身")
        dialog.get_by_role("button", name="保存方案").click()
        expect(dialog.get_by_role("alert")).to_contain_text("已有同名方案")
        dialog.get_by_role("button", name="确认更新").click()
        expect(dialog).not_to_be_visible()
        choose_difficulty(page, "挑战")
        expect(page.get_by_role("switch", name="允许负数")).to_be_checked()
        save(page, fresh=True)
        expect(label).to_have_text("挑战")
        page.get_by_role("button", name="数字键盘").click()
        assert len(check_page_packing(page, 30)) > 1
        settings(page, pin)
        choose_difficulty(page, "口算热身")
        setting_tab(page, "显示与工具")
        expect(count).to_have_value("25")
    finally:
        context.close()


def operation_count_flow(browser, url):
    context = browser.new_context(viewport={"width": 320, "height": 568})
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        toggle = page.get_by_role("switch", name="合并设置加减、乘除次数")

        def field(name):
            return page.get_by_role("spinbutton", name=name, exact=True)

        def check_sheet(add_range, mul_range, total_range):
            sheet = sheet_expressions(page)
            assert len(sheet) == STANDARD_COUNT
            for expression in sheet:
                tokens = expression.split()
                add = tokens.count("+") + tokens.count("−")
                mul = tokens.count("×") + tokens.count("÷")
                assert add in add_range and mul in mul_range and add + mul in total_range, expression
            return sheet

        settings(page)
        field("加法最多次数").fill("4")
        toggle.click()
        expect(field("加法最多次数")).to_have_count(0)
        for family in ("加减合计", "乘除合计"):
            expect(field(family + "最少次数")).to_have_value("1")
            expect(field(family + "最多次数")).to_have_value("3")
        save(page, True)
        check_sheet(range(1, 4), range(1, 4), range(3, 6))

        settings(page)
        field("加减合计最少次数").fill("2")
        field("加减合计最多次数").fill("2")
        field("乘除合计最多次数").fill("1")
        field("总运算最少次数").fill("5")
        page.get_by_role("button", name="保存并换一组", exact=True).click()
        expect(page.get_by_role("alert").filter(has_text="没有交集")).to_be_visible()
        expect(page.locator(dom(".paper h2 b"))).to_have_text("02")
        field("总运算最少次数").fill("3")
        field("总运算最多次数").fill("3")
        save(page, True)
        sheet = check_sheet([2], [1], [3])
        page.reload(wait_until="networkidle")
        assert check_sheet([2], [1], [3]) == sheet

        settings(page)
        expect(toggle).to_be_checked()
        toggle.click()
        expect(field("加法最多次数")).to_have_value("4")
        for op in ("减法", "乘法", "除法"):
            field(op + "最多次数").fill("0")
        save(page, True)
        assert all(tokens.split().count("+") == 3 for tokens in check_sheet([3], [0], [3]))
        settings(page)
        toggle.click()
        expect(field("加减合计最少次数")).to_have_value("2")
        expect(field("加减合计最多次数")).to_have_value("2")
        expect(field("乘除合计最多次数")).to_have_value("1")
    finally:
        context.close()


def consecutive_groups(browser, url, width, height, mixed):
    context = browser.new_context(viewport={"width": width, "height": height})
    try:
        page = context.new_page()
        page.clock.install()
        page.goto(url, wait_until="networkidle")
        install_practice_fixture(page, """([key, mixed]) => {
          const s = JSON.parse(localStorage.getItem(key));
          if (mixed) {
            s.config.forms = ['integer','fraction','decimal'];
            s.config.answers = ['integer','fraction','decimal','remainder'];
            s.config.count = 16;
          } else {
            s.config.ranges = {'+':[1,1],'-':[0,0],'*':[0,0],'/':[0,0]};
            s.config.totalRange = [1,1];
          }
          s.seed = 'group-pagination'; s.group = 1; s.entries = [];
          return s;
        }""", [KEY, mixed])
        page.reload(wait_until="networkidle")
        first = check_page_packing(page, 16 if mixed else STANDARD_COUNT)
        for group in range(2, 8):
            if group > 2:
                page.clock.fast_forward(1000)
            if group == 4:
                page.get_by_role("button", name="数字键盘", exact=True).click()
                expect(page.locator(dom(".keypad"))).to_be_visible()
            if group == 6:
                page.locator(dom("[data-answer]")).first.fill("1")
            next_group(page)
            if group == 6:
                expect(page.locator(dom("[data-answer]")).first).to_have_value("")
            expect(page.locator(dom(".keypad"))).to_have_count(0)
            counts = check_page_packing(page, 16 if mixed else STANDARD_COUNT)
            if not mixed:
                assert counts == first, (width, height, first, counts)
    finally:
        context.close()


def standard_flow(page, pin):
    assert page.title() == "四则运算"
    expect(page.get_by_role("button", name="科学计算器")).to_have_count(0)
    expect(page.locator("iframe")).to_have_count(0)
    settings(page, pin, rejected="00000000")
    expect(page.get_by_role("spinbutton", name="总运算最少次数")).to_have_value("3")
    expect(page.get_by_role("spinbutton", name="总运算最多次数")).to_have_value("5")
    expect(page.get_by_role("switch", name="合并设置加减、乘除次数")).not_to_be_checked()
    for label in ("加减数量级", "乘除数量级"):
        row = page.locator(dom(".range-row")).filter(has=page.get_by_role("combobox", name=label))
        expect(row.get_by_text("100", exact=True)).to_be_visible()
    setting_tab(page, "显示与工具")
    total = page.get_by_role("spinbutton", name="总题数", exact=True)
    expect(total).to_have_value(str(STANDARD_COUNT))
    total.fill("5")
    page.get_by_role("switch", name="显示科学计算器").click()
    save(page, True)
    cards = page.locator(dom("[data-question]"))
    expect(cards).to_have_count(5)
    for i in (0, 1):
        cards.nth(i).locator("input").fill(str(answer_of(cards.nth(i))))
    cards.nth(2).locator("input").fill("-99999")
    page.get_by_role("button", name="检查答案").click()
    scores(page, "2/5", "2/5")
    expect(page.locator(dom(".feedback")).filter(has_text="漏答")).to_have_count(2)
    change_scheme(page, pin, "100 分制")
    scores(page, "40/100", "40/100")
    change_scheme(page, pin, "对题加分、错题减分")
    scores(page, "-1/5", "-1/5")
    change_scheme(page, pin, "对题加分、错题减分", "2", "0.5")
    scores(page, "2.5/10", "2.5/10")
    change_scheme(page, pin, "每题 1 分制")
    cards.nth(3).locator("input").fill(str(answer_of(cards.nth(3))))
    page.get_by_role("button", name="检查答案").click()
    scores(page, "2/5", "3/5")
    page.reload(wait_until="networkidle")
    scores(page, "2/5", "3/5")
    page.get_by_role("button", name="科学计算器").click()
    frame = page.frame_locator('iframe[title="离线科学计算器 Calc"]')
    frame.locator('[data-angle="deg"]').click()
    frame.locator("#expr").fill("sin(30)")
    frame.locator("#expr").press("Enter")
    expect(frame.locator("#result")).to_have_text("0.5")
    expect(frame.locator("#history li")).to_have_count(1)
    frame.locator('[data-angle="rad"]').click()
    frame.locator("#expr").fill("cos(pi)")
    frame.locator("#expr").press("Enter")
    expect(frame.locator("#result")).to_have_text(re.compile(r"^[−-]1$"))
    frame.get_by_role("tab", name="矩阵").click()
    frame.get_by_role("button", name="det A", exact=True).click()
    expect(frame.locator("#m-out")).to_have_text(re.compile(r"^[−-]2$"))
    page.locator(dom(".calculator-modal .ant-modal-close")).click()
    scores(page, "2/5", "3/5")

    settings(page, pin)
    setting_tab(page, "批改与计分")
    page.get_by_role("radio", name=re.compile("^实时批改")).check()
    expect(page.get_by_role("switch", name="启用计分")).not_to_be_checked()
    page.get_by_role("switch", name="启用计分").click()
    setting_tab(page, "出题规则")
    group = page.locator(".ant-form-item").filter(has=page.get_by_text("答案形式", exact=True))
    group.get_by_role("checkbox", name="分数", exact=True).check()
    group.get_by_role("checkbox", name="整数", exact=True).uncheck()
    save(page, True)
    card = cards.first
    fields = card.locator("input")
    result = answer_of(card)
    scores(page, "—/5", "—/5")
    fields.nth(0).fill(str(result.numerator))
    fields.nth(1).focus()
    scores(page, "—/5", "—/5")
    fields.nth(1).fill("0")
    fields.nth(1).press("Enter")
    scores(page, "0/5", "0/5")
    fields.nth(1).fill(str(result.denominator))
    cards.nth(1).locator("input").first.focus()
    scores(page, "0/5", "1/5")
    fields.nth(1).press("Enter")
    scores(page, "0/5", "1/5")
    geometry(page)


def responsive(browser, url, descriptor, width, height):
    context = browser.new_context(**{**descriptor, "viewport": {"width": width, "height": height}, "device_scale_factor": 1})
    page = context.new_page()
    page.goto(url, wait_until="networkidle")
    install_practice_fixture(page, """([{key,w}])=>{ const s=JSON.parse(localStorage.getItem(key));
      Object.assign(s.config,{count:12,mathSize:32,forms:['fraction'],answers:['fraction'],brackets:true,
        magnitude:{add:10000,mul:100},ranges:{'+':[1,1],'-':[1,1],'*':[1,1],'/':[0,1]}});
      s.seed='responsive-'+w; s.entries=[]; return s; }""", [{"key": KEY, "w": width}])
    page.reload(wait_until="networkidle")
    geometry(page)
    page.get_by_role("button", name="数字键盘", exact=True).click()
    geometry(page)
    page.get_by_role("button", name="键盘3", exact=True).click()
    page.get_by_role("button", name="键盘切栏", exact=True).click()
    page.get_by_role("button", name="键盘4", exact=True).click()
    expect(page.locator(dom('[data-answer="0-0"]'))).to_have_value("3")
    expect(page.locator(dom('[data-answer="0-1"]'))).to_have_value("4")
    seen = set()
    while True:
        geometry(page)
        seen.update(page.locator(dom("[data-question]")).evaluate_all(dom("xs=>xs.map(x=>Number(x.dataset.question))")))
        nxt = page.get_by_role("button", name="下一页")
        if nxt.is_disabled():
            break
        nxt.click()
    assert seen == set(range(12)), seen
    while page.get_by_role("button", name="上一页").is_enabled():
        page.get_by_role("button", name="上一页").click()
    page.locator(dom('[data-answer="0-1"]')).focus()
    page.set_viewport_size({"width": height, "height": width})
    geometry(page)
    expect(page.locator(dom('[data-answer="0-1"]'))).to_have_value("4")
    page.get_by_role("button", name="收起键盘", exact=True).click()
    geometry(page)
    context.close()


def constrained_settings(browser, url, pin):
    context = browser.new_context(viewport={"width": 320, "height": 568})
    page = context.new_page()
    page.goto(url, wait_until="networkidle")
    install_practice_fixture(page, """key=>{const s=JSON.parse(localStorage[key]);
      Object.assign(s.config,{count:1,totalRange:[12,12],mathSize:16,forms:['fraction'],answers:['fraction'],
        magnitude:{add:10000,mul:10000},ranges:{'+':[6,6],'-':[0,0],'*':[6,6],'/':[0,0]}});
      s.seed='single-card-fit';s.entries=[];return s}""", KEY)
    page.reload(wait_until="networkidle")
    geometry(page)
    page.locator(dom('[data-answer="0-0"]')).fill("7")
    settings(page)
    setting_tab(page, "显示与工具")
    page.get_by_role("spinbutton", name="题目字号").fill("40")
    page.get_by_role("button", name="保存设置", exact=True).click()
    expect(page.get_by_text(re.compile("当前屏幕放不下完整单题"))).to_be_visible()
    page.get_by_role("button", name="取消", exact=True).click()
    page.get_by_role("button", name="放弃更改").click()
    expect(page.locator(dom('[data-answer="0-0"]'))).to_have_value("7")
    assert page.evaluate("k=>JSON.parse(localStorage[k]).config.mathSize", KEY) == 16
    # Restore a large-screen layout on a phone so the secondary settings entry is displayed.
    page.set_viewport_size({"width": 320, "height": 480})
    install_practice_fixture(page, """key=>{const s=JSON.parse(localStorage[key]); s.config.mathSize=40;
      return s}""", KEY)
    page.reload(wait_until="networkidle")
    settings(page, action="调整字号")
    set_first_password(page, pin)
    page.get_by_role("button", name="取消", exact=True).click()
    settings(page, pin, rejected="00000000", action="调整字号")
    page.get_by_role("button", name="取消", exact=True).click()
    install_practice_fixture(page, """key=>{const s=JSON.parse(localStorage[key]);
      Object.assign(s.config,{count:8,totalRange:[1,4],mathSize:40,uiSize:22,calculator:true,forms:['integer','fraction'],
        answers:['fraction','remainder'],ranges:{'+':[0,1],'-':[0,1],'*':[0,1],'/':[0,1]}});
      s.generatorVersion=2;s.seed='resize-maximum-font';s.entries=[];return s}""", KEY)
    page.reload(wait_until="networkidle")
    for w, h in [(390, 844), (320, 480), (568, 320), (1024, 600), (1200, 680), (1440, 900)]:
        page.set_viewport_size({"width": w, "height": h})
        geometry(page)
    # This text seed selects a taller first expression under v3. Verify the measured fallback and recovery.
    page.set_viewport_size({"width": 320, "height": 480})
    install_practice_fixture(page, """k => { const s = JSON.parse(localStorage[k]); s.generatorVersion = 3;
      return s; }""", KEY)
    page.reload(wait_until="networkidle")
    expect(page.locator(dom(".fit-message"))).to_be_visible()
    assert page.evaluate(dom("""() => document.querySelector('.sizer article').getBoundingClientRect().height >
      document.querySelector('.question-space').getBoundingClientRect().height"""))
    page.set_viewport_size({"width": 390, "height": 844})
    geometry(page)
    context.close()


def password_flow(page, pin):
    settings(page, pin)
    before = page.evaluate("k=>localStorage.getItem(k)", KEY)
    changed = "题🌙A!" + secrets.token_hex(3)
    assert len(changed) == 10
    dialog = open_password_editor(page)
    password = dialog.get_by_label("新密码", exact=True)
    confirm = dialog.get_by_label("确认新密码", exact=True)
    submit = dialog.get_by_role("button", name="保存新密码")
    submit.click()
    expect(dialog.get_by_text("密码长度须为 1～10 个字符。")).to_be_visible()
    password.fill(changed + "1")
    confirm.fill(changed + "1")
    submit.click()
    expect(dialog.get_by_text("密码长度须为 1～10 个字符。")).to_be_visible()
    password.fill("old-draft")
    confirm.fill("old-draft")
    native_fill(password, changed)
    submit.click()
    expect(dialog.get_by_text("两次输入的密码不一致。")).to_be_visible()
    dialog.get_by_role("button", name="取消", exact=True).click()
    expect(dialog).not_to_be_visible()
    page.locator(dom(".settings-drawer")).get_by_role("button", name="取消", exact=True).click()
    settings(page, pin)
    open_password_editor(page)
    password.fill("old-draft")
    confirm.fill("old-draft")
    native_fill(password, changed)
    native_fill(confirm, changed)
    submit.click()
    expect(page.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible(timeout=15000)
    page.reload(wait_until="networkidle")
    settings(page, changed, rejected=pin)
    assert page.evaluate("k=>localStorage.getItem(k)", KEY) == before
    page.get_by_role("button", name="取消", exact=True).click()


def fraction_keypad_flow(browser, url, descriptor):
    context = browser.new_context(**{**descriptor, "viewport": {"width": 320, "height": 568}, "device_scale_factor": 1})
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        install_practice_fixture(page, """key => {
          const s=JSON.parse(localStorage[key]);
          Object.assign(s.config,{count:3,totalRange:[1,1],answers:['fraction'],magnitude:{add:10,mul:10},lower:{add:true,mul:true},
            ranges:{'+':[0,0],'-':[0,0],'*':[0,0],'/':[1,1]}});
          s.generatorVersion=2;s.seed='keypad-fractions-1212';s.entries=[];return s;
        }""", KEY)
        page.reload(wait_until="networkidle")
        cards = page.locator(dom('[data-question]'))
        assert answer_of(cards.first) == Fraction(7, 3)
        page.get_by_role("button", name="数字键盘", exact=True).click()
        key = lambda s: page.get_by_role("button", name="键盘" + s, exact=True).click()
        ordinary = page.get_by_role("button", name="普通分数", exact=True)
        mixed = page.get_by_role("button", name="带分数", exact=True)
        expect(ordinary).to_have_attribute("aria-pressed", "true")
        key("7"); key("切栏"); key("3")
        page.get_by_role("button", name="检查答案").click()
        scores(page, "1/3", "1/3")
        mixed.click()
        geometry(page)
        for label, value in [("整数部分", "2"), ("分子", "1"), ("分母", "3")]:
            expect(page.get_by_label("第 1 题" + label, exact=True)).to_have_value(value)
        expect(cards.first.locator(dom(".feedback"))).to_contain_text("正确")
        key("退格"); key("2"); key("切栏"); key("退格"); key("2"); key("切栏"); key("退格"); key("6")
        page.get_by_role("button", name="检查答案").click()
        scores(page, "1/3", "1/3")
        page.reload(wait_until="networkidle")
        expect(page.get_by_label("第 1 题整数部分", exact=True)).to_have_value("2")
        expect(page.get_by_label("第 1 题分母", exact=True)).to_have_value("6")
        page.get_by_role("button", name="数字键盘", exact=True).click()
        ordinary.click()
        expect(page.get_by_label("第 1 题分子", exact=True)).to_have_value("14")
        expect(page.get_by_label("第 1 题分母", exact=True)).to_have_value("6")
        key("确认")
        expect(page.get_by_label("第 2 题分子", exact=True)).to_be_focused()
        assert answer_of(page.locator(dom('[data-question="1"]'))) == Fraction(2, 3)
        key("2"); key("切栏"); key("3")
        page.get_by_role("button", name="检查答案").click()
        scores(page, "1/3", "2/3")
        page.set_viewport_size({"width": 568, "height": 320})
        geometry(page)
        page.set_viewport_size({"width": 320, "height": 568})
        install_practice_fixture(page, """key=>{const s=JSON.parse(localStorage[key]);s.config.mode='live';
          s.config.scoring.live=true;s.entries=[];return s;}""", KEY)
        page.reload(wait_until="networkidle")
        page.get_by_role("button", name="数字键盘", exact=True).click()
        mixed.click()
        key("2"); key("确认")
        expect(page.get_by_label("第 1 题分子", exact=True)).to_be_focused()
        key("1"); key("切栏"); key("3")
        scores(page, "—/3", "—/3")
        key("确认")
        scores(page, "1/3", "1/3")
        expect(page.get_by_label("第 2 题分子", exact=True)).to_be_focused()
    finally:
        context.close()


def cross_tab_password_flow(browser, url, pin):
    context = browser.new_context()
    try:
        reader, writer = context.new_page(), context.new_page()
        reader.goto(url, wait_until="networkidle")
        settings(reader)
        reader.get_by_role("button", name="取消", exact=True).click()
        reader.evaluate("""key => {
          window.passwordChangeReceived = false;
          window.addEventListener('storage', e => {
            if (e.key === key) window.passwordChangeReceived = true;
          });
        }""", PASSWORD_KEY)
        writer.goto(url, wait_until="networkidle")
        settings(writer)
        set_first_password(writer, pin)
        reader.bring_to_front()
        reader.wait_for_function("window.passwordChangeReceived")
        settings(reader, pin, rejected="wrong")
    finally:
        context.close()


def seed_flow(browser, url):
    # The second context restores the same record with a stalled hint API, a denied GPU, and no WebGL.
    probes = """(() => {
      const limited = location.search.includes('limited-hardware');
      const calls = window.seedProbes = {hints: 0, gpu: 0, webgl: 0};
      Object.defineProperty(navigator, 'userAgentData', {configurable: true, value: {
        platform: 'TestOS', getHighEntropyValues: () => {
          calls.hints++;
          return limited ? new Promise(() => {}) : Promise.resolve({platform: 'TestOS', platformVersion: '12.3',
            architecture: 'arm', bitness: '64'});
        }
      }});
      Object.defineProperty(navigator, 'gpu', {configurable: true, value: {requestAdapter: async () => {
        calls.gpu++;
        if (limited) throw new Error('unavailable');
        return {info: {description: 'Test GPU 9000'}};
      }}});
      const context = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        if (type === 'webgl' || type === 'webgl2') { calls.webgl++; return null; }
        return context.call(this, type, ...args);
      };
    })();"""
    def expressions(page):
        result = sheet_expressions(page)
        assert len(result) == STANDARD_COUNT
        return result

    viewport = {"width": 1600, "height": 1400}
    source = browser.new_context(viewport=viewport)
    try:
        source.add_init_script(probes)
        page = source.new_page()
        page.goto(url, wait_until="networkidle")
        saved(page)
        initial = page.evaluate("k => JSON.parse(localStorage[k])", KEY)
        assert initial["generatorVersion"] == 3 and re.fullmatch("[0-9a-f]{32}", initial["seed"])
        page.get_by_role("button", name="换一组", exact=True).dblclick()
        expect(page.locator(dom(".paper h2 b"))).to_have_text("02")
        correct = str(answer_of(page.locator(dom('[data-question="0"]'))))
        page.locator(dom('[data-answer="0-0"]')).fill(str(int(correct) + 1))
        page.get_by_role("button", name="检查答案").click()
        page.locator(dom('[data-answer="0-0"]')).fill(correct)
        page.get_by_role("button", name="检查答案").click()
        scores(page, f"0/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
        printed = expressions(page)
        record = page.evaluate("k => JSON.parse(localStorage[k])", KEY)
        assert record["group"] == 2 and record["seed"] != initial["seed"]
        assert set(record) == {"seed", "group", "generatorVersion", "config", "entries", "points", "integrity"}
        assert record["points"] == str(-STANDARD_COUNT)
        assert page.evaluate("window.seedProbes") == {"hints": 1, "gpu": 1, "webgl": 0}
        storage = source.storage_state()
    finally:
        source.close()

    target = browser.new_context(viewport=viewport, storage_state=storage)
    try:
        target.add_init_script(probes)
        page = target.new_page()
        page.goto(url + "?limited-hardware", wait_until="networkidle")
        assert expressions(page) == printed
        assert page.evaluate("k => JSON.parse(localStorage[k])", KEY) == record
        scores(page, f"0/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
        assert page.evaluate("window.seedProbes") == {"hints": 0, "gpu": 0, "webgl": 0}
        page.get_by_role("button", name="换一组", exact=True).evaluate("button => { button.click(); button.click(); }")
        expect(page.locator(dom(".paper h2 b"))).to_have_text("03", timeout=3000)
        assert page.evaluate("window.seedProbes") == {"hints": 1, "gpu": 1, "webgl": 2}
        saved(page)
        assert page.evaluate("k => JSON.parse(localStorage[k]).seed", KEY) != record["seed"]
    finally:
        target.close()


def verify_entry(browser, url, pin):
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    errors, unexpected = [], []

    def guard(route):
        target = urlsplit(route.request.url)
        if target.scheme in ("file", "http", "https") and target != urlsplit(url):
            unexpected.append(route.request.url)
            return route.abort()
        return route.continue_()

    context.route("**/*", guard)
    if url.startswith("file:"):
        context.set_offline(True)
    try:
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url, wait_until="networkidle")
        first_use_password_flow(page, pin)
        page.get_by_role("navigation", name="练习工具").get_by_role("button", name="帮助").click()
        manual = page.get_by_role("dialog", name="使用帮助", exact=True)
        manual.get_by_role("searchbox", name="搜索帮助").fill("带分数")
        expect(manual.get_by_role("region", name="帮助正文").get_by_role("button").first).to_be_visible()
        expect(page.locator("iframe")).to_have_count(0)
        manual.get_by_role("button", name="关闭").click()
        expect(manual).not_to_be_visible()
        standard_flow(page, pin)
        password_flow(page, pin)
        next_group(page)
        scores(page, "—/5", "—/5")
        assert not unexpected and not errors, (unexpected, errors)
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", choices=["chromium", "webkit"], required=True)
    parser.add_argument("--executable")
    parser.add_argument("--base", default="http://127.0.0.1:8766/")
    parser.add_argument("--previous", type=Path, help="authenticated release before cumulative points")
    args = parser.parse_args()
    pin = secrets.token_hex(5)
    with sync_playwright() as p:
        browser = getattr(p, args.browser).launch(headless=True, executable_path=args.executable)
        if args.previous:
            upgrade_points(browser, args.previous)
            print(args.browser, "same-address upgrade preserves the authenticated record and starts points at zero: OK", flush=True)
        seed_flow(browser, args.base)
        print(args.browser, "v3 seed, double click, device changes, unavailable hardware and replay: OK", flush=True)
        next_group_interval(browser, args.base)
        print(args.browser, "manual requests spaced by 1 s, ignored clicks keep the deadline, gray only while preparing: OK", flush=True)
        points_and_logs(browser, args.base)
        log_retention(browser, args.base)
        log_events_during_restore(browser, args.base)
        log_events_during_restore(browser, args.base, fail_local_write=True)
        print(args.browser, "first-grade points, cross-tab reset, settings draft, timings and bounded log history: OK", flush=True)
        product, dist, named = [ROOT / name for name in ("index.html", "dist/index.html", "dist/math_arithmetic.html")]
        assert product.read_bytes() == dist.read_bytes() == named.read_bytes()
        with tempfile.TemporaryDirectory(prefix="math-standalone-") as tmp:
            isolated = Path(tmp) / "offline.html"
            shutil.copyfile(named, isolated)
            for label, url in [
                ("root", product.as_uri()), ("dist", dist.as_uri()), ("project-named copy", named.as_uri()),
                ("isolated renamed copy", isolated.as_uri()), ("LAN", args.base),
            ]:
                verify_entry(browser, url, pin)
                print(args.browser, label, "grading, password, calculator, no secondary files: OK", flush=True)
        for name, w, h in [("iPhone 13", 320, 568), ("Pixel 5", 393, 830), ("iPad (gen 7)", 768, 1024)]:
            responsive(browser, args.base, p.devices[name], w, h)
            print(args.browser, name, "portrait, landscape, keypad and all questions: OK", flush=True)
        operation_count_flow(browser, args.base)
        print(args.browser, "total and merged counts, conflicting ranges, switching and reload: OK", flush=True)
        difficulty_flow(browser, args.base)
        print(args.browser, "difficulty, independent named presets, same-rule aliases and mobile challenge pagination: OK", flush=True)
        constrained_settings(browser, args.base, pin)
        print(args.browser, "font limits, rejected oversized question and retained answers: OK", flush=True)
        cross_tab_password_flow(browser, args.base, pin)
        print(args.browser, "passwordless entry, restored exercise and cross-tab password change: OK", flush=True)
        fraction_keypad_flow(browser, args.base, p.devices["iPhone 13"])
        print(args.browser, "7/3, mixed 2 and 2/6, proper 2/3, restored inputs and scores: OK", flush=True)
        for url, width, height, mixed in [(product.as_uri(), 1366, 768, False),
                                          (dist.as_uri(), 320, 568, False), (args.base, 390, 844, True)]:
            consecutive_groups(browser, url, width, height, mixed)
        print(args.browser, "consecutive groups: stable equal-height sheets, full actual rows, ordered coverage: OK", flush=True)
        browser.close()


if __name__ == "__main__":
    main()
