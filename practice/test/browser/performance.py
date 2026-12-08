"""Compare two offline releases in the same browser, using disposable exercise records."""
import argparse
import hashlib
import json
import math
from pathlib import Path
from statistics import median

from playwright.sync_api import sync_playwright
from release_helpers import KEY, install_practice_fixture, saved


def distribution(values):
    ordered = sorted(values)
    return {name: round(value, 2) for name, value in (
        ("median", median(ordered)), ("p95", ordered[math.ceil(len(ordered) * .95) - 1]), ("max", ordered[-1]))}


def open_page(browser, path):
    context = browser.new_context(viewport={"width": 390, "height": 844}, offline=True)
    page = context.new_page()
    page.goto(path.resolve().as_uri(), wait_until="networkidle")
    saved(page)
    return page


def prepare(page, count, heavy=False):
    install_practice_fixture(page, """([key,count,heavy])=>{
      const s=JSON.parse(localStorage.getItem(key));
      s.seed='0123456789abcdeffedcba9876543210';s.generatorVersion=3;s.entries=[];s.config.count=count;
      if(heavy) Object.assign(s.config,{totalRange:[24,24],ranges:{'+':[6,6],'-':[6,6],'*':[6,6],'/':[6,6]},
        magnitude:{add:10000,mul:10000},forms:['fraction'],answers:['integer']});
      return s;
    }""", [KEY, count, heavy])
    page.reload(wait_until="networkidle")
    saved(page)


def restore_history(page):
    page.evaluate("""()=>{
      const prefix=Object.keys(localStorage).find(k=>k.includes('runtime-log.v1')).split('/').slice(0,-1).join('/')+'/';
      const at=Date.now()-60000;
      for(let i=0;i<1000;i++){
        const id='bench.'+i;
        localStorage.setItem(prefix+id,JSON.stringify({id,run:'bench',at:at-i,operation:'出题',status:'完成',duration:1,detail:'',count:1}));
      }
    }""")
    page.add_init_script("""(() => {
      window.fixtureReads=0;const get=Storage.prototype.getItem;
      Storage.prototype.getItem=function(key){if(this===localStorage && key.includes('/bench.'))window.fixtureReads++;return get.call(this,key)};
    })()""")
    page.reload(wait_until="networkidle")
    saved(page)
    return page.evaluate("""()=>{
      const visible=Object.keys(localStorage).filter(k=>k.includes('runtime-log.v1') && !k.includes('/bench.'))
        .map(k=>JSON.parse(localStorage[k])).find(r=>r.operation==='首题显示' && r.at>=performance.timeOrigin);
      return [visible.duration,window.fixtureReads];
    }""")


START_COUNTS = """() => {
  const counts={imports:0,signs:0,dbWrites:0,practiceWrites:0,printedNumbers:0}, restore=[];
  function watch(obj,key,hit){
    const original=obj[key];
    obj[key]=function(...args){hit.call(this,args);return original.apply(this,args)};
    restore.push(()=>{obj[key]=original});
  }
  watch(SubtleCrypto.prototype,'importKey',a=>{if(a[2]?.name==='HMAC') counts.imports++});
  watch(SubtleCrypto.prototype,'sign',a=>{if((a[0]?.name??a[0])==='HMAC') counts.signs++});
  watch(IDBDatabase.prototype,'transaction',function(a){
    if(this.name.startsWith('four-operations.backup.v1') && a[1]==='readwrite') counts.dbWrites++;
  });
  watch(Storage.prototype,'setItem',function(a){
    if(this===localStorage && a[0]==='four-operations.practice.v1') counts.practiceWrites++;
  });
  watch(String.prototype,'replace',a=>{if(a[0]==='-' && a[1]==='−') counts.printedNumbers++});
  window.stopCounts=()=>{restore.forEach(fn=>fn());return counts};
}"""

EDIT = """async (input,n)=>{
  const root=input.closest('[aria-busy]'), set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  const samples=[];
  for(let i=0;i<n;i++){
    samples.push(await new Promise((resolve,reject)=>{
      const start=performance.now();let busy=false;
      const observer=new MutationObserver(()=>{
        if(root.getAttribute('aria-busy')==='true')busy=true;
        else if(busy){observer.disconnect();clearTimeout(timer);resolve(performance.now()-start)}
      });
      observer.observe(root,{attributes:true,attributeFilter:['aria-busy']});
      const timer=setTimeout(()=>{observer.disconnect();reject(Error('保存超时'))},5000);
      set.call(input,input.value==='123'?'124':'123');input.dispatchEvent(new Event('input',{bubbles:true}));
    }));
  }
  return samples;
}"""


def input_case(page, count, optimized):
    prepare(page, count)
    field = page.locator('article[aria-label] input').first
    field.focus()
    field.evaluate(EDIT, 3)
    durations = field.evaluate(EDIT, 30)
    page.evaluate(START_COUNTS)
    field.evaluate(EDIT, 1)
    counts = page.evaluate("window.stopCounts()")
    field.fill("")
    saved(page)
    page.get_by_role("button", name="数字键盘", exact=True).click()
    button = page.get_by_role("button", name="键盘退格", exact=True)
    button.wait_for()
    page.evaluate(START_COUNTS)
    button.click()
    page.evaluate("() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    saved(page)
    empty = page.evaluate("window.stopCounts()")
    if optimized:
        assert counts == dict(imports=0, signs=15, dbWrites=2, practiceWrites=1, printedNumbers=0), counts
        assert not any(empty.values()), empty
    return {"saved_ms": distribution(durations), "one_edit": counts, "empty_backspace": empty}


# The page's own generation timestamps bound the first and last slices. MessageChannel
# messages delimit each intermediate computation, excluding time waiting for the browser.
GROUP = """async () => {
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  await wait(Math.max(0,(window.lastSample??-2000)+1050-performance.now()));
  const native=window.MessageChannel, boundaries=[];
  window.MessageChannel=class extends native {
    constructor(){super();const send=this.port2.postMessage.bind(this.port2);
      this.port2.postMessage=(...args)=>{boundaries.push(['end',performance.now()]);return send(...args)};
      this.port1.addEventListener('message',()=>boundaries.push(['start',performance.now()]));
    }
  };
  try{
    const heading=()=>document.querySelector('section[aria-label=练习题] h2 b').textContent;
    const old=heading(), start=window.lastSample=performance.now(), epoch=performance.timeOrigin;
    let prev=start, longestFrame=0;
    document.querySelector('button[aria-label=换一组]').click();
    const visible=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('新题未显示')),10000);
      function tick(){const now=performance.now();longestFrame=Math.max(longestFrame,now-prev);prev=now;
        if(heading()!==old && document.querySelector('article[aria-label] input')?.getClientRects().length){
          clearTimeout(timer);resolve(now-start)
        }else requestAnimationFrame(tick)
      }requestAnimationFrame(tick);
    });
    for(let i=0;i<200;i++){
      const rows=Object.keys(localStorage).filter(k=>k.includes('runtime-log.v1')).map(k=>JSON.parse(localStorage[k]));
      const gen=rows.find(r=>r.operation==='出题' && r.at>=epoch+start);
      const group=rows.find(r=>r.operation==='换组' && r.at>=epoch+start && r.status==='完成');
      if(gen && group){
        const end=gen.at-epoch, begin=end-gen.duration, spans=[];
        let from=begin;
        for(const [kind,t] of boundaries){if(t<begin||t>end)continue;
          if(kind==='end')spans.push(t-from);else from=t;
        }
        spans.push(end-from);
        return {generation:gen.duration,visible,saved:group.duration,frame:longestFrame,
          longest_slice:Math.max(...spans),slices:spans.length};
      }
      await wait(10);
    }
    throw Error('换组日志缺失');
  }finally{window.MessageChannel=native}
}"""


def check_cancel(page):
    saved(page)
    original = page.evaluate("key=>localStorage.getItem(key)", KEY)
    page.get_by_role("button", name="设置", exact=True).click()
    page.get_by_role("tab", name="显示与工具").click()
    page.get_by_role("spinbutton", name="总题数", exact=True).fill("59")
    page.evaluate("""()=>{
      const native=window.MessageChannel;
      window.slicePosts=0;
      window.firstPause=new Promise(paused=>{
        window.MessageChannel=class extends native {
          constructor(){super();const send=this.port2.postMessage.bind(this.port2);
            this.port2.postMessage=(...args)=>{
              if(++window.slicePosts===1){window.resumeSlice=()=>send(...args);paused()}
              else send(...args);
            };
          }
        };
      });
      window.restoreChannel=()=>{window.MessageChannel=native;window.resumeSlice?.()};
    }""")
    try:
        page.get_by_role("button", name="保存并换一组").click()
        page.evaluate("()=>Promise.race([window.firstPause,new Promise((_,fail)=>setTimeout(()=>fail(Error('出题未分段')),3000))])")
        page.get_by_role("button", name="取消", exact=True).click()
        page.get_by_role("button", name="放弃更改", exact=True).click()
    finally:
        page.evaluate("restoreChannel()")
    page.evaluate("() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    assert page.evaluate("window.slicePosts") == 1
    assert page.evaluate("key=>localStorage.getItem(key)", KEY) == original


def measure(browser, paths, runs):
    result = {name: {} for name in paths}
    cold = {name: [] for name in paths}
    history = {name: [] for name in paths}
    groups = {name: [] for name in paths}
    order = list(paths)
    for _ in range(runs):
        for name in order:
            page = open_page(browser, paths[name])
            cold[name].append(page.evaluate("""()=>Object.fromEntries(Object.keys(localStorage)
              .filter(k=>k.includes('runtime-log.v1')).map(k=>JSON.parse(localStorage[k])).map(r=>[r.operation,r.duration]))"""))
            history[name].append(restore_history(page))
            page.context.close()
        order.reverse()
    pages = {}
    try:
        for name in order:
            result[name]["cold_ms"] = {op: distribution([r[op] for r in cold[name]])
                                       for op in ["首题显示", "资源校验", "启动资源解压"]}
            times, reads = zip(*history[name])
            result[name]["history_1000"] = {"restore_ms": distribution(times), "reads": distribution(reads)}
            if name == "after":
                assert set(reads) == {1000}, reads
            page = pages[name] = open_page(browser, paths[name])
            for count in (10, 60):
                result[name][str(count)] = input_case(page, count, name == "after")
            page.set_viewport_size({"width": 1440, "height": 1100})
            prepare(page, 60, heavy=True)
            page.evaluate(GROUP)
        for _ in range(runs):
            for name in order:
                pages[name].bring_to_front()
                groups[name].append(pages[name].evaluate(GROUP))
            order.reverse()
        for name, rows in groups.items():
            result[name]["heavy_group"] = {k: distribution([r[k] for r in rows]) for k in rows[0]}
            result[name]["sha512"] = hashlib.sha512(paths[name].read_bytes()).hexdigest()
        pages["after"].bring_to_front()
        check_cancel(pages["after"])
        result["after"]["cancelled_at_first_pause"] = True
        return result
    finally:
        for page in pages.values():
            page.context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--browser", choices=["chromium", "webkit"], required=True)
    parser.add_argument("--executable")
    parser.add_argument("--runs", type=int, default=7)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    with sync_playwright() as playwright:
        engine = getattr(playwright, args.browser).launch(headless=True, executable_path=args.executable)
        try:
            print(json.dumps({"browser": engine.version, "runs": args.runs,
                  **measure(engine, {"before": args.before, "after": args.after}, args.runs)}, ensure_ascii=False, indent=2))
        finally:
            engine.close()
