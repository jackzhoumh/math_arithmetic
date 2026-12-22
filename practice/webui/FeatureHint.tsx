import { cloneElement, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Tooltip } from 'antd';
import { calculatorControl } from '../../components/calculator/help.ts';
import { hintDelay } from '../../components/exercise/config.ts';
import { helpEntries } from './help-content.ts';

export const HintDelayContext = createContext(hintDelay.defaultMs);
// The first whole millisecond strictly beyond the configured threshold.
function useHintWaitMs() { return useContext(HintDelayContext) + 1; }
let modality: 'mouse' | 'touch' | 'keyboard' = 'mouse';
let hoveredOwner: string | null = null;
let closeDesktop: (() => void) | undefined;
let pendingBlur: { run?: () => void } | undefined;
export const touchActivation = () => modality === 'touch';
export function afterAnswerBlur(leave: () => void) {
  if (pendingBlur) pendingBlur.run = leave;
  else leave();
}

interface Target { element: HTMLElement; key: string; extra?: string; owner?: string }
const floatingStyles = { root: { pointerEvents: 'none' as const } };
function tip(target: Target) {
  return [target.extra, helpEntries.get(target.key)?.tip].filter(Boolean).join(' ');
}

// The child remains the layout and event target, including in the measured worksheet.
export function Hint({ topic, extra, children }: { topic: string; extra?: string; children: ReactElement<Record<string, unknown>> }) {
  const owner = useId();
  // Keep the Ant delay above the same integer when it converts seconds back to milliseconds.
  const hoverSeconds = (useHintWaitMs() + 0.01) / 1000;
  const [open, setOpen] = useState(false);
  const close = useRef(() => setOpen(false)).current;
  useEffect(() => () => { if (closeDesktop === close) closeDesktop = undefined; }, [close]);
  return <Tooltip title={[extra, helpEntries.get(topic)?.tip].filter(Boolean).join(' ')} trigger="hover"
    mouseEnterDelay={hoverSeconds} open={open} zIndex={1600} styles={floatingStyles} destroyOnHidden onOpenChange={next => {
      if (next) {
        if (modality !== 'mouse' || hoveredOwner !== owner) return;
        if (closeDesktop !== close) closeDesktop?.();
        closeDesktop = close;
      } else if (closeDesktop === close) closeDesktop = undefined;
      setOpen(next);
    }}>{cloneElement(children, { 'data-help': topic, 'data-hint-owner': owner, 'data-hint-extra': extra })}</Tooltip>;
}

const actionTopics: Record<string, string> = {
  '关闭': 'cancel', 'Close': 'cancel', '取消': 'cancel', '进入设置': 'unlock',
  '保存密码': 'savePassword', '保存新密码': 'savePassword', '保存方案': 'savePreset', '确认更新': 'overwrite',
  '继续编辑': 'edit', '放弃更改': 'discard', '保存设置': 'save', '保存并换一组': 'saveGroup', '确认清除': 'clearPoints',
  '出题规则': 'rulesTab', '批改与计分': 'gradeTab', '显示与工具': 'displayTab', '日志': 'logs'
};
function practiceControl(target: Element): Target | undefined {
  const field = target.closest<HTMLElement>('label,.ant-input-number');
  const fieldTag = field?.querySelector<HTMLElement>('input[data-help]');
  const tagged = fieldTag ?? target.closest<HTMLElement>('[data-help]');
  const item = target.closest<HTMLElement>('.ant-select-item-option');
  if (item) {
    const option = item.querySelector<HTMLElement>('[data-help]');
    if (option) return { element: item, key: option.getAttribute('data-help')!, extra: item.textContent?.trim() };
  }
  if (tagged) {
    const key = tagged.getAttribute('data-help')!;
    const step = target.closest<HTMLElement>('.ant-input-number [role="button"]');
    const extra = tagged.getAttribute('data-hint-extra') ?? '';
    if (step) {
      const amount = field?.querySelector('input')?.step || '1';
      const direction = step.getAttribute('aria-label') === 'Increase Value' ? '增加 ' : '减少 ';
      return { element: step, key, extra: extra + direction + amount + (key === 'hintDelay' ? ' 秒。' : '。') };
    }
    return { element: fieldTag ? field! : tagged, key, extra, owner: tagged.getAttribute('data-hint-owner') ?? undefined };
  }
  const element = target.closest<HTMLElement>('button,[role="tab"],.ant-pagination-prev,.ant-pagination-next');
  if (!element) return;
  const key = element.closest('.ant-pagination') ? 'logPages' : actionTopics[element.getAttribute('aria-label') || element.textContent!.trim()];
  if (key) return { element, key };
}

function listen(doc: Document, delayMs: number, resolve: (target: Element) => Target | undefined,
  show: (target: Target | null) => void, isVisible: () => boolean) {
  const win = doc.defaultView!;
  const abort = new AbortController();
  const options = { capture: true, signal: abort.signal };
  const targetOf = (node: EventTarget | null) => {
    const element = node as Element | null;
    if (!element?.closest || element.closest('[inert]')) return;
    const found = resolve(element);
    return found && helpEntries.has(found.key) ? found : undefined;
  };
  let timer = 0, current: Target | undefined;
  let press: { id: number; x: number; y: number; target: Target; shown: boolean } | undefined;
  let consumed: HTMLElement | undefined;
  function hide() {
    win.clearTimeout(timer); current = undefined;
    closeDesktop?.(); closeDesktop = undefined;
    if (isVisible()) show(null);
  }
  function reveal(target: Target) {
    if (!target.element.isConnected) return;
    closeDesktop?.(); show(target);
  }
  function cancel() {
    hide();
    if (press) { consumed = press.target.element; press = undefined; pendingBlur = undefined; }
  }
  function mouseOver(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || press || event.buttons) return;
    modality = 'mouse';
    const target = targetOf(event.target);
    if (target && current?.element === target.element) return;
    if ((event.target as Element)?.closest?.('[role="tooltip"],.ant-tooltip')) return;
    hide(); hoveredOwner = target?.owner ?? null;
    current = target;
    if (target && !hoveredOwner) timer = win.setTimeout(() => reveal(target), delayMs);
  }
  doc.addEventListener('pointerover', mouseOver, options);
  doc.addEventListener('pointerout', event => {
    if (event.pointerType !== 'mouse' || !current || current.element.contains(event.relatedTarget as Node | null)) return;
    if ((event.relatedTarget as Element)?.closest?.('.ant-tooltip')) return;
    hide(); hoveredOwner = null;
  }, options);
  doc.addEventListener('pointerdown', event => {
    modality = event.pointerType === 'touch' ? 'touch' : 'mouse';
    consumed = undefined;
    if (press || !event.isPrimary && event.pointerType === 'touch') { cancel(); return; }
    hide();
    if (event.pointerType !== 'touch') return;
    const target = targetOf(event.target);
    if (!target) return;
    const gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, target, shown: false };
    press = gesture; pendingBlur = {};
    timer = win.setTimeout(() => {
      if (!target.element.isConnected) { cancel(); return; }
      gesture.shown = true; consumed = target.element;
      reveal(target);
    }, delayMs);
  }, options);
  doc.addEventListener('pointermove', event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) cancel();
  }, options);
  doc.addEventListener('pointerup', event => {
    if (press?.id !== event.pointerId) return;
    const leave = press.shown ? undefined : pendingBlur?.run;
    win.clearTimeout(timer); press = undefined; pendingBlur = undefined; leave?.();
  }, options);
  doc.addEventListener('pointercancel', cancel, options);
  function suppress(event: Event) {
    const node = event.target as Node;
    const owner = consumed ?? (event.type === 'contextmenu' || event.type === 'mousedown' ? press?.target.element : undefined);
    if (!owner || !owner.contains(node) && !(node as Element).contains?.(owner)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.type === 'click') consumed = undefined;
  }
  for (const type of ['mousedown', 'mouseup', 'click', 'contextmenu']) doc.addEventListener(type, suppress, options);
  doc.addEventListener('keydown', event => {
    modality = 'keyboard'; consumed = undefined;
    if (event.key === 'Escape' && (isVisible() || closeDesktop)) {
      cancel(); event.preventDefault(); event.stopImmediatePropagation();
    } else if (event.key !== 'Escape') hide();
  }, options);
  doc.addEventListener('focusin', event => {
    if (modality !== 'keyboard') return;
    const target = targetOf(event.target);
    if (target) { hide(); current = target; timer = win.setTimeout(() => reveal(target), delayMs); }
  }, options);
  doc.addEventListener('focusout', () => { if (modality === 'keyboard') hide(); }, options);
  doc.addEventListener('scroll', cancel, { ...options, passive: true });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, options);
  win.addEventListener('resize', cancel, options);
  win.addEventListener('blur', cancel, options);
  return () => { abort.abort(); cancel(); hoveredOwner = null; };
}

export function HintLayer({ frame }: { frame?: HTMLIFrameElement | null }) {
  const delayMs = useHintWaitMs();
  const [target, setTarget] = useState<Target | null>(null);
  const descriptionId = useId();
  const active = useRef<Target | null>(null);
  const show = useCallback((next: Target | null) => { active.current = next; setTarget(next); }, []);
  const isVisible = useCallback(() => !!active.current, []);
  useEffect(() => listen(document, delayMs, practiceControl, show, isVisible), [delayMs, show, isVisible]);
  useEffect(() => {
    const doc = frame?.contentDocument;
    if (doc) return listen(doc, delayMs, calculatorControl, show, isVisible);
  }, [frame, delayMs, show, isVisible]);
  useLayoutEffect(() => {
    if (!target) return;
    const anchor = target.element, doc = anchor.ownerDocument;
    const element = doc.activeElement && anchor.contains(doc.activeElement) ? doc.activeElement : anchor;
    // ARIA ID references are document-local, including for a calculator opened via srcdoc.
    const description = doc.createElement('span');
    description.id = descriptionId; description.hidden = true; description.textContent = tip(target);
    doc.body.append(description);
    const described = () => (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(id => id && id !== descriptionId);
    element.setAttribute('aria-describedby', [...described(), descriptionId].join(' '));
    const observer = new MutationObserver(() => { if (!anchor.isConnected) show(null); });
    observer.observe(doc.body, { subtree: true, childList: true });
    return () => {
      observer.disconnect(); description.remove();
      const ids = described();
      if (ids.length) element.setAttribute('aria-describedby', ids.join(' ')); else element.removeAttribute('aria-describedby');
    };
  }, [target, descriptionId, show]);
  if (!target || !target.element.isConnected) return null;
  const rect = target.element.getBoundingClientRect();
  const outer = target.element.ownerDocument.defaultView?.frameElement as HTMLElement | null;
  const offset = outer?.getBoundingClientRect();
  const left = rect.left + (offset?.left ?? 0) + (outer?.clientLeft ?? 0);
  const top = rect.top + (offset?.top ?? 0) + (outer?.clientTop ?? 0);
  return <Tooltip open trigger={[]} title={tip(target)} zIndex={1600} styles={floatingStyles} autoAdjustOverflow>
    <span aria-hidden="true" style={{ position: 'fixed', pointerEvents: 'none', left, top, width: rect.width, height: rect.height }} />
  </Tooltip>;
}
