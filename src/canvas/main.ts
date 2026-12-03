// PageCraft canvas runtime — injected into the edited page (inside the editor iframe).
// Everything here is free: no AI, no network except saving through the editor.
import { applyTheme } from './theme';
import { slopFix, slopScan } from './slop';
import { CANVAS_SOURCE, EDITOR_SOURCE, type FromCanvas, type ToCanvas } from '../shared/protocol';
import { acceptAiSwap, applyAiSwap, buildSwapRequest, discardAiSwap } from './ai';
import { buildTree, byId, idOf, infoOf, INTERNAL_ATTR, isEditable, isLocked, kindOf, labelOf as nameOf, LOCK_ATTR, lockedByHand, pickAt } from './dom';
import { align, bake, copyElements, copyFx, freeObjects, fxSummary, pasteElements, pasteFx, placeHtml } from './clip';
import { applyFxPreset, fxPreset, kindFor, nameFor, packElements } from './gallery';
import { attrSet, domRecord, grouped, historyState, markClean, redo, setHistoryListener, styleCommit, stylePreview, styleBegin, tokenCommit, tokenPreview, undo, domChange } from './history';
import { mountOverlay, setHovered, setOverlayVisible, setSelected, startMarquee, startMove, isDragging } from './overlay';
import { accentColor, copyStyle, deleteElement, detectSectionCat, duplicateElement, endPreview, insertElement, insertSectionHtml, moveElement, pageBlockLook, pageCssText, pasteStyle, previewSection, scanTokens, toggleHidden, topSectionOf } from './ops';
import { labelOf } from './dom';
import { applyBlend, applyClip, applyEdge, insertShape, readBlend, readDecor } from './decor';
import { createFx } from '../fx/runtime';
import { isEmptyMotion, MOTION_ATTR, readMotion } from '../fx/motion';
import { EFFECT_ATTR, readEffects } from '../fx/effects';
import { activeStates, applyEl, applyStates, invertColor, isAccent, overrideStyle, pageStates, readSt, readTg, restoreAll, restoreEl, ST_ATTR, TG_ATTR, type StMap } from '../fx/states';
import { INTERNAL_ATTR as INTERNAL } from './dom';

declare global {
  interface Window {
    __pcCanvas?: boolean;
  }
}

if (!window.__pcCanvas && window.parent !== window) {
  window.__pcCanvas = true;
  boot();
}

/** Sends a diagnostic line to the local server (data/client.log). Never throws. */
export function diag(event: string, data: Record<string, unknown> = {}) {
  try {
    const body = JSON.stringify({ src: 'canvas', event, page: location.pathname, ...data });
    if (!navigator.sendBeacon?.('/api/client-log', new Blob([body], { type: 'application/json' })))
      fetch('/api/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {}
}

function boot() {
  const fx = createFx();
  // runtime source, inlined into the page on save (only if the page uses motion)
  const fxSource: Promise<string> = fetch('/__pc_fx.js')
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '');
  diag('boot', { readyState: document.readyState, ua: navigator.userAgent });
  window.addEventListener('error', (e) => diag('page-error', { message: String(e.message || e.error), file: e.filename, line: e.lineno }));
  window.addEventListener('unhandledrejection', (e) => diag('page-rejection', { message: String(e.reason) }));
  let mode: 'edit' | 'preview' = 'edit';
  let selected: HTMLElement | null = null;
  /** everything selected (selected = the last one, shown in the inspector) */
  let group: HTMLElement[] = [];
  /** state being edited ("escuro"…): style/text/icon/image changes go to that state, not the base page */
  let editState: string | null = null;
  const cleanHtml = (html: string) => {
    const t = document.createElement('template');
    t.innerHTML = html;
    t.content.querySelectorAll(`[${INTERNAL}], [data-pcfx-rt]`).forEach((n) => n.remove());
    t.content.querySelectorAll('*').forEach((n) => Array.from(n.attributes).forEach((a) => a.name.startsWith('data-pc-') && n.removeAttribute(a.name)));
    return t.innerHTML;
  };
  /** merge a change into el's version for the edited state (one undo step), then show it */
  const writeState = (el: HTMLElement, fn: (ov: { s?: Record<string, string>; h?: string; a?: Record<string, string | null> }) => void) => {
    if (!editState) return;
    const map: StMap = readSt(el);
    const ov = { ...(map[editState] || {}) };
    fn(ov);
    if (ov.s && !Object.keys(ov.s).length) delete ov.s;
    if (ov.a && !Object.keys(ov.a).length) delete ov.a;
    if (Object.keys(ov).length) map[editState] = ov;
    else delete map[editState];
    attrSet(el, ST_ATTR, Object.keys(map).length ? JSON.stringify(map) : null);
    applyEl(el, [editState]);
  };
  const emitStates = () => post({ type: 'STATES', list: pageStates(), editing: editState });
  /** run fn on the base page (no state applied): saving, copying, packing */
  const onBase = <T,>(fn: () => T): T => {
    const was = activeStates();
    if (!was.length) return fn();
    restoreAll();
    try {
      return fn();
    } finally {
      applyStates(was);
    }
  };
  let editing: HTMLElement | null = null;
  let editingBefore = '';

  const post = (msg: FromCanvas) => window.parent.postMessage({ source: CANVAS_SOURCE, msg }, '*');

  let selPending = false;
  const emitSelection = () => {
    if (selPending) return;
    selPending = true;
    requestAnimationFrame(() => {
      selPending = false;
      let info = null;
      if (selected && selected.isConnected) {
        info = infoOf(selected);
        try {
          info.decor = readDecor(selected);
        } catch {}
        info.motion = readMotion(selected);
        info.effects = readEffects(selected);
        info.trigger = readTg(selected);
        info.inStates = Object.keys(readSt(selected));
        const live = group.filter((g) => g.isConnected);
        if (live.length > 1) {
          info.multi = { count: live.length, ids: live.map(idOf) };
          info.locked = live.every(isLocked);
          info.lockAll = live.every((g) => !!lockedByHand(g));
          if (info.decor) {
            const b = live.map(readBlend).find(Boolean);
            info.decor.blend = b || null;
            info.decor.canBlend = true;
          }
        }
      }
      post({ type: 'SELECTED', info });
    });
  };
  let treePending = false;
  const emitTree = () => {
    if (treePending) return;
    treePending = true;
    setTimeout(() => {
      treePending = false;
      post({ type: 'TREE', tree: buildTree() });
    }, 60);
  };

  setHistoryListener(() => post({ type: 'HISTORY', ...historyState() }));

  const select = (el: HTMLElement | null) => {
    if (editing && editing !== el) stopEditing();
    selected = el;
    group = el ? [el] : [];
    setSelected(el, group);
    emitSelection();
  };
  const selectMany = (els: HTMLElement[]) => {
    const list = [...new Set(els)].filter((e) => e && e.isConnected && e !== document.body);
    if (list.length <= 1) return select(list[0] || null);
    stopEditing();
    group = list;
    selected = list[list.length - 1];
    setSelected(selected, group);
    emitSelection();
  };
  /** ⇧/⌘-click: add or take out of the selection (never mixes a parent with its child) */
  const toggleInSelection = (el: HTMLElement) => {
    const base = group.filter((g) => g.isConnected && g !== document.body);
    if (base.includes(el)) return selectMany(base.filter((g) => g !== el));
    selectMany([...base.filter((g) => !g.contains(el) && !el.contains(g)), el]);
  };
  /** what an inspector change (sent for the shown element) applies to: all selected */
  const targets = (id: string): HTMLElement[] => {
    const el = byId(id);
    if (!el) return [];
    const live = group.filter((g) => g.isConnected);
    return live.length > 1 && live.includes(el) ? live : [el];
  };
  const selIds = () => group.filter((g) => g.isConnected).map(idOf);
  const reselectMany = (ids: string[]) => selectMany(ids.map((i) => byId(i)).filter(Boolean) as HTMLElement[]);

  const reselect = (id: string | null) => {
    const el = byId(id) || (selected?.isConnected ? selected : null);
    select(el);
    emitTree();
  };

  // ── Inline text editing ──
  const startEditing = (el: HTMLElement, x?: number, y?: number) => {
    if (editing === el) return;
    stopEditing();
    editing = el;
    editingBefore = el.innerHTML;
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-pc-editing', 'true');
    el.focus({ preventScroll: true });
    const range = x !== undefined && y !== undefined && (document as any).caretRangeFromPoint?.(x, y);
    const s = window.getSelection();
    if (s) {
      s.removeAllRanges();
      if (range) s.addRange(range);
      else {
        const r = document.createRange();
        r.selectNodeContents(el);
        s.addRange(r);
      }
    }
  };
  const stopEditing = () => {
    if (!editing) return;
    const el = editing;
    editing = null;
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-pc-editing');
    window.getSelection()?.removeAllRanges();
    if (editState) {
      const now = cleanHtml(el.innerHTML);
      const had = readSt(el)[editState]?.h !== undefined;
      restoreEl(el);
      if (!had) el.innerHTML = editingBefore;
      if (cleanHtml(el.innerHTML) !== now) writeState(el, (ov) => (ov.h = now));
      else applyEl(el, [editState]);
    } else domRecord(el, editingBefore);
    emitSelection();
    emitTree();
  };

  // ── Pointer: select, drill down, drag to move ──
  // Listeners sit on window (capture) and stop the event there, so the page's own
  // scripts (scroll scenes, drag carousels, links) don't react while you edit.
  // Events coming from our overlay (handles, toolbar) pass through untouched.
  const fromOverlay = (e: Event) =>
    e.composedPath().some((n) => n instanceof Element && n.hasAttribute(INTERNAL_ATTR));
  const inEditing = (e: Event) => !!editing && e.composedPath().includes(editing);
  const swallow = (e: Event) => {
    e.stopImmediatePropagation();
    if (e.cancelable && e.type !== 'pointermove' && e.type !== 'mousemove') e.preventDefault();
  };
  const on = (type: string, fn: (e: any) => void) => window.addEventListener(type, fn, { capture: true, passive: false });

  let down: { x: number; y: number; target: Element; ev: PointerEvent; moved: boolean } | null = null;

  let firstDown = true;
  on('pointerdown', (e: PointerEvent) => {
    if (firstDown) {
      firstDown = false;
      diag('first-pointerdown', { mode, type: e.pointerType, tag: (e.target as Element)?.tagName, overlay: fromOverlay(e) });
    }
    if (mode !== 'edit' || fromOverlay(e) || inEditing(e)) return;
    swallow(e);
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY, target: e.target as Element, ev: e, moved: false };
  });

  on('pointermove', (e: PointerEvent) => {
    if (mode !== 'edit' || fromOverlay(e) || isDragging()) return;
    if (!inEditing(e)) e.stopImmediatePropagation();
    if (down && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) {
      down.moved = true;
      const t = down.target;
      const d = down;
      down = null;
      if (editing) return;
      const stack = document.elementsFromPoint(d.x, d.y);
      // dragging on something already selected (even under a transparent overlay) moves the whole selection
      const live = group.filter((g) => g.isConnected && g !== document.body);
      const onSel = live.find((g) => stack.includes(g) && !isLocked(g));
      if (onSel && !d.ev.shiftKey) {
        startMove(d.ev, live.filter((g) => !isLocked(g)));
        return;
      }
      const el = pickAt(d.x, d.y, t, selected, d.ev.altKey);
      if (el && el !== document.body && !isLocked(el) && !d.ev.shiftKey && !(d.ev.metaKey || d.ev.ctrlKey)) {
        select(el);
        startMove(d.ev, el);
        return;
      }
      // empty space or something locked (a section): drag a rectangle to select what's inside
      const additive = d.ev.shiftKey || d.ev.metaKey || d.ev.ctrlKey;
      const before = additive ? live : [];
      const objs = freeObjects();
      setHovered(null);
      startMarquee(d.ev, (r, final) => {
        const hit = objs.filter(({ r: o }) => o.left >= r.left && o.right <= r.right && o.top >= r.top && o.bottom <= r.bottom).map((o) => o.el);
        const all = [...before.filter((b) => !hit.some((h) => h.contains(b) || b.contains(h))), ...hit];
        if (all.length) selectMany(all);
        else if (final) select(el && isLocked(el) ? el : null);
        else setSelected(null, []);
      });
      return;
    }
    if (down) return;
    const h = pickAt(e.clientX, e.clientY, e.target as Element, selected, e.altKey);
    setHovered(h && h !== document.body ? h : null);
  });

  on('pointerup', (e: PointerEvent) => {
    // a move-drag in progress must receive its own pointerup
    if (mode !== 'edit' || fromOverlay(e) || inEditing(e) || isDragging()) return;
    swallow(e);
    const d = down;
    down = null;
    if (!d || d.moved) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      // add/remove: the whole object under the pointer (⌥ too = the exact element)
      const el = pickAt(d.x, d.y, d.target, null, e.altKey);
      if (el && el !== document.body) toggleInSelection(el);
      return;
    }
    const el = pickAt(d.x, d.y, d.target, selected, e.altKey);
    if (el) select(el);
  });

  // Mouse/touch/click twins of the pointer events: just keep them from the page.
  for (const type of ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'submit', 'dragstart']) {
    on(type, (e: Event) => {
      if (mode !== 'edit' || fromOverlay(e) || inEditing(e)) return;
      swallow(e);
    });
  }
  on('mousemove', (e: Event) => {
    if (mode === 'edit' && !fromOverlay(e) && !inEditing(e)) e.stopImmediatePropagation();
  });

  document.addEventListener('mouseleave', () => setHovered(null));

  // Ver mode: the page behaves like for a visitor. Trying to edit (double click, or clicking
  // something that isn't a link/button/trigger) reminds that you're in Ver.
  let lastPoke = 0;
  const poke = (strong: boolean) => {
    const now = Date.now();
    if (!strong && now - lastPoke < 2500) return;
    lastPoke = now;
    post({ type: 'PREVIEW_POKE', strong });
  };
  window.addEventListener('dblclick', () => mode === 'preview' && poke(true), true);
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (mode !== 'preview') return;
      const t = e.target as Element;
      if (t?.closest?.(`a,button,input,select,textarea,label,summary,[role=button],[${TG_ATTR}],[onclick]`)) return;
      poke(false);
    },
    true
  );

  on('dblclick', (e: MouseEvent) => {
    if (mode !== 'edit' || fromOverlay(e) || inEditing(e)) return;
    swallow(e);
    let el = selected;
    if (!el || !(kindOf(el) === 'text' || kindOf(el) === 'button')) {
      let t: Element | null = e.target as Element;
      while (t && t !== document.body && !(kindOf(t) === 'text' || kindOf(t) === 'button')) t = t.parentElement;
      if (t && t !== document.body && isEditable(t)) el = t as HTMLElement;
    }
    if (el && (kindOf(el) === 'text' || kindOf(el) === 'button')) {
      select(el);
      startEditing(el, e.clientX, e.clientY);
    } else if (selected && kindOf(selected) === 'section') {
      // double-click on a section's background: swap it for a ready-made one
      post({ type: 'OPEN_LIBRARY', mode: 'replace' });
    }
  });

  document.addEventListener(
    'paste',
    (e) => {
      if (!editing) return;
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') || '';
      document.execCommand('insertText', false, text);
    },
    true
  );

  document.addEventListener('focusout', (e) => {
    if (editing && e.target === editing) stopEditing();
  });

  // ── Keyboard ──
  document.addEventListener(
    'keydown',
    (e) => {
      if (mode !== 'edit') return;
      const meta = e.metaKey || e.ctrlKey;
      if (editing) {
        if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && kindOf(editing) !== 'container')) {
          e.preventDefault();
          stopEditing();
        }
        return;
      }
      const run = (msg: ToCanvas) => {
        e.preventDefault();
        handle(msg);
      };
      if (meta && e.key.toLowerCase() === 'z') return run({ type: e.shiftKey ? 'REDO' : 'UNDO' });
      if (meta && e.key.toLowerCase() === 'y') return run({ type: 'REDO' });
      if (meta && e.key.toLowerCase() === 'd') return run({ type: 'DUPLICATE' });
      if (meta && e.shiftKey && e.code === 'KeyC') return run({ type: 'COPY_FX' });
      if (meta && e.shiftKey && e.code === 'KeyV') return run({ type: 'PASTE_FX' });
      if (meta && e.shiftKey && e.code === 'KeyL') return run({ type: 'TOGGLE_LOCK' });
      if (meta && !e.altKey && !e.shiftKey && e.code === 'KeyC') return run({ type: 'COPY' });
      if (meta && !e.altKey && !e.shiftKey && e.code === 'KeyX') return run({ type: 'CUT' });
      if (meta && !e.altKey && !e.shiftKey && e.code === 'KeyV') return run({ type: 'PASTE' });
      if (meta && !e.altKey && e.code === 'KeyA') return run({ type: 'SELECT_ALL' });
      if (meta && e.altKey && e.code === 'KeyC') return run({ type: 'COPY_STYLE' });
      if (meta && e.altKey && e.code === 'KeyV') return run({ type: 'PASTE_STYLE' });
      if (meta && e.key.toLowerCase() === 's') {
        e.preventDefault();
        post({ type: 'KEY', key: 's', meta: true, shift: e.shiftKey });
        return;
      }
      if (e.key === 'Escape') return run({ type: 'SELECT_PARENT' });
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) return run({ type: 'DELETE' });
      const movable = group.filter((g) => g.isConnected && g !== document.body && !isLocked(g));
      if (movable.length && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        grouped(() =>
          movable.forEach((el) => {
            const t = getComputedStyle(el).translate;
            const [x, y] = t && t !== 'none' ? t.split(/\s+/).map((v) => parseFloat(v) || 0) : [0, 0];
            const nx = x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0);
            const ny = (y || 0) + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
            styleCommit(el, { translate: nx || ny ? `${nx}px ${ny}px` : '' });
          })
        );
        emitSelection();
      }
    },
    true
  );

  // ── Serialize the clean page for saving ──
  const serialize = (runtime: string): string => {
    stopEditing();
    const wasRunning = fx.running;
    fx.stop();
    const clone = onBase(() => document.documentElement.cloneNode(true) as HTMLElement);
    if (wasRunning) fx.start();
    clone.querySelectorAll('[data-pcfx-rt], script[data-pcfx-runtime]').forEach((n) => n.remove());
    if (clone.querySelector(`[${MOTION_ATTR}], [${EFFECT_ATTR}], [${ST_ATTR}], [${TG_ATTR}]`) && runtime) {
      const sc = document.createElement('script');
      sc.setAttribute('data-pcfx-runtime', '');
      sc.textContent = runtime.replace(/<\/script/gi, '<\\/script');
      (clone.querySelector('body') || clone).appendChild(sc);
    }
    clone.querySelectorAll(`[${INTERNAL_ATTR}]`).forEach((n) => n.remove());
    clone.querySelectorAll('script[src*="__pc_canvas"], script[src*="__editor_bridge"]').forEach((n) => n.remove());
    [clone, ...Array.from(clone.querySelectorAll('*'))].forEach((n) => {
      Array.from(n.attributes).forEach((a) => {
        if (a.name.startsWith('data-pc-') || (a.name === 'contenteditable' && n.getAttribute('data-pc-editing'))) n.removeAttribute(a.name);
      });
    });
    clone.classList.remove('pc-edit');
    if (!clone.getAttribute('class')) clone.removeAttribute('class');
    const doctype = document.doctype ? `<!DOCTYPE ${document.doctype.name}>` : '<!doctype html>';
    return `${doctype}\n${clone.outerHTML}\n`;
  };

  // ── Messages from the editor ──
  function handle(m: ToCanvas) {
    switch (m.type) {
      case 'HELLO':
        ready();
        break;
      case 'SET_MODE': {
        mode = m.mode;
        stopEditing();
        setOverlayVisible(mode === 'edit');
        if (mode === 'preview') {
          restoreAll(); // Ver = like a visitor: starts in the normal state (or what they chose)
          fx.start();
        } else {
          fx.stop();
          if (editState) applyStates([editState]);
        }
        if (mode === 'preview') setHovered(null);
        break;
      }
      case 'SELECT': {
        const el = byId(m.id);
        if (m.add && el) toggleInSelection(el);
        else select(el);
        if (!m.add) selected?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        break;
      }
      case 'SELECT_ALL': {
        // everything free inside the selected section (or next to the selected thing)
        const base = selected && selected !== document.body ? (isLocked(selected) ? selected : selected.parentElement) : null;
        let objs = freeObjects(base || document.body);
        if (!base) {
          const vh = window.innerHeight;
          objs = objs.filter(({ r }) => r.bottom > 0 && r.top < vh);
        }
        if (objs.length) selectMany(objs.map((o) => o.el));
        break;
      }
      case 'TOGGLE_LOCK': {
        const els = m.id ? [byId(m.id)].filter(Boolean) as HTMLElement[] : group.filter((g) => g.isConnected && g !== document.body);
        if (!els.length) break;
        // the cadeado locks the element AND everything inside it; clicking again frees it
        const lock = els.some((el) => !lockedByHand(el));
        const blockedBy = !lock ? els.map((el) => lockedByHand(el)).find((by) => by && !els.includes(by as HTMLElement)) : null;
        if (blockedBy) {
          post({ type: 'TOAST', message: `Está travado porque “${nameOf(blockedBy)}” está travado. Destrave ele.` });
          break;
        }
        grouped(() => els.forEach((el) => attrSet(el, LOCK_ATTR, lock ? '1' : null)));
        post({
          type: 'TOAST',
          message: lock
            ? 'Travado com tudo o que está dentro. Arrastar em cima faz a seleção.'
            : kindOf(els[0]) === 'section'
              ? 'Destravado: o que está dentro da seção volta a mexer (o fundo continua parado).'
              : 'Destravado: agora dá para arrastar.',
        });
        emitSelection();
        emitTree();
        break;
      }
      case 'ALIGN':
        align(group.filter((g) => g.isConnected), m.how);
        emitSelection();
        break;
      case 'COPY':
      case 'CUT': {
        const els = group.filter((g) => g.isConnected && g !== document.body);
        const n = onBase(() => copyElements(els));
        if (!n) break;
        if (m.type === 'CUT') {
          let next: HTMLElement | null = null;
          grouped(() => els.forEach((el) => (next = deleteElement(el))));
          select(next);
          emitTree();
        }
        post({ type: 'TOAST', message: `${n === 1 ? 'Copiado' : `${n} itens copiados`}. ⌘V cola aqui ou em outra página.` });
        break;
      }
      case 'PASTE': {
        const nodes = pasteElements(selected);
        if (!nodes.length) {
          post({ type: 'TOAST', message: 'Nada copiado ainda. Selecione algo e aperte ⌘C.' });
          break;
        }
        selectMany(nodes);
        setTimeout(() => nodes[0]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 30);
        emitTree();
        break;
      }
      case 'PACK': {
        const live = group.filter((g) => g.isConnected && g !== document.body);
        if (m.what === 'fx') {
          if (!selected || selected === document.body) {
            post({ type: 'PACKED', item: null, reason: 'Selecione um elemento.' });
            break;
          }
          post({ type: 'PACKED', item: { name: `Estilo de ${nameFor([selected])}`, kind: 'fx', fx: fxPreset(selected) } });
          break;
        }
        const els = m.what === 'section' ? [topSectionOf(selected) || selected].filter(Boolean) as HTMLElement[] : live;
        if (!els.length) {
          post({ type: 'PACKED', item: null, reason: 'Selecione algo na página primeiro.' });
          break;
        }
        try {
          post({ type: 'PACKED', item: { name: nameFor(els), kind: kindFor(els), html: onBase(() => packElements(els, bake)) } });
        } catch (err) {
          diag('pack-failed', { message: String(err) });
          post({ type: 'PACKED', item: null, reason: 'Não consegui empacotar isso.' });
        }
        break;
      }
      case 'INSERT_ITEM': {
        const nodes = placeHtml(m.html, selected, m.asSection);
        if (!nodes.length) break;
        selectMany(nodes);
        setTimeout(() => nodes[0].scrollIntoView({ behavior: 'smooth', block: m.asSection ? 'start' : 'center' }), 40);
        emitTree();
        break;
      }
      case 'APPLY_FX_PRESET': {
        const ids = selIds();
        const n = applyFxPreset(group.filter((g) => g.isConnected), m.fx);
        post({ type: 'TOAST', message: n ? `Estilo + efeitos aplicados em ${n === 1 ? '1 elemento' : `${n} elementos`}. ⌘Z desfaz.` : 'Selecione na página onde aplicar.' });
        if (n) {
          reselectMany(ids);
          ids.forEach((i) => byId(i) && fx.play(byId(i)!));
        }
        break;
      }
      case 'REPLACE_ICON': {
        // keeps size, colour and position: only the drawing changes (all selected icons)
        const ids = targets(m.id).filter((e) => e instanceof SVGSVGElement).map(idOf);
        if (!ids.length) break;
        if (editState) {
          const attrs: Record<string, string | null> =
            m.mode === 'fill'
              ? { viewBox: m.viewBox, fill: 'currentColor', stroke: null, 'stroke-width': null, 'stroke-linecap': null, 'stroke-linejoin': null }
              : { viewBox: m.viewBox, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
          grouped(() => ids.forEach((i) => byId(i) && writeState(byId(i)!, (ov) => ((ov.h = m.inner), (ov.a = { ...(ov.a || {}), ...attrs })))));
          reselectMany(ids);
          break;
        }
        grouped(() =>
          ids.forEach((i) => {
            const svg = byId(i);
            if (!svg?.parentElement) return;
            domChange(svg.parentElement, () => {
              svg.innerHTML = m.inner;
              svg.setAttribute('viewBox', m.viewBox);
              if (m.mode === 'fill') {
                svg.setAttribute('fill', 'currentColor');
                ['stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].forEach((a) => svg.removeAttribute(a));
              } else {
                svg.setAttribute('fill', 'none');
                svg.setAttribute('stroke', 'currentColor');
                if (!svg.getAttribute('stroke-width')) svg.setAttribute('stroke-width', '2');
                svg.setAttribute('stroke-linecap', 'round');
                svg.setAttribute('stroke-linejoin', 'round');
              }
            });
          })
        );
        reselectMany(ids);
        emitTree();
        break;
      }
      case 'EDIT_STATE': {
        stopEditing();
        editState = m.state;
        applyStates(editState ? [editState] : []);
        emitStates();
        emitSelection();
        break;
      }
      case 'SET_TRIGGER': {
        const el = byId(m.id);
        if (!el) break;
        attrSet(el, TG_ATTR, m.cfg ? JSON.stringify(m.cfg) : null);
        emitSelection();
        emitStates();
        break;
      }
      case 'CLEAR_STATE': {
        const els = m.id ? [byId(m.id)].filter(Boolean) as HTMLElement[] : Array.from(document.querySelectorAll<HTMLElement>(`[${ST_ATTR}], [${TG_ATTR}]`));
        const was = activeStates();
        restoreAll();
        grouped(() =>
          els.forEach((el) => {
            const map = readSt(el);
            if (map[m.state]) {
              delete map[m.state];
              attrSet(el, ST_ATTR, Object.keys(map).length ? JSON.stringify(map) : null);
            }
            if (!m.id && readTg(el)?.st === m.state) attrSet(el, TG_ATTR, null);
          })
        );
        if (!m.id && editState === m.state) editState = null;
        applyStates(editState ? [editState] : was.filter((s) => s !== m.state || !!m.id));
        emitStates();
        emitSelection();
        break;
      }
      case 'AUTO_DARK': {
        // a dark version of every colour on the page, kept per element (then fine-tune by hand)
        const st = m.state;
        restoreAll();
        const els = [document.body, ...Array.from(document.body.querySelectorAll<HTMLElement>('*'))].filter(
          (el) => isEditable(el) && !(el instanceof SVGElement && !(el instanceof SVGSVGElement)) && !el.closest('[data-pcfx-rt]')
        );
        const plan: [HTMLElement, Record<string, string>][] = [];
        const onAccent = new Set<Element>(); // buttons/badges keep their colour, and the text on them too
        for (const el of els) {
          const cs = getComputedStyle(el);
          if (isAccent(cs.backgroundColor) || (el.parentElement && onAccent.has(el.parentElement))) {
            onAccent.add(el);
            continue;
          }
          const pcs = el.parentElement ? getComputedStyle(el.parentElement) : null;
          const s: Record<string, string> = {};
          const bg = invertColor(cs.backgroundColor, 'bg');
          if (bg) s['background-color'] = bg;
          else if (el === document.body) s['background-color'] = 'hsl(220 14% 7%)';
          if (el === document.body || !pcs || cs.color !== pcs.color) {
            const fg = invertColor(cs.color, 'fg');
            if (fg) s.color = fg;
          }
          if (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0) {
            const ln = invertColor(cs.borderTopColor, 'line');
            if (ln) s['border-color'] = ln;
          }
          if (Object.keys(s).length) plan.push([el, s]);
        }
        grouped(() =>
          plan.forEach(([el, s]) => {
            const map = readSt(el);
            map[st] = { ...(map[st] || {}), s: { ...(map[st]?.s || {}), ...s } };
            attrSet(el, ST_ATTR, JSON.stringify(map));
          })
        );
        editState = st;
        applyStates([st]);
        post({ type: 'TOAST', message: `Modo “${st}” gerado em ${plan.length} elementos. Ajuste o que quiser: você está editando ele agora.` });
        emitStates();
        emitSelection();
        break;
      }
      case 'INSERT_THEME_TOGGLE': {
        // a sun icon in the header; in the dark state it becomes a moon; click = circle transition
        const st = m.state;
        const SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>';
        const MOON = '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>';
        const host = (document.querySelector('header nav, nav, header') as HTMLElement | null) || null;
        const was = activeStates();
        restoreAll();
        const wrap = document.createElement('div');
        wrap.innerHTML = `<button type="button" aria-label="Trocar claro/escuro" style="all:unset;display:inline-grid;place-items:center;width:40px;height:40px;border-radius:999px;cursor:pointer;color:inherit"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SUN}</svg></button>`;
        const btn = wrap.firstElementChild as HTMLElement;
        btn.setAttribute(TG_ATTR, JSON.stringify({ st, do: 'toggle', fx: 'circle', ms: 750, remember: true, system: true }));
        (btn.firstElementChild as Element).setAttribute(ST_ATTR, JSON.stringify({ [st]: { h: MOON } }));
        const parent = host || document.body;
        grouped(() => domChange(parent, () => (host ? parent.appendChild(btn) : parent.insertBefore(btn, parent.firstChild))));
        applyStates(was);
        const live = byId(idOf(btn)) || btn;
        select(live);
        setTimeout(() => live.scrollIntoView({ behavior: 'smooth', block: 'center' }), 40);
        post({ type: 'TOAST', message: 'Botão sol/lua colocado. No Ver, clique nele para testar.' });
        emitTree();
        emitStates();
        break;
      }
      case 'COPY_FX': {
        if (!selected || selected === document.body) break;
        const what = fxSummary(copyFx(selected));
        post({ type: 'TOAST', message: what ? `Copiado: ${what}. Selecione outros e cole (⌘⇧V).` : 'Este elemento não tem efeito, movimento nem recorte para copiar.' });
        break;
      }
      case 'PASTE_FX': {
        const ids = selIds();
        const n = pasteFx(group.filter((g) => g.isConnected));
        post({ type: 'TOAST', message: n ? `Efeito colado em ${n === 1 ? '1 elemento' : `${n} elementos`}. ⌘Z desfaz.` : 'Nenhum efeito copiado ainda (⌘⇧C num elemento com efeito).' });
        if (n) {
          reselectMany(ids);
          ids.forEach((i) => {
            const el = byId(i);
            if (el && mode === 'edit') fx.play(el);
          });
        }
        break;
      }
      case 'HOVER':
        setHovered(byId(m.id));
        break;
      case 'SELECT_PARENT': {
        if (!selected || selected === document.body) break;
        let p = selected.parentElement;
        while (p && p !== document.body && !isEditable(p)) p = p.parentElement;
        select((p as HTMLElement | null) || document.body);
        break;
      }
      case 'SET_STYLE': {
        const els = targets(m.id);
        if (!els.length) break;
        if (editState) {
          if (m.phase === 'preview') els.forEach((el) => Object.entries(m.styles).forEach(([k, v]) => overrideStyle(el, k, v)));
          else
            grouped(() =>
              els.forEach((el) =>
                writeState(el, (ov) => {
                  ov.s = { ...(ov.s || {}) };
                  for (const [k, v] of Object.entries(m.styles)) v ? (ov.s[k] = v) : delete ov.s[k];
                })
              )
            );
          emitSelection();
          break;
        }
        if (m.phase === 'preview') els.forEach((el) => stylePreview(el, m.styles));
        else grouped(() => els.forEach((el) => styleCommit(el, m.styles)));
        emitSelection();
        break;
      }
      case 'SET_CSS_TEXT': {
        const el = byId(m.id);
        if (!el) break;
        const probe = document.createElement('div');
        probe.style.cssText = m.cssText;
        const props = new Set([...Array.from(el.style), ...Array.from(probe.style)]);
        styleBegin(el, [...props]);
        el.style.cssText = m.cssText;
        styleCommit(el);
        emitSelection();
        break;
      }
      case 'SET_ATTR': {
        const el = byId(m.id);
        if (!el || !el.parentElement) break;
        if (editState && !['id', 'class', 'style'].includes(m.name)) {
          writeState(el, (ov) => (ov.a = { ...(ov.a || {}), [m.name]: m.value }));
          emitSelection();
          break;
        }
        domChange(el.parentElement, () => (m.value === null ? el.removeAttribute(m.name) : el.setAttribute(m.name, m.value)));
        select(byId(m.id));
        emitTree();
        break;
      }
      case 'SET_TOKEN': {
        if (m.phase === 'preview') tokenPreview(m.name, m.value);
        else {
          tokenCommit(m.name, m.value);
          post({ type: 'TOKENS', tokens: scanTokens() });
        }
        emitSelection();
        break;
      }
      case 'SLOP_SCAN':
        post({ type: 'SLOP_REPORT', findings: slopScan() });
        break;
      case 'SLOP_FIX': {
        const before = slopScan().reduce((n, f) => n + f.count, 0);
        slopFix(m.rules, m.id);
        // let the page's own transitions finish before looking again
        setTimeout(() => {
          const findings = slopScan();
          post({ type: 'SLOP_REPORT', findings, fixed: Math.max(0, before - findings.reduce((n, f) => n + f.count, 0)) });
          post({ type: 'TOKENS', tokens: scanTokens() });
          emitSelection();
        }, 450);
        break;
      }
      case 'APPLY_THEME': {
        const changed = applyTheme(m);
        if (m.phase === 'commit') {
          post({ type: 'TOKENS', tokens: scanTokens() });
          post({ type: 'THEME_RESULT', changed });
        }
        emitSelection();
        break;
      }
      case 'ENSURE_FONT': {
        const fam = m.family.trim();
        if (!fam || /^(system-ui|sans-serif|serif|monospace|inherit|-apple-system)/i.test(fam)) break;
        const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fam).replace(/%20/g, '+')}:wght@300;400;500;600;700;800&display=swap`;
        if (!document.querySelector(`link[href="${href}"]`)) {
          const l = document.createElement('link');
          l.rel = 'stylesheet';
          l.href = href;
          document.head.appendChild(l);
        }
        break;
      }
      case 'SET_CLIP': {
        const ids = targets(m.id).map(idOf);
        if (!ids.length) break;
        const run = () => ids.forEach((i) => byId(i) && applyClip(byId(i)!, m.clip, m.fade, m.phase, m.scope));
        if (m.phase === 'commit') grouped(run);
        else run();
        if (ids.length > 1) reselectMany(group.map(idOf).filter((i) => byId(i)));
        emitSelection();
        break;
      }
      case 'SET_EDGE': {
        const el = byId(m.id);
        if (!el) break;
        applyEdge(el, m.edge, m.cfg, m.phase);
        emitSelection();
        if (m.phase === 'commit') emitTree();
        break;
      }
      case 'SET_BLEND': {
        // 1 seção: com a de baixo. Várias: cada uma com a seguinte que também está selecionada (ou a de baixo).
        const els = m.ids.map(byId).filter((e): e is HTMLElement => !!e);
        els.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        const tops = els.length > 1 ? els.slice(0, -1) : els;
        let ok = 0;
        const run = () => tops.forEach((a) => applyBlend(a, m.cfg, m.phase) && ok++);
        if (m.phase === 'commit' && tops.length > 1) grouped(run);
        else run();
        if (!ok && m.phase === 'commit') post({ type: 'TOAST', message: 'Não tem seção embaixo desta para fazer o degradê.' });
        if (els.length > 1) reselectMany(els.map(idOf));
        emitSelection();
        if (m.phase === 'commit') emitTree();
        break;
      }
      case 'INSERT_SHAPE': {
        const node = insertShape(m.shape, selected, accentColor());
        select(node);
        emitTree();
        break;
      }
      case 'INSERT': {
        const el = insertElement(m.item, selected);
        select(el);
        setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 30);
        emitTree();
        break;
      }
      case 'DELETE': {
        const els = group.filter((g) => g.isConnected && g !== document.body);
        if (!els.length) break;
        let next: HTMLElement | null = null;
        grouped(() => els.forEach((el) => el.isConnected && (next = deleteElement(el))));
        select(next);
        emitTree();
        break;
      }
      case 'DUPLICATE': {
        const els = group.filter((g) => g.isConnected && g !== document.body);
        if (!els.length) break;
        const copies: HTMLElement[] = [];
        grouped(() => els.forEach((el) => {
          const c = duplicateElement(el);
          if (c) copies.push(c);
        }));
        const live = copies.map((c) => byId(idOf(c)) || c).filter((c) => c.isConnected);
        selectMany(live);
        emitTree();
        break;
      }
      case 'MOVE': {
        if (selected && moveElement(selected, m.dir)) {
          select(byId(idOf(selected)));
          emitTree();
        }
        break;
      }
      case 'TOGGLE_HIDDEN': {
        const el = byId(m.id);
        if (el && editState) {
          // hide/show only in this state
          writeState(el, (ov) => {
            ov.s = { ...(ov.s || {}) };
            if (ov.s.display === 'none') delete ov.s.display;
            else ov.s.display = 'none';
          });
          emitSelection();
          break;
        }
        if (el) toggleHidden(el);
        emitTree();
        emitSelection();
        break;
      }
      case 'COPY_STYLE':
        if (selected) {
          copyStyle(selected);
          post({ type: 'TOAST', message: 'Estilo copiado. Selecione outro elemento e cole (⌘⌥V).' });
        }
        break;
      case 'PASTE_STYLE':
        if (selected && pasteStyle(selected)) emitSelection();
        break;
      case 'UNDO':
      case 'REDO': {
        stopEditing();
        const keep = selected ? idOf(selected) : null;
        const keepAll = selIds();
        if (editState) restoreAll();
        const touched = m.type === 'UNDO' ? undo() : redo();
        if (editState) applyStates([editState]);
        emitStates();
        if (keepAll.length > 1 && keepAll.every((i) => byId(i))) {
          reselectMany(keepAll);
          emitTree();
        } else reselect(keep || touched);
        post({ type: 'TOKENS', tokens: scanTokens() });
        break;
      }
      case 'EXPORT':
        fxSource.then((rt) => {
          post({ type: 'EXPORT_RESULT', requestId: m.requestId, html: serialize(rt) });
          if (m.requestId === 'save') markClean();
        });
        break;
      case 'SET_EFFECTS': {
        const els = targets(m.id);
        if (!els.length) break;
        grouped(() => els.forEach((el) => attrSet(el, EFFECT_ATTR, m.effects.length ? JSON.stringify(m.effects) : null)));
        emitSelection();
        break;
      }
      case 'SET_MOTION': {
        const els = targets(m.id);
        if (!els.length) break;
        grouped(() => els.forEach((el) => attrSet(el, MOTION_ATTR, isEmptyMotion(m.motion) ? null : JSON.stringify(m.motion))));
        emitSelection();
        break;
      }
      case 'GET_LOOK': {
        const l = pageBlockLook();
        const top = topSectionOf(selected);
        post({
          type: 'LOOK',
          ...l,
          sectionSelected: !!top,
          sectionCat: detectSectionCat(top),
          sectionName: top ? labelOf(top) : '',
          pageCss: pageCssText(),
        });
        break;
      }
      case 'INSERT_SECTION': {
        const node = insertSectionHtml(m.html, selected, m.mode);
        select(node);
        setTimeout(() => node.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
        emitTree();
        break;
      }
      case 'PREVIEW_SECTION': {
        const node = previewSection(m.html, selected, m.mode);
        setSelected(null);
        setHovered(null);
        setTimeout(() => node.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
        break;
      }
      case 'PREVIEW_END': {
        const node = endPreview(m.commit);
        select(node);
        node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        emitTree();
        break;
      }
      case 'EXPORT_SECTION': {
        const top = topSectionOf(selected) || selected;
        if (!top) break;
        const clone = top.cloneNode(true) as HTMLElement;
        [clone, ...Array.from(clone.querySelectorAll('*'))].forEach((n) =>
          Array.from(n.attributes).forEach((a) => a.name.startsWith('data-pc-') && n.removeAttribute(a.name))
        );
        clone.querySelectorAll('[data-pcfx-rt]').forEach((n) => n.remove());
        post({ type: 'SECTION_HTML', html: clone.outerHTML, name: labelOf(top) });
        break;
      }
      case 'REPLAY': {
        // like a visitor reloading: back to the top, every effect from zero
        fx.stop();
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        requestAnimationFrame(() => requestAnimationFrame(() => mode === 'preview' && fx.start()));
        break;
      }
      case 'PLAY_MOTION': {
        targets(m.id).forEach((el) => fx.play(el));
        break;
      }
      case 'GET_SCROLL':
        post({ type: 'SCROLL', y: window.scrollY });
        break;
      case 'SET_SCROLL':
        window.scrollTo(0, m.y);
        break;
      case 'REQUEST_SWAP':
        if (selected && selected !== document.body) post({ type: 'SWAP_REQUEST', payload: buildSwapRequest(selected) });
        break;
      case 'APPLY_AI_SWAP': {
        const r = applyAiSwap(m.id, m.token, m.selector, m.html);
        if (r.el) {
          select(r.el);
          setTimeout(() => r.el?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 40);
          emitTree();
        }
        post({ type: 'AI_SWAP_RESULT', id: m.id, ok: !!r.el, reason: r.reason });
        break;
      }
      case 'DISCARD_AI_SWAP':
        select(discardAiSwap(m.id));
        emitTree();
        break;
      case 'ACCEPT_AI_SWAP':
        acceptAiSwap(m.id);
        break;
    }
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin) return;
    const d = e.data;
    if (!d || d.source !== EDITOR_SOURCE || !d.msg) return;
    handle(d.msg as ToCanvas);
  });

  const editorCss = document.createElement('style');
  editorCss.setAttribute(INTERNAL_ATTR, 'true');
  editorCss.textContent = `[data-pc-editing]{outline:2px solid #f59e0b!important;outline-offset:2px;cursor:text}
  html.pc-edit *{cursor:default}
  html.pc-edit [data-pc-editing]{cursor:text}
  html.pc-edit [data-pcfx="shape"]{pointer-events:auto!important}`;
  document.head.appendChild(editorCss);
  document.documentElement.classList.add('pc-edit');

  mountOverlay({
    onLive: emitSelection,
    onCommit: emitSelection,
    toolbar: (a) => {
      if (a === 'parent') handle({ type: 'SELECT_PARENT' });
      if (a === 'lock') handle({ type: 'TOGGLE_LOCK' });
      if (a === 'duplicate') handle({ type: 'DUPLICATE' });
      if (a === 'delete') handle({ type: 'DELETE' });
      if (a === 'ai') handle({ type: 'REQUEST_SWAP' });
      if (a === 'swap') {
        const top = topSectionOf(selected);
        if (top) select(top);
        post({ type: 'OPEN_LIBRARY', mode: 'replace' });
      }
    },
  });

  // Connect as soon as the DOM exists — never wait for slow images/fonts (window.load).
  function ready() {
    try {
      post({ type: 'READY', tree: buildTree(), tokens: scanTokens() });
      emitStates();
    } catch (err) {
      diag('ready-failed', { message: String(err) });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
  // layout/fonts can change labels after load: refresh the tree once more
  window.addEventListener('load', () => post({ type: 'TREE', tree: buildTree() }), { once: true });
}
