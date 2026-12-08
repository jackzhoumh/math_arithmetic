"""Exercise unavailable storage on an isolated origin/profile using actual browser storage engines."""
from release_helpers import dom, saved
import argparse
import secrets
import tempfile
from urllib.parse import urlencode
from playwright.sync_api import expect, sync_playwright
from browser import STANDARD_COUNT, answer_of, choose_difficulty, name_preset, open_password_editor, points, save, scores, set_first_password, setting_tab, settings


FAULTS = """(() => {
  window.cacheFault = new URL(location.href).searchParams.get('fault') || 'healthy';
  const bad = () => { throw new DOMException('Storage unavailable in test', 'SecurityError'); };
  const local = window.localStorage, tab = window.sessionStorage, db = window.indexedDB;
  const noLocal = () => ['db','tab','memory'].includes(window.cacheFault);
  const noDB = () => ['tab','memory','quotaNoDB','localOnly'].includes(window.cacheFault);
  Object.defineProperty(window,'localStorage',{get:()=> noLocal() ? bad() : local});
  Object.defineProperty(window,'sessionStorage',{get:()=>window.cacheFault==='memory' ? bad() : tab});
  Object.defineProperty(window,'indexedDB',{get:()=>noDB() ? bad() : db});
  for (const method of ['getItem','setItem','removeItem']) {
    const original = Storage.prototype[method];
    Storage.prototype[method] = function(key, ...args) {
      if ((this===local && noLocal()) || (this===tab && window.cacheFault==='memory')) bad();
      if (this===local && method==='setItem' && (['quota','quotaNoDB'].includes(window.cacheFault) ||
          window.cacheFault==='actualWrite' && key==='four-operations.practice.v1'))
        throw new DOMException('Full in test','QuotaExceededError');
      return original.call(this,key,...args);
    };
  }
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function(...args) {
    if (noDB() && (this.name.startsWith('four-operations.backup') || this.name.startsWith('four-operations.runtime-log'))) bad();
    return transaction.apply(this,args);
  };
})();"""

MODES = {"db": "IndexedDB", "tab": "标签页缓存", "memory": "页面内存", "quota": "IndexedDB"}


def warning(page, fault, dialog=dom(".settings-drawer")):
    notice = page.locator(dialog + dom(" .storage-warning"))
    if fault == "healthy":
        expect(notice).to_have_count(0)
    else:
        expect(notice).to_be_visible()
        expect(notice).to_contain_text(MODES[fault])


def adjust(page, size):
    setting_tab(page, "显示与工具")
    page.get_by_role("spinbutton", name="界面字号").fill(str(size))
    save(page)


def answer_one(page):
    first = page.locator(dom('[data-question="0"]'))
    value = str(answer_of(first))
    first.locator("input").fill(value)
    page.get_by_role("button", name="检查答案").click()
    scores(page, f"1/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
    return value


def temporary_modes(browser, base):
    for fault in ("tab", "memory"):
        ctx = browser.new_context()
        ctx.add_init_script(FAULTS)
        try:
            page = ctx.new_page()
            url = base + "?" + urlencode({"fault": fault})
            page.goto(url, wait_until="networkidle")
            settings(page); warning(page, fault); adjust(page, 18)
            value = answer_one(page)
            pin = secrets.token_hex(4)
            settings(page); set_first_password(page, pin)
            page.get_by_role("button", name="取消", exact=True).click()
            settings(page, pin, rejected="wrong")
            setting_tab(page, "显示与工具")
            expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("18")
            page.reload(wait_until="networkidle")
            if fault == "tab":
                expect(page.locator(dom('[data-answer="0-0"]'))).to_have_value(value)
                scores(page, f"1/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
                points(page, str(2 - STANDARD_COUNT))
                settings(page, pin, rejected="wrong")
            else:
                expect(page.locator(dom('[data-answer="0-0"]'))).to_have_value("")
                points(page, "0")
                settings(page)
            warning(page, fault)
            setting_tab(page, "日志")
            expect(page.get_by_text("日志存储", exact=True).locator("..")).to_contain_text(MODES[fault])
            graded = page.get_by_role("list", name="最近运行记录").get_by_role("listitem").filter(has_text="统一批改")
            if fault == "tab":
                expect(graded).to_contain_text("历史")
            else:
                expect(graded).to_have_count(0)
            setting_tab(page, "显示与工具")
            expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("18" if fault == "tab" else "16")
            page.close()
            fresh = ctx.new_page()
            fresh.goto(url, wait_until="networkidle")
            settings(fresh); warning(fresh, fault)
            setting_tab(fresh, "显示与工具")
            expect(fresh.get_by_role("spinbutton", name="界面字号")).to_have_value("16")
        finally:
            ctx.close()


def runtime_failure(browser, base):
    ctx = browser.new_context()
    ctx.add_init_script(FAULTS)
    try:
        page = ctx.new_page()
        page.goto(base + "?fault=healthy", wait_until="networkidle")
        settings(page); warning(page, "healthy")
        pin = secrets.token_hex(4)
        set_first_password(page, pin)
        page.get_by_role("button", name="取消", exact=True).click()
        settings(page, pin)
        page.evaluate("window.cacheFault='actualWrite'")
        adjust(page, 18)
        page.get_by_role("button", name="设置", exact=True).click()
        modal = page.get_by_role("dialog", name="解锁设置", exact=False)
        expect(modal.locator(dom(".storage-warning"))).to_contain_text("IndexedDB")
        modal.get_by_label("设置密码", exact=True).fill(pin)
        modal.get_by_role("button", name="进入设置").click()
        warning(page, "db"); setting_tab(page, "显示与工具")
        expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("18")
        page.get_by_role("button", name="取消", exact=True).click()
        # The database, previously usable, now also rejects transactions.
        page.evaluate("""() => { window.cacheFault='quotaNoDB';
          window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})); }""")
        settings(page, pin, rejected="wrong"); warning(page, "tab")
        setting_tab(page, "显示与工具")
        expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("18")
        page.get_by_role("button", name="取消", exact=True).click()
        page.evaluate("window.cacheFault='memory'")
        settings(page, pin, rejected="wrong"); warning(page, "memory")
        setting_tab(page, "显示与工具")
        expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("18")
    finally:
        ctx.close()


def persistent_database(browser_type, base, executable):
    pin, updated = secrets.token_hex(4), secrets.token_hex(4)
    with tempfile.TemporaryDirectory(prefix="four-operations-cache-profile-") as profile:
        for step, fault in enumerate(("healthy", "quota", "db", "healthy", "healthy")):
            ctx = browser_type.launch_persistent_context(profile, headless=True, executable_path=executable,
                                                         viewport={"width": 1280, "height": 850})
            ctx.add_init_script(FAULTS)
            try:
                page = ctx.new_page()
                page.goto(base + "?" + urlencode({"fault": fault}), wait_until="networkidle")
                if step == 0:
                    settings(page); warning(page, fault); adjust(page, 17)
                    answer_one(page)
                    settings(page); set_first_password(page, pin)
                else:
                    scores(page, f"1/{STANDARD_COUNT}", f"1/{STANDARD_COUNT}")
                    points(page, str(2 - STANDARD_COUNT))
                    settings(page, pin if step == 1 else updated, rejected="wrong" if step == 1 else pin)
                    setting_tab(page, "日志")
                    expect(page.get_by_text("日志存储", exact=True).locator("..")).to_contain_text(MODES.get(fault, "本地存储"))
                    expect(page.get_by_role("list", name="最近运行记录").get_by_role("listitem").filter(has_text="历史").first).to_be_visible()
                    warning(page, fault); setting_tab(page, "显示与工具")
                    expect(page.get_by_role("spinbutton", name="界面字号")).to_have_value("17" if step == 1 else "19")
                    if step == 1:
                        adjust(page, 19)
                        settings(page, pin)
                        dialog = open_password_editor(page)
                        dialog.get_by_label("新密码", exact=True).fill(updated)
                        dialog.get_by_label("确认新密码", exact=True).fill(updated)
                        dialog.get_by_role("button", name="保存新密码").click()
                        expect(page.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible(timeout=15000)
            finally:
                ctx.close()


def database_tabs(browser, base):
    ctx = browser.new_context()
    ctx.add_init_script(FAULTS)
    try:
        primary, backup = ctx.new_page(), ctx.new_page()
        primary.goto(base + "?fault=healthy", wait_until="networkidle")
        backup.goto(base + "?fault=db", wait_until="networkidle")
        settings(backup); warning(backup, "db")
        backup.get_by_role("button", name="取消", exact=True).click()
        pin, updated = secrets.token_hex(4), secrets.token_hex(4)
        settings(primary); set_first_password(primary, pin)
        primary.get_by_role("button", name="取消", exact=True).click()
        settings(backup, pin, rejected="wrong")
        old = primary.evaluate("localStorage.getItem('four-operations.settings-password.v1')")
        dialog = open_password_editor(backup)
        dialog.get_by_label("新密码", exact=True).fill(updated)
        dialog.get_by_label("确认新密码", exact=True).fill(updated)
        dialog.get_by_role("button", name="保存新密码").click()
        expect(backup.get_by_text("密码已保存，下次进入设置时使用此密码。")).to_be_visible()
        backup.get_by_role("button", name="取消", exact=True).click()
        primary.wait_for_function("old=>localStorage.getItem('four-operations.settings-password.v1')!==old", arg=old)
        settings(primary, updated, rejected=pin)
        settings(backup, updated, rejected=pin)
    finally:
        ctx.close()


def simultaneous_grades(browser, base):
    for fault in ("healthy", "db", "localOnly"):
        ctx = browser.new_context(viewport={"width": 1440, "height": 960})
        ctx.add_init_script(FAULTS)
        ctx.add_init_script("Object.defineProperty(navigator, 'locks', {value: undefined})")
        try:
            url = base + "?" + urlencode({"fault": fault})
            a = ctx.new_page()
            a.goto(url, wait_until="networkidle")
            settings(a); setting_tab(a, "批改与计分")
            a.get_by_text("实时批改", exact=True).click()
            a.get_by_role("switch", name="启用计分").click()
            save(a)
            b = ctx.new_page()
            b.goto(url, wait_until="networkidle")
            for pair, total in [((1, 2), 2), ((3, 3), 3), ((4, 5), 5)]:
                fields = []
                for page, index in zip((a, b), pair):
                    card = page.get_by_role("article", name=f"第 {index} 题", exact=True)
                    field = card.locator("input")
                    field.fill(str(answer_of(card)))
                    saved(page); fields.append(field)
                # Fire both Enter events at the same wall-clock time in the two renderers.
                deadline = a.evaluate("Date.now() + 300")
                for field in fields:
                    field.evaluate("""(el,t) => { setTimeout(() => el.dispatchEvent(
                      new KeyboardEvent('keydown',{key:'Enter',bubbles:true})), t-Date.now()); }""", deadline)
                for page in (a, b):
                    points(page, str(total)); saved(page)
        finally:
            ctx.close()


def simultaneous_presets(browser, base):
    for fault in ("healthy", "db", "localOnly"):
        ctx = browser.new_context()
        ctx.add_init_script(FAULTS)
        ctx.add_init_script("Object.defineProperty(navigator, 'locks', {value: undefined})")
        try:
            pages = [ctx.new_page(), ctx.new_page()]
            dialogs = []
            for page, level, name in zip(pages, ("简单", "困难"), ("早间练习", "小数练习")):
                page.goto(base + "?fault=" + fault, wait_until="networkidle")
                settings(page)
                choose_difficulty(page, level)
                dialogs.append(name_preset(page, name))
            when = pages[0].evaluate("Date.now() + 400")
            for dialog in dialogs:
                dialog.get_by_role("button", name="保存方案").evaluate(
                    "(button, when) => setTimeout(() => button.click(), when - Date.now())", when)
            for page, dialog in zip(pages, dialogs):
                expect(dialog).not_to_be_visible()
                page.get_by_role("button", name="取消", exact=True).click()
                page.get_by_role("button", name="放弃更改").click()
            # An already open sheet can save an answer after both independent writes.
            pages[1].get_by_role("article", name="第 1 题", exact=True).locator("input").first.fill("7")
            saved(pages[1])
            page = pages[0]
            page.reload(wait_until="networkidle")
            expect(page.get_by_label("本组难度")).to_have_text("标准")
            expect(page.get_by_role("article", name="第 1 题", exact=True).locator("input").first).to_have_value("7")
            settings(page)
            choose_difficulty(page, "早间练习")
            expect(page.get_by_role("spinbutton", name="总运算最多次数")).to_have_value("2")
            choose_difficulty(page, "小数练习")
            expect(page.get_by_role("spinbutton", name="总运算最多次数")).to_have_value("6")
        finally:
            ctx.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", choices=["chromium", "webkit"], required=True)
    parser.add_argument("--executable")
    parser.add_argument("--base", default="http://127.0.0.1:8766/")
    args = parser.parse_args()
    with sync_playwright() as p:
        browser_type = getattr(p, args.browser)
        browser = browser_type.launch(headless=True, executable_path=args.executable)
        try:
            simultaneous_presets(browser, args.base)
            print(args.browser, "simultaneous named presets and stale-page answer saves on three backends: OK", flush=True)
            simultaneous_grades(browser, args.base)
            print(args.browser, "simultaneous first grades and retries with shared, database-only and local-only storage: OK", flush=True)
            temporary_modes(browser, args.base)
            print(args.browser, "tab and memory retention, warnings, password and grades: OK", flush=True)
            runtime_failure(browser, args.base)
            print(args.browser, "runtime demotion, retained settings and password: OK", flush=True)
            database_tabs(browser, args.base)
            print(args.browser, "local storage and IndexedDB tabs recognize password changes: OK", flush=True)
        finally:
            browser.close()
        persistent_database(browser_type, args.base, args.executable)
        print(args.browser, "database persistence across browser restarts, original credential, recovery: OK", flush=True)


if __name__ == "__main__":
    main()
