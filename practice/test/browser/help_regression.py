"""Exercise the timed hints and embedded manual on the distributed HTML."""
import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from browser import settle_dialog
from release_helpers import KEY, dom, install_practice_fixture, saved


def focused_record(page):
    install_practice_fixture(page, """key => {
      const s = JSON.parse(localStorage[key]);
      Object.assign(s.config, {calculator:true, mode:'live', scoring:{batch:true,live:true}});
      return s;
    }""", KEY)
    page.reload(wait_until="networkidle")
    saved(page)


def touch_event(target, event, x=10, primary=True):
    target.dispatch_event(event, {"pointerId": 1 if primary else 2, "pointerType": "touch",
                                  "isPrimary": primary, "clientX": x, "clientY": 10, "bubbles": True})


def release(target):
    touch_event(target, "pointerup")
    # Some mobile engines emit compatibility mouse events after pointerup.
    for event in ("mousedown", "mouseup", "click"):
        target.dispatch_event(event, {"bubbles": True, "cancelable": True, "detail": 1})


def assert_shared_threshold(page, target, ms, text):
    tooltip = page.get_by_role("tooltip")
    target.scroll_into_view_if_needed()
    page.mouse.move(0, 0)
    page.clock.pause_at(page.evaluate("Date.now()/1000 + 2"))
    try:
        # Finish the previous control's exit animation before starting a new timing measurement.
        page.clock.run_for(1250)
        expect(tooltip).not_to_be_visible()
        for touch in (False, True):
            if touch:
                touch_event(target, "pointerdown")
            else:
                target.hover(force=True)
            page.clock.run_for(ms)
            assert not tooltip.is_visible(), ("early", ms, touch, tooltip.all_text_contents())
            page.clock.run_for(32)
            expect(tooltip).to_contain_text(text)
            if touch:
                release(target)
                page.keyboard.press("Escape")
            else:
                page.mouse.move(0, 0)
            page.clock.run_for(1250)
            expect(tooltip).not_to_be_visible()
    finally:
        page.clock.resume()


def configurable_threshold(browser, url):
    context = browser.new_context(viewport={"width": 1000, "height": 800}, has_touch=True,
                                  reduced_motion="reduce", offline=url.startswith("file:"))
    try:
        page = context.new_page()
        page.clock.install()
        page.goto(url, wait_until="networkidle")
        saved(page)
        first = page.get_by_role("textbox", name="第 1 题答案", exact=True)
        first.fill("25")
        page.get_by_role("button", name="检查答案", exact=True).click()
        saved(page)
        install_practice_fixture(page, """key => {
          const s = JSON.parse(localStorage[key]); delete s.config.hintDelayMs; s.config.calculator = true; return s;
        }""", KEY)
        original = page.evaluate("k => localStorage[k]", KEY)
        page.reload(wait_until="networkidle")
        saved(page)
        assert page.evaluate("k => localStorage[k]", KEY) == original
        toolbar = page.get_by_role("navigation", name="练习工具")
        drawer = page.get_by_role("dialog", name="练习设置")
        spin = drawer.get_by_role("spinbutton", name="悬停与长按阈值")
        slider = drawer.get_by_role("slider", name="悬停与长按阈值")

        def open_display():
            toolbar.get_by_role("button", name="设置", exact=True).click()
            drawer.get_by_role("tab", name="显示与工具").click()
            spin.scroll_into_view_if_needed()

        def save_delay(seconds):
            spin.fill(seconds)
            drawer.get_by_role("button", name="保存设置", exact=True).click()
            expect(drawer).not_to_be_visible()
            saved(page)

        open_display()
        expect(spin).to_have_value("1.0")
        expect(slider).to_have_attribute("aria-orientation", "vertical")
        slider.press("Home")
        expect(spin).to_have_value("0.1")
        slider.press("End")
        expect(spin).to_have_value("10.0")
        spin.fill("1.0")
        slider.press("ArrowUp")
        expect(spin).to_have_value("1.1")
        slider.press("ArrowDown")
        expect(spin).to_have_value("1.0")
        spin.focus()
        spin.dispatch_event("wheel", {"deltaY": -120, "cancelable": True})
        expect(spin).to_have_value("1.1")
        spin.dispatch_event("wheel", {"deltaY": 120, "cancelable": True})
        expect(spin).to_have_value("1.0")

        # Move exactly one position on the vertical track in each direction.
        rail = drawer.locator(".ant-slider-vertical")
        height = rail.bounding_box()["height"]
        box = slider.bounding_box()
        x, y = round(box["x"] + box["width"] / 2), round(box["y"] + box["height"] / 2)
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x, y - round(height / 99))
        expect(spin).to_have_value("1.1")
        page.mouse.move(x, y)
        expect(spin).to_have_value("1.0")
        page.mouse.up()
        spin.fill("0.4")
        assert_shared_threshold(page, drawer.get_by_role("tab", name="显示与工具"), 1000, "设置每组题量")
        drawer.get_by_role("button", name="取消", exact=True).click()
        page.get_by_role("button", name="放弃更改").click()
        expect(drawer).not_to_be_visible()
        assert page.evaluate("k => localStorage[k]", KEY) == original
        open_display()
        expect(spin).to_have_value("1.0")
        save_delay("0.4")
        assert_shared_threshold(page, toolbar.get_by_role("button", name="换一组"), 400, "结转累计积分")

        def same_sheet(ms):
            assert page.evaluate("""([key,before,ms]) => {
              const a=JSON.parse(before), b=JSON.parse(localStorage[key]);
              if(b.config.hintDelayMs!==ms) return false;
              delete b.config.hintDelayMs; delete b.integrity; delete a.integrity;
              return JSON.stringify(a)===JSON.stringify(b);
            }""", [KEY, original, ms])
        same_sheet(400)
        page.reload(wait_until="networkidle")
        saved(page)
        open_display()
        expect(spin).to_have_value("0.4")
        save_delay("1.6")
        same_sheet(1600)
        toolbar.get_by_role("button", name="科学计算器").click()
        settle_dialog(page.get_by_role("dialog", name="科学计算器", exact=True))
        expr = page.frame_locator("iframe").locator("#expr")
        expect(expr).to_be_visible()
        assert_shared_threshold(page, expr, 1600, "输入算式")
    finally:
        context.close()


def gestures(browser, url):
    context = browser.new_context(viewport={"width": 393, "height": 830}, has_touch=True, offline=url.startswith("file:"))
    try:
        page = context.new_page()
        page.clock.install()
        page.goto(url, wait_until="networkidle")
        saved(page)
        focused_record(page)
        group = page.get_by_role("button", name="换一组", exact=True)
        number = page.locator(dom(".paper h2 b"))
        tooltip = page.get_by_role("tooltip")
        page.clock.pause_at(page.evaluate("Date.now()/1000 + 2"))
        group.hover(force=True)
        page.clock.run_for(1000)
        assert not tooltip.is_visible()
        page.clock.run_for(65)
        expect(tooltip).to_contain_text("结转累计积分")
        page.mouse.move(0, 0)
        # Under the paused JS clock the CSS transition may finish via Ant's motion deadline.
        page.clock.run_for(1250)
        assert not tooltip.is_visible()
        group.hover(force=True)
        page.clock.run_for(600)
        page.get_by_role("button", name="设置", exact=True).hover(force=True)
        page.clock.run_for(600)
        assert not tooltip.is_visible()
        page.clock.run_for(465)
        expect(tooltip).to_contain_text("调整出题")
        page.mouse.move(0, 0)
        page.clock.run_for(1250)
        touch_event(group, "pointerdown")
        touch_event(group, "pointermove", x=18)
        page.clock.run_for(1000)
        assert not tooltip.is_visible()
        page.clock.run_for(65)
        expect(tooltip).to_contain_text("结转累计积分")
        release(group)
        expect(tooltip).to_be_visible()
        expect(number).to_have_text("01")
        group.tap(force=True)
        page.clock.run_for(160)
        expect(number).to_have_text("02")
        expect(tooltip).not_to_be_visible()
        for cancel in ("pointermove", "pointercancel", "scroll", "multitouch"):
            touch_event(group, "pointerdown")
            page.clock.run_for(300)
            if cancel == "scroll":
                page.evaluate("document.dispatchEvent(new Event('scroll'))")
            elif cancel == "multitouch":
                touch_event(group, "pointerdown", primary=False)
            else:
                touch_event(group, cancel, x=22)
            page.clock.run_for(1100)
            assert not tooltip.is_visible(), cancel
            release(group)
        page.clock.resume()
        answer = page.get_by_role("textbox", name="第 1 题答案", exact=True)
        answer.fill("123")
        saved(page)
        before = page.evaluate("k => localStorage[k]", KEY)
        touch_event(answer, "pointerdown")
        expect(tooltip).to_contain_text("整数")
        release(answer)
        expect(page.get_by_role("region", name="虚拟数字键盘")).not_to_be_visible()
        page.get_by_role("button", name="帮助", exact=True).tap()
        doc = page.get_by_role("dialog", name="使用帮助")
        expect(doc).to_be_visible()
        doc.get_by_role("button", name="关闭", exact=True).tap()
        expect(doc).not_to_be_visible()
        assert page.evaluate("k => localStorage[k]", KEY) == before
        answer.tap()
        expect(page.get_by_role("region", name="虚拟数字键盘")).to_be_visible()
        confirm = page.get_by_role("button", name="确认本题", exact=True)
        touch_event(confirm, "pointerdown")
        expect(tooltip).to_be_visible()
        release(confirm)
        expect(page.locator(dom('[data-score="points"]')).filter(visible=True)).to_have_text("0")
    finally:
        context.close()


def open_manual(page, button, section):
    button.click()
    dialog = page.get_by_role("dialog", name="使用帮助", exact=True)
    expect(dialog.get_by_role("heading", name=section, exact=True)).to_be_visible()
    return dialog


def chromium_touch_input(browser, url):
    # Drive the browser's touch input pipeline, including its own compatibility click and context menu.
    context = browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844})
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        saved(page)
        cdp = context.new_cdp_session(page)
        def hold(target):
            box = target.bounding_box()
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [
                {"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2}]})
            expect(page.get_by_role("tooltip")).to_be_visible()
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            expect(page.get_by_role("tooltip")).to_be_visible()
        group = page.get_by_role("button", name="换一组", exact=True)
        hold(group)
        number = page.locator(dom(".paper h2 b"))
        expect(number).to_have_text("01")
        group.tap()
        expect(number).to_have_text("02")
        first = page.get_by_role("textbox", name="第 1 题答案", exact=True)
        hold(first)
        expect(page.get_by_role("region", name="虚拟数字键盘")).not_to_be_visible()
        first.tap()
        key = page.get_by_role("button", name="键盘7", exact=True)
        hold(key)
        expect(first).to_have_value("")
        key.tap()
        expect(first).to_have_value("7")
        page.get_by_role("button", name="设置", exact=True).tap()
        drawer = page.get_by_role("dialog", name="练习设置")
        drawer.get_by_role("tab", name="显示与工具").tap()
        slider = drawer.get_by_role("slider", name="悬停与长按阈值")
        slider.scroll_into_view_if_needed()
        spin = drawer.get_by_role("spinbutton", name="悬停与长按阈值")
        rail_height = drawer.locator(".ant-slider-vertical").bounding_box()["height"]
        box = slider.bounding_box()
        x, y = round(box["x"] + box["width"] / 2), round(box["y"] + box["height"] / 2)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        # Pass the browser's touch slop, then drag up and down by one 0.1-second step.
        for steps, value in [(20, "3.0"), (21, "3.1"), (20, "3.0")]:
            point = {"x": x, "y": y - round(steps * rail_height / 99)}
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [point]})
            expect(spin).to_have_value(value)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(slider).to_have_attribute("aria-valuenow", "3")
    finally:
        context.close()


def manual_and_calculator(browser, url):
    context = browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce", offline=url.startswith("file:"))
    try:
        page = context.new_page()
        page.goto(url, wait_until="networkidle")
        saved(page)
        focused_record(page)
        toolbar = page.get_by_role("navigation", name="练习工具")
        toolbar.get_by_role("button", name="换一组").focus()
        page.keyboard.press("Tab")
        help_button = toolbar.get_by_role("button", name="帮助")
        expect(help_button).to_be_focused()
        expect(page.get_by_role("tooltip")).to_contain_text("打开使用帮助")
        assert help_button.evaluate("e => e.ownerDocument.getElementById(e.getAttribute('aria-describedby'))?.textContent.includes('打开使用帮助')")
        page.keyboard.press("Escape")
        expect(page.get_by_role("tooltip")).not_to_be_visible()
        dialog = open_manual(page, toolbar.get_by_role("button", name="帮助"), "快速入门与作答")
        search = dialog.get_by_role("searchbox", name="搜索帮助")
        for query, name in [("商余", "余数"), ("漏答", "统一批改与检查答案"), ("mr", "MR 读取存储")]:
            search.fill(query)
            result = dialog.get_by_role("button", name=re.compile(name))
            result.first.click()
            expect(dialog.get_by_role("heading", name=name, exact=True)).to_be_focused()
        search.fill("no-such-topic-123")
        expect(dialog.get_by_text("未找到相关说明")).to_be_visible()
        dialog.get_by_role("button", name="清除搜索").click()
        expect(search).to_have_value("")
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        expect(page.locator("iframe")).to_have_count(0)
        toolbar.get_by_role("button", name="设置", exact=True).click()
        drawer = page.get_by_role("dialog", name="练习设置")
        minimum = drawer.get_by_role("spinbutton", name="总运算最少次数")
        minimum.fill("2")
        dialog = open_manual(page, drawer.get_by_role("button", name="帮助"), "难度与出题设置")
        dialog.get_by_role("button", name="关闭").click()
        expect(dialog).not_to_be_visible()
        expect(minimum).to_be_focused()
        expect(minimum).to_have_value("2")
        step = minimum.locator("xpath=ancestor::*[contains(concat(' ',@class,' '),' ant-input-number ')][1]").get_by_role("button", name="Increase Value")
        touch_event(step, "pointerdown")
        expect(page.get_by_role("tooltip")).to_contain_text("增加")
        release(step)
        expect(minimum).to_have_value("2")
        drawer.get_by_role("tab", name="批改与计分").click()
        dialog = open_manual(page, drawer.get_by_role("button", name="帮助"), "批改、成绩与积分")
        dialog.get_by_role("button", name="关闭").click()
        expect(dialog).not_to_be_visible()
        drawer.get_by_role("button", name="取消", exact=True).click()
        page.get_by_role("button", name="放弃更改", exact=True).click()
        toolbar.get_by_role("button", name="科学计算器").click()
        calculator = page.get_by_role("dialog", name="科学计算器", exact=True)
        frame = page.frame_locator("iframe")
        expr = frame.locator("#expr")
        expr.fill("2+3")
        dialog = open_manual(page, calculator.get_by_role("button", name="帮助"), "计算器与历史")
        dialog.get_by_role("button", name="关闭").click()
        expect(dialog).not_to_be_visible()
        expect(expr).to_have_value("2+3")
        expect(expr).to_be_focused()
        expr.press("Enter")
        expect(frame.locator("#result")).to_have_text("5")
        page.clock.install()
        page.clock.pause_at(page.evaluate("Date.now()/1000 + 2"))
        tip = page.get_by_role("tooltip")
        # Visit each dynamic panel and every distinct click/input/graph control in the iframe.
        checked = set()
        for tab in ("绘图", "矩阵", "统计", "方程", "单位换算", "进制"):
            frame.get_by_role("tab", name=tab).evaluate("e => e.click()")
            controls = frame.locator("button,input,select,canvas,output")
            for control in controls.all():
                identity = control.evaluate("e => [e.id,e.dataset.act,e.dataset.angle,e.getAttribute('aria-label')].join('|')")
                if identity in checked:
                    continue
                checked.add(identity)
                touch_event(control, "pointerdown")
                page.clock.run_for(1000)
                assert not tip.is_visible(), identity
                page.clock.run_for(32)
                assert tip.is_visible() and re.search(r"[\u3400-\u9fff]", tip.inner_text()), identity
                if identity.startswith("|eval|"):
                    assert "计算当前表达式" in tip.inner_text()
                if identity.startswith("| = |"):
                    assert "赋值" in tip.inner_text()
                release(control)
                assert tip.is_visible(), identity
                assert control.evaluate("e => (e.getAttribute('aria-describedby')||'').split(' ').some(id=>e.ownerDocument.getElementById(id)?.hidden)")
        assert len(checked) > 100
        assert expr.input_value() == "2+3"
        page.clock.resume()
        for width, height in ((320, 568), (568, 320)):
            page.set_viewport_size({"width": width, "height": height})
            dialog = open_manual(page, calculator.get_by_role("button", name="帮助"), "计算器与历史")
            box = dialog.bounding_box()
            assert box["x"] >= 0 and box["width"] <= width + 1 and box["height"] <= height + 1
            expect(dialog.get_by_role("combobox", name="帮助章节")).to_be_visible()
            dialog.get_by_role("button", name="关闭").click()
        return len(checked)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", required=True, choices=["chromium", "webkit"])
    parser.add_argument("--executable")
    parser.add_argument("--base", default=(Path(__file__).resolve().parents[3] / "index.html").as_uri())
    args = parser.parse_args()
    with sync_playwright() as p:
        b = getattr(p, args.browser).launch(executable_path=args.executable)
        try:
            configurable_threshold(b, args.base)
            print(args.browser, "shared custom threshold, 0.1 s vertical steps, old sheet, discard and reload: OK", flush=True)
            gestures(b, args.base)
            print(args.browser, "hover, long press, cancellation, release and live grading: OK", flush=True)
            if args.browser == "chromium":
                chromium_touch_input(b, args.base)
                print("Chromium browser-generated touch events, next tap and keypad: OK", flush=True)
            count = manual_and_calculator(b, args.base)
            print(args.browser, f"three entries, search, drafts, {count} calculator controls and compact layout: OK", flush=True)
        finally:
            b.close()
