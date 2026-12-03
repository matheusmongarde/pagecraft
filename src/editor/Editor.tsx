// PageCraft editor shell: top bar · left (layers/add/site) · canvas · right inspector.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Eye, FolderOpen, Laptop, MousePointer2, PanelLeft, PanelRight, Redo2, RefreshCw, RotateCcw, Save, Smartphone, Sparkles, Tablet, Undo2, Wand2 } from 'lucide-react';
import { CANVAS_SOURCE, EDITOR_SOURCE, type ElementInfo, type FromCanvas, type PageToken, type SlopFinding, type ToCanvas, type TreeNode } from '../shared/protocol';
import { AiModal, AiReviewBar, ENGINE_LABEL, QUALITY_LABEL, useAi } from './ai';
import type { Apply, Swatch } from './fields';
import { Inspector } from './inspector/Inspector';
import { EdgeToggle } from './EdgeToggle';
import { Library, PreviewBar, type LibLook, type LibOption } from './Library';
import { MyGallery, type GalleryItem } from './MyGallery';
import { Pedagio } from './Pedagio';
import { UpdateBadge } from './Update';
import { DarkModeCard, StateBanner, StatesMenu, TriggerPanel } from './States';
import { LeftPanel, type LeftTab } from './LeftPanel';
import { SlopPanel } from './Slop';
import { diag, getWorkspace, post, saveFile, setWorkspace, type WorkspaceInfo } from './server';

type Viewport = 'desktop' | 'tablet' | 'mobile';
const VIEWPORT_W: Record<Viewport, number | null> = { desktop: null, tablet: 820, mobile: 390 };

export default function Editor() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const readyRef = useRef(false);
  const queue = useRef<ToCanvas[]>([]);
  const pendingScroll = useRef<number | null>(null);

  const [ws, setWs] = useState<WorkspaceInfo | null>(null);
  const [file, setFile] = useState<string>(() => new URLSearchParams(location.search).get('file') || '');
  const [frameKey, setFrameKey] = useState(0);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [info, setInfo] = useState<ElementInfo | null>(null);
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [tokens, setTokens] = useState<PageToken[]>([]);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false, dirty: false });
  const [leftTab, setLeftTab] = useState<LeftTab>('layers');
  const [toastMsg, setToastMsg] = useState('');
  const [diskChanged, setDiskChanged] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderText, setFolderText] = useState('');
  const toastTimer = useRef<number>(0);
  const visitWin = useRef<Window | null>(null);
  const [libMode, setLibMode] = useState<'after' | 'replace' | null>(null); // null = closed
  const [libLook, setLibLook] = useState<LibLook | null>(null);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [stList, setStList] = useState<string[]>([]);
  const [stEditing, setStEditing] = useState<string | null>(null);
  const [viewPoke, setViewPoke] = useState(0);
  const [pv, setPv] = useState<{ options: LibOption[]; index: number; mode: 'after' | 'replace' } | null>(null);
  const loadGallery = useCallback(() => {
    fetch('/api/library')
      .then((r) => r.json())
      .then((d) => setGallery(Array.isArray(d.blocks) ? d.blocks : []))
      .catch(() => {});
  }, []);
  useEffect(() => loadGallery(), [loadGallery]);

  const [connectIssue, setConnectIssue] = useState(false);
  const firstSelected = useRef(true);
  const readyAt = useRef(0);
  const lsGet = (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const [leftOpen, setLeftOpen] = useState(() => lsGet('pc-left') !== '0');
  const [rightOpen, setRightOpen] = useState(() => lsGet('pc-right') !== '0');
  const [slop, setSlop] = useState<{ findings: SlopFinding[] | null; busy: boolean } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem('pc-left', leftOpen ? '1' : '0');
      localStorage.setItem('pc-right', rightOpen ? '1' : '0');
    } catch {}
  }, [leftOpen, rightOpen]);

  // Diagnostics: what happens in the user's real browser lands in data/client.log
  useEffect(() => {
    diag('boot', { ua: navigator.userAgent, w: innerWidth, h: innerHeight });
    const onErr = (e: ErrorEvent) => diag('error', { message: String(e.message || e.error), file: e.filename, line: e.lineno });
    const onRej = (e: PromiseRejectionEvent) => diag('rejection', { message: String(e.reason) });
    window.addEventListener('error', onErr);
    window.addEventListener('unhandledrejection', onRej);
    return () => {
      window.removeEventListener('error', onErr);
      window.removeEventListener('unhandledrejection', onRej);
    };
  }, []);

  const toast = useCallback((m: string) => {
    setToastMsg(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(''), 3200);
  }, []);

  const send = useCallback((msg: ToCanvas) => {
    if (!readyRef.current) {
      queue.current.push(msg);
      return;
    }
    iframeRef.current?.contentWindow?.postMessage({ source: EDITOR_SOURCE, msg }, '*');
  }, []);

  const ai = useAi(send, file, toast);
  const openLibrary = useCallback(
    (mode: 'after' | 'replace' = 'after') => {
      setLibLook(null);
      setLibMode(mode);
      loadGallery();
      send({ type: 'GET_LOOK' });
    },
    [send, loadGallery]
  );
  const openLibraryRef = useRef(openLibrary);
  openLibraryRef.current = openLibrary;

  // Previewing a section in the page: ‹ › flip, Aprovar keeps it, Cancelar restores
  const showPreview = useCallback(
    (options: LibOption[], index: number) => {
      const mode = libModeRef.current || 'after';
      setLibMode(null);
      setPv({ options, index, mode });
      send({ type: 'PREVIEW_SECTION', html: options[index].html, mode });
    },
    [send]
  );
  const movePreview = useCallback(
    (dir: -1 | 1) =>
      setPv((p) => {
        if (!p) return p;
        const index = (p.index + dir + p.options.length) % p.options.length;
        send({ type: 'PREVIEW_SECTION', html: p.options[index].html, mode: p.mode });
        return { ...p, index };
      }),
    [send]
  );
  const endPreview = useCallback(
    (commit: boolean, reopen = false) => {
      send({ type: 'PREVIEW_END', commit });
      const mode = pv?.mode || 'after';
      setPv(null);
      if (commit) toast(mode === 'replace' ? 'Seção trocada. ⌘Z desfaz.' : 'Seção inserida. Clique duas vezes nos textos para editar.');
      if (reopen) setTimeout(() => openLibrary(mode), 80);
    },
    [send, pv, toast, openLibrary]
  );
  const aiRef = useRef(ai);
  aiRef.current = ai;

  // ── Workspace ──
  const loadWs = useCallback(async () => {
    const w = await getWorkspace();
    setWs(w);
    setFolderText(w.workspaceDir);
    setFile((f) => (w.files.some((x) => x.name === f) ? f : w.files[0]?.name || ''));
  }, []);
  useEffect(() => {
    loadWs();
  }, [loadWs]);
  useEffect(() => {
    readyRef.current = false;
    setTree(null);
    setInfo(null);
    if (!file) return;
    const u = new URL(location.href);
    u.searchParams.set('file', file);
    history.replaceState(null, '', u);
  }, [file]);

  const reloadFrame = useCallback(() => {
    readyRef.current = false;
    send({ type: 'GET_SCROLL' });
    setTimeout(() => {
      readyRef.current = false;
      setFrameKey((k) => k + 1);
    }, 60);
  }, [send]);

  // ── Handshake: keep saying HELLO until the page's canvas answers READY ──
  useEffect(() => {
    if (!file) return;
    setConnectIssue(false);
    readyAt.current = performance.now();
    let tries = 0;
    const iv = window.setInterval(() => {
      if (readyRef.current) return window.clearInterval(iv);
      tries++;
      iframeRef.current?.contentWindow?.postMessage({ source: EDITOR_SOURCE, msg: { type: 'HELLO' } }, '*');
      if (tries === 12) {
        setConnectIssue(true);
        diag('no-ready', { file, src: iframeRef.current?.src });
      }
    }, 700);
    return () => window.clearInterval(iv);
  }, [file, frameKey]);

  // ── Live reload when the file changes on disk (agent writing the page) ──
  const libModeRef = useRef(libMode);
  libModeRef.current = libMode;
  const loadGalleryRef = useRef(loadGallery);
  loadGalleryRef.current = loadGallery;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const histRef = useRef(hist);
  histRef.current = hist;
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.addEventListener('file-changed', (e) => {
      try {
        const d = JSON.parse((e as MessageEvent).data);
        loadWs();
        if (d.filename === file || /\.(css|js|png|jpe?g|svg|webp)$/i.test(d.filename)) {
          if (histRef.current.dirty) setDiskChanged(true);
          else reloadFrame();
        }
      } catch {}
    });
    return () => es.close();
  }, [file, loadWs, reloadFrame]);

  // ── Messages from the canvas ──
  useEffect(() => {
    const onMsg = async (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data;
      if (!d || d.source !== CANVAS_SOURCE || !d.msg) return;
      if (e.source !== iframeRef.current?.contentWindow) return;
      const m = d.msg as FromCanvas;
      switch (m.type) {
        case 'READY': {
          if (!readyRef.current) diag('ready', { file, ms: Math.round(performance.now() - readyAt.current), nodes: m.tree.children.length });
          setConnectIssue(false);
          readyRef.current = true;
          setTree(m.tree);
          setTokens(m.tokens);
          setHist({ canUndo: false, canRedo: false, dirty: false });
          const w = iframeRef.current?.contentWindow;
          w?.postMessage({ source: EDITOR_SOURCE, msg: { type: 'SET_MODE', mode } }, '*');
          if (pendingScroll.current !== null) {
            w?.postMessage({ source: EDITOR_SOURCE, msg: { type: 'SET_SCROLL', y: pendingScroll.current } }, '*');
            pendingScroll.current = null;
          }
          queue.current.splice(0).forEach((q) => w?.postMessage({ source: EDITOR_SOURCE, msg: q }, '*'));
          break;
        }
        case 'SELECTED':
          document.body.dataset.pcSelected = m.info?.id || '';
          if (firstSelected.current && m.info) {
            firstSelected.current = false;
            diag('first-selected', { kind: m.info.kind, label: m.info.label });
          }
          setInfo(m.info);
          break;
        case 'TREE':
          setTree(m.tree);
          break;
        case 'PREVIEW_POKE':
          setViewPoke((n) => n + 1);
          if (m.strong) toast('Você está no modo Ver. Para editar, clique em Editar lá em cima (ou aperte P).');
          break;
        case 'STATES':
          setStList(m.list);
          setStEditing(m.editing);
          break;
        case 'TOKENS':
          setTokens(m.tokens);
          break;
        case 'SLOP_REPORT':
          setSlop((o) => (o ? { findings: m.findings, busy: false } : o));
          if (m.fixed != null) toast(m.fixed ? `${m.fixed} ${m.fixed === 1 ? 'ponto corrigido' : 'pontos corrigidos'}. ⌘Z desfaz.` : 'Nada mudou.');
          break;
        case 'THEME_RESULT':
          toast(m.changed ? 'Aplicado na página inteira. ⌘Z desfaz.' : 'Esta página não tem cores que eu consiga trocar daqui.');
          break;
        case 'HISTORY':
          setHist({ canUndo: m.canUndo, canRedo: m.canRedo, dirty: m.dirty });
          break;
        case 'SCROLL':
          pendingScroll.current = m.y;
          break;
        case 'TOAST':
          toast(m.message);
          break;
        case 'KEY':
          if (m.key === 's') save();
          break;
        case 'LOOK':
          setLibLook({
            look: m.look, resolved: m.resolved, fill: m.fill, fontLinks: m.fontLinks,
            sectionSelected: m.sectionSelected, sectionCat: m.sectionCat, sectionName: m.sectionName, pageCss: m.pageCss,
          });
          break;
        case 'OPEN_LIBRARY':
          openLibraryRef.current(m.mode);
          break;
        case 'PACKED':
          if (!m.item) {
            toast(m.reason || 'Nada para salvar.');
            break;
          }
          post('/api/library/block', { ...m.item, sourceFile: file })
            .then(() => {
              loadGalleryRef.current();
              const where = m.item!.kind === 'fx' ? 'Estilos' : m.item!.kind === 'section' ? 'Seções' : 'Blocos';
              toast(`Salvo na sua galeria (Adicionar → Minha galeria → ${where})`);
            })
            .catch((err) => toast(`Não deu para salvar: ${(err as Error).message}`));
          break;
        case 'SECTION_HTML':
          post('/api/library/block', { name: m.name.replace(/^Seção( pronta)? · /, ''), html: m.html, sourceFile: file })
            .then(() => (loadGalleryRef.current(), toast('Salva na sua galeria (Seções → Minha galeria)')))
            .catch((err) => toast(`Não deu para salvar: ${(err as Error).message}`));
          break;
        case 'SWAP_REQUEST':
          aiRef.current.setDraft(m.payload);
          break;
        case 'AI_SWAP_RESULT':
          aiRef.current.onApplyResult(m.id, m.ok, m.reason);
          break;
        case 'EXPORT_RESULT': {
          if (m.requestId === 'visit') {
            try {
              const r = await post<{ url: string }>('/api/visit', { file, html: m.html });
              if (visitWin.current && !visitWin.current.closed) visitWin.current.location.href = r.url;
              else window.open(r.url, '_blank');
            } catch (err) {
              toast(`Não deu para abrir: ${(err as Error).message}`);
            }
            break;
          }
          try {
            await saveFile(file, m.html);
            setDiskChanged(false);
            toast(`Salvo em ${file}`);
          } catch (err) {
            toast(`Erro ao salvar: ${(err as Error).message}`);
          }
          break;
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [file, mode, toast]);

  useEffect(() => {
    send({ type: 'SET_MODE', mode });
  }, [mode, send]);

  const save = useCallback(() => {
    if (file) send({ type: 'EXPORT', requestId: 'save' });
  }, [file, send]);

  // ── Editor-level shortcuts (when focus is in the editor, not in an input) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
        return;
      }
      if (typing) return;
      if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        send({ type: e.shiftKey ? 'REDO' : 'UNDO' });
      } else if (meta && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        send({ type: 'DUPLICATE' });
      } else if (meta && !e.altKey && ['KeyC', 'KeyX', 'KeyV', 'KeyA', 'KeyL'].includes(e.code) && !window.getSelection()?.toString()) {
        const sh = e.shiftKey;
        const msg: ToCanvas | null =
          e.code === 'KeyC' ? { type: sh ? 'COPY_FX' : 'COPY' } :
          e.code === 'KeyV' ? { type: sh ? 'PASTE_FX' : 'PASTE' } :
          e.code === 'KeyX' && !sh ? { type: 'CUT' } :
          e.code === 'KeyA' && !sh ? { type: 'SELECT_ALL' } :
          e.code === 'KeyL' && sh ? { type: 'TOGGLE_LOCK' } : null;
        if (msg) {
          e.preventDefault();
          send(msg);
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && info && info.kind !== 'body') {
        e.preventDefault();
        send({ type: 'DELETE' });
      } else if (e.key === 'Escape') send({ type: 'SELECT_PARENT' });
      else if (e.key.toLowerCase() === 'p' && !meta) setMode((m) => (m === 'edit' ? 'preview' : 'edit'));
      else if (e.key.toLowerCase() === 'r' && !meta && modeRef.current === 'preview') send({ type: 'REPLAY' });
      else if (e.key === '[') setLeftOpen((o) => !o);
      else if (e.key === ']') setRightOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [info, save, send]);

  // warn before closing with unsaved changes
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (histRef.current.dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  const apply: Apply = useCallback((styles, phase) => info && send({ type: 'SET_STYLE', id: info.id, styles, phase }), [info, send]);

  const swatches: Swatch[] = useMemo(() => tokens.filter((t) => t.kind === 'color').map((t) => ({ name: t.name, value: t.value })), [tokens]);
  const fonts = useMemo(
    () => [...new Set(tokens.filter((t) => t.kind === 'font').map((t) => t.value.split(',')[0].replace(/["']/g, '').trim()))],
    [tokens]
  );

  const vw = VIEWPORT_W[viewport];

  return (
    <div className="app">
      <header className="top">
        <button className={`icon-btn ${leftOpen ? '' : 'on'}`} title={leftOpen ? 'Esconder painel da esquerda ( [ )' : 'Mostrar painel da esquerda ( [ )'} onClick={() => setLeftOpen((o) => !o)}>
          <PanelLeft size={16} />
        </button>
        <div className="brand">
          <img className="brand-mark" src="/logo.svg" alt="" />
          PageCraft
        </div>
        <div className="file">
          <select className="select" value={file} onChange={(e) => (hist.dirty && !confirmSwitch() ? null : setFile(e.target.value))}>
            {ws?.files.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
            {!ws?.files.length && <option value="">Nenhum .html na pasta</option>}
          </select>
          <button className="icon-btn" title={ws?.workspaceDir} onClick={() => setFolderOpen((o) => !o)}>
            <FolderOpen size={15} />
          </button>
          {folderOpen && (
            <div className="popover folder-pop">
              <label className="row-label">Pasta da página</label>
              <input
                className="input mono"
                value={folderText}
                onChange={(e) => setFolderText(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key !== 'Enter') return;
                  try {
                    const w = await setWorkspace(folderText);
                    setWs(w);
                    setFile(w.files[0]?.name || '');
                    setFolderOpen(false);
                  } catch (err) {
                    toast((err as Error).message);
                  }
                }}
              />
            </div>
          )}
        </div>

        <div className="top-center">
          <div className={`seg mode-switch is-${mode}`} role="radiogroup" aria-label="Modo">
            <button role="radio" aria-checked={mode === 'edit'} className={`m-edit ${mode === 'edit' ? 'on' : ''}`} onClick={() => setMode('edit')} title="Editar: mexer na página (P)">
              <MousePointer2 size={14} /> Editar
            </button>
            <span className="mode-div" aria-hidden />
            <button role="radio" aria-checked={mode === 'preview'} className={`m-view ${mode === 'preview' ? 'on' : ''}`} onClick={() => setMode('preview')} title="Ver: a página como o visitante vê (P)">
              <Eye size={14} /> Ver
            </button>
          </div>
          {mode === 'edit' && <StatesMenu list={stList} editing={stEditing} send={send} />}
          {mode === 'preview' && (
            <button className="btn btn-sm" onClick={() => send({ type: 'REPLAY' })} title="Volta ao topo e toca todos os efeitos do zero (R)">
              <RotateCcw size={13} /> Recarregar
            </button>
          )}
          <button
            className="icon-btn"
            title="Abrir como visitante numa aba nova (sem nada do editor)"
            disabled={!file}
            onClick={() => {
              // open synchronously (Safari blocks pop-ups opened after an await)
              visitWin.current = window.open('about:blank', '_blank');
              send({ type: 'EXPORT', requestId: 'visit' });
            }}
          >
            <ExternalLink size={15} />
          </button>
          <div className="seg">
            <button className={viewport === 'desktop' ? 'on' : ''} onClick={() => setViewport('desktop')} title="Computador"><Laptop size={14} /></button>
            <button className={viewport === 'tablet' ? 'on' : ''} onClick={() => setViewport('tablet')} title="Tablet"><Tablet size={14} /></button>
            <button className={viewport === 'mobile' ? 'on' : ''} onClick={() => setViewport('mobile')} title="Celular"><Smartphone size={14} /></button>
          </div>
        </div>

        <div className="top-right">
          <UpdateBadge />
          <button className="icon-btn" disabled={!hist.canUndo} onClick={() => send({ type: 'UNDO' })} title="Desfazer (⌘Z)"><Undo2 size={15} /></button>
          <button className="icon-btn" disabled={!hist.canRedo} onClick={() => send({ type: 'REDO' })} title="Refazer (⇧⌘Z)"><Redo2 size={15} /></button>
          <span className="ai-chip" title="A IA só roda quando você pede, num processo novo que vê só o elemento.">
            <Sparkles size={12} />
            {ai.status.running > 0
              ? `IA gerando (${ai.status.running})`
              : ai.status.engine === 'terminal'
                ? ai.status.listening ? 'IA no terminal' : 'IA offline'
                : `${ENGINE_LABEL[ai.status.engine]} · ${QUALITY_LABEL[ai.status.quality] || ''}`}
          </span>
          <button
            className={`btn btn-sm ${slop ? 'on' : ''}`}
            disabled={!file}
            title="Acha e corrige os vícios de página feita por IA (sem gastar IA)"
            onClick={() => {
              if (slop) return setSlop(null);
              setRightOpen(true);
              setSlop({ findings: null, busy: true });
              send({ type: 'SLOP_SCAN' });
            }}
          >
            <Wand2 size={13} /> Tirar slop
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!file}>
            <Save size={14} /> Salvar{hist.dirty && <span className="dot" />}
          </button>
          <button className={`icon-btn ${rightOpen ? '' : 'on'}`} title={rightOpen ? 'Esconder painel da direita ( ] )' : 'Mostrar painel da direita ( ] )'} onClick={() => setRightOpen((o) => !o)}>
            <PanelRight size={16} />
          </button>
        </div>
      </header>

      <div className="main" style={{ gridTemplateColumns: `${leftOpen ? '252px' : '0px'} minmax(0, 1fr) ${rightOpen ? '304px' : '0px'}` }}>
        <EdgeToggle side="left" open={leftOpen} width={252} onToggle={() => setLeftOpen((o) => !o)} />
        <EdgeToggle side="right" open={rightOpen} width={304} onToggle={() => setRightOpen((o) => !o)} />
        {leftOpen ? <LeftPanel
          tab={leftTab}
          setTab={setLeftTab}
          tree={tree}
          selectedId={info?.id || null}
          tokens={tokens}
          swatches={swatches}
          onSelect={(id, add) => send({ type: 'SELECT', id, add })}
          onLock={(id) => send({ type: 'TOGGLE_LOCK', id })}
          multiIds={info?.multi?.ids || null}
          onHover={(id) => send({ type: 'HOVER', id })}
          onHide={(id) => send({ type: 'TOGGLE_HIDDEN', id })}
          onInsert={(item) => send({ type: 'INSERT', item })}
          onInsertShape={(shape) => send({ type: 'INSERT_SHAPE', shape })}
          onOpenLibrary={() => openLibrary('after')}
          onSwapSection={(id) => {
            send({ type: 'SELECT', id });
            setTimeout(() => openLibrary('replace'), 60);
          }}
          onToken={(name, value, phase) => send({ type: 'SET_TOKEN', name, value, phase })}
          ensureFont={(family) => send({ type: 'ENSURE_FONT', family })}
          onTheme={(t) => send({ type: 'APPLY_THEME', ...t })}
          sitePanel={<DarkModeCard states={stList} editing={stEditing} send={send} />}
          galleryPanel={
            <MyGallery
              items={gallery}
              hasSelection={!!info && info.kind !== 'body'}
              onSave={(what) => send({ type: 'PACK', what })}
              onInsert={(g) => send({ type: 'INSERT_ITEM', html: g.html || '', asSection: (g.kind || 'section') === 'section' })}
              onApply={(g) => g.fx && send({ type: 'APPLY_FX_PRESET', fx: g.fx })}
              onDelete={(id) => fetch(`/api/library/block/${id}`, { method: 'DELETE' }).then(loadGallery)}
              onRename={(id, name) =>
                fetch(`/api/library/block/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then(loadGallery)
              }
              onImport={(items) =>
                post('/api/library/import', { items })
                  .then((r: any) => {
                    loadGallery();
                    toast(`${r?.added ?? items.length} ${(r?.added ?? items.length) === 1 ? 'item importado' : 'itens importados'} para a sua galeria.`);
                  })
                  .catch((err) => toast(`Não deu para importar: ${(err as Error).message}`))
              }
              toast={toast}
            />
          }
        /> : <div className="panel-placeholder" />}

        <main className={`stage ${viewport}`}>
          {connectIssue && (
            <div className="banner warn">
              O editor não conseguiu se conectar a esta página.
              <button className="btn btn-sm" onClick={() => (setConnectIssue(false), reloadFrame())}>
                <RefreshCw size={13} /> Tentar de novo
              </button>
            </div>
          )}
          {diskChanged && (
            <div className="banner">
              O arquivo mudou no disco (alguém editou fora do editor).
              <button className="btn btn-sm" onClick={() => (setDiskChanged(false), reloadFrame())}>Recarregar (perde o que não salvou)</button>
              <button className="btn btn-sm" onClick={() => setDiskChanged(false)}>Manter o meu</button>
            </div>
          )}
          {mode === 'edit' && <StateBanner editing={stEditing} send={send} />}
          {mode === 'preview' && (
            <div className={`banner view-banner ${viewPoke ? 'poke' : ''}`} key={viewPoke}>
              <Eye size={14} />
              <span>
                <strong>Modo Ver:</strong> é assim que o visitante vê. Aqui não dá para editar.
              </span>
              <button className="btn btn-sm" onClick={() => setMode('edit')}>
                <MousePointer2 size={13} /> Ir para Editar
              </button>
            </div>
          )}
          {file ? (
            <div className="frame-wrap" style={vw ? { width: vw } : undefined}>
              <iframe
                key={`${file}-${frameKey}`}
                ref={iframeRef}
                title={file}
                src={`/preview/${encodeURIComponent(file)}?t=${frameKey}`}
                onLoad={() => setInfo(null)}
              />
            </div>
          ) : (
            <div className="empty-stage">
              <p>Nenhuma página .html nesta pasta.</p>
              <p className="muted">Clique no ícone de pasta lá em cima para escolher outra, ou peça para o Claude/Codex criar uma com /pagecraft.</p>
            </div>
          )}
        </main>

        {!rightOpen && <div className="panel-placeholder" />}
        {rightOpen && <aside className="right">
          {slop ? (
            <SlopPanel
              findings={slop.findings}
              busy={slop.busy}
              onClose={() => setSlop(null)}
              onRescan={() => (setSlop({ findings: null, busy: true }), send({ type: 'SLOP_SCAN' }))}
              onFix={(rules, id) => (setSlop((o) => (o ? { ...o, busy: true } : o)), send({ type: 'SLOP_FIX', rules, id }))}
              onShow={(id) => send({ type: 'SELECT', id })}
            />
          ) : info ? (
            <Inspector
              info={info}
              apply={apply}
              swatches={swatches}
              fonts={fonts}
              ensureFont={(family) => send({ type: 'ENSURE_FONT', family })}
              setAttr={(name, value) => send({ type: 'SET_ATTR', id: info.id, name, value })}
              setCssText={(cssText) => send({ type: 'SET_CSS_TEXT', id: info.id, cssText })}
              setClip={(clip, fade, phase, scope) => send({ type: 'SET_CLIP', id: info.id, clip, fade, phase, scope: scope ?? info.decor?.scope ?? 'all' })}
              setEdge={(edge, cfg, phase) => send({ type: 'SET_EDGE', id: info.id, edge, cfg, phase })}
              setBlend={(cfg, phase) => send({ type: 'SET_BLEND', ids: info.multi?.ids || [info.id], cfg, phase })}
              setEffects={(effects) => send({ type: 'SET_EFFECTS', id: info.id, effects })}
              setMotion={(motion) => {
                send({ type: 'SET_MOTION', id: info.id, motion });
                setTimeout(() => send({ type: 'PLAY_MOTION', id: info.id }), 60);
              }}
              playMotion={() => send({ type: 'PLAY_MOTION', id: info.id })}
              selectId={(id) => send({ type: 'SELECT', id })}
              action={(a) => {
                if (a === 'duplicate') send({ type: 'DUPLICATE' });
                if (a === 'delete') send({ type: 'DELETE' });
                if (a === 'up') send({ type: 'MOVE', dir: -1 });
                if (a === 'down') send({ type: 'MOVE', dir: 1 });
                if (a === 'hide') send({ type: 'TOGGLE_HIDDEN', id: info.id });
                if (a === 'copyStyle') send({ type: 'COPY_STYLE' });
                if (a === 'pasteStyle') send({ type: 'PASTE_STYLE' });
                if (a === 'ai') send({ type: 'REQUEST_SWAP' });
                if (a === 'swapSection') openLibrary('replace');
                if (a === 'saveGallery') send({ type: 'PACK', what: 'selection' });
                if (a === 'saveStyle') send({ type: 'PACK', what: 'fx' });
                if (a === 'lock') send({ type: 'TOGGLE_LOCK' });
                if (a === 'copyFx') send({ type: 'COPY_FX' });
                if (a === 'pasteFx') send({ type: 'PASTE_FX' });
              }}
              align={(how) => send({ type: 'ALIGN', how })}
              triggerPanel={<TriggerPanel info={info} states={stList} send={send} />}
              replaceIcon={(ic) => send({ type: 'REPLACE_ICON', id: info.id, inner: ic.inner, viewBox: ic.viewBox, mode: ic.mode })}
            />
          ) : (
            <div className="right-empty">
              <MousePointer2 size={22} />
              <p><strong>Clique em qualquer coisa na página.</strong></p>
              <ul>
                <li>1º clique: o bloco (card, botão, seção)</li>
                <li>Clique de novo: o que está dentro</li>
                <li>Duplo clique no texto: escrever</li>
                <li>Arraste: mover · Esc: bloco de fora</li>
                <li>Arraste no fundo da seção: selecionar vários</li>
                <li>⇧ ou ⌘ + clique: juntar à seleção</li>
                <li>⌥ + clique: o elemento exato</li>
                <li>⌘C / ⌘V: copiar e colar (até em outra página)</li>
                <li>⌘⇧C / ⌘⇧V: copiar e colar efeito</li>
              </ul>
              <button className="btn btn-sm" onClick={() => send({ type: 'SELECT', id: tree?.id || null })}>Editar o fundo da página</button>
            </div>
          )}
          <Pedagio compact={!!info} />
        </aside>}
      </div>

      {libMode && (
        <Library
          look={libLook}
          mode={libMode}
          gallery={gallery}
          onClose={() => setLibMode(null)}
          onPreview={showPreview}
          onDeleteGallery={(id) => fetch(`/api/library/block/${id}`, { method: 'DELETE' }).then(loadGallery)}
        />
      )}
      {pv && (
        <PreviewBar
          options={pv.options}
          index={pv.index}
          onMove={movePreview}
          onApprove={() => endPreview(true)}
          onCancel={() => endPreview(false)}
          onBack={() => endPreview(false, true)}
        />
      )}
      {ai.draft && <AiModal draft={ai.draft} status={ai.status} file={file} onClose={() => ai.setDraft(null)} onConfig={ai.config} toast={toast} />}
      {ai.review && <AiReviewBar review={ai.review} onPick={ai.pick} onFinish={ai.finish} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}

function confirmSwitch() {
  return window.confirm('Você tem mudanças não salvas nesta página. Trocar de arquivo mesmo assim?');
}
