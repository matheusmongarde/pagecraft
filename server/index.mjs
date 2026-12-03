import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { findShapes } from './shapes.mjs';
import { stripActive } from './sanitize.mjs';
import { reviewEnabled, shotVariant, REVIEW_SYSTEM } from './review.mjs';
import { detectEngines, runWorker, parseVariants, variantInstruction, SWAP_SYSTEM, BRIEF_SYSTEM } from './worker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const REFS_DIR = path.join(DATA_DIR, 'references');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const BRIDGE_PATH = path.join(__dirname, 'bridge.js');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(REFS_DIR, { recursive: true });

const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const ANNOTATIONS_FILE = path.join(DATA_DIR, 'annotations.json');
const REFERENCES_FILE = path.join(DATA_DIR, 'references.json');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');

const DEFAULT_WORKSPACE = process.env.PAGECRAFT_DIR || process.cwd();
const PORT = Number(process.env.PORT || 4174);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

// /visit renders user HTML, so it must never be able to run script on the API origin.
const VISIT_CSP =
  "sandbox; default-src 'none'; script-src 'none'; img-src 'self' data: https:; " +
  "style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; media-src 'self' data: https:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

function normalizeHostname(name) {
  let host = String(name || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

/** Host header → hostname, dropping the port and IPv6 brackets. */
function hostHeaderHostname(hostHeader) {
  const host = String(hostHeader || '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(1, end) : '';
  }
  const colon = host.lastIndexOf(':');
  return colon > -1 ? host.slice(0, colon) : host;
}

function isLocalHostname(hostname) {
  return LOCAL_HOSTNAMES.has(normalizeHostname(hostname));
}

function isLocalOrigin(origin) {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return isLocalHostname(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Local-only API hardening, checked before any route:
 * - Host must be a loopback name, which defeats DNS rebinding (evil.example → 127.0.0.1).
 * - A request that carries an Origin must come from this same loopback origin.
 * - A request with a body must be JSON, so an HTML form (a "simple" cross-site
 *   request that skips CORS preflight) cannot drive the API with text/plain.
 * Returns a {status, error} to reject, or null to continue.
 */
function securityProblem(req) {
  const host = req.headers.host;
  if (!host || !isLocalHostname(hostHeaderHostname(host))) {
    return { status: 403, error: 'Host não permitido.' };
  }

  const origin = req.headers.origin;
  if (origin !== undefined && !isLocalOrigin(origin)) {
    return { status: 403, error: 'Origem não permitida.' };
  }

  const method = req.method || 'GET';
  if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || Boolean(req.headers['transfer-encoding']);
    if (hasBody) {
      const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        return { status: 415, error: 'Content-Type deve ser application/json.' };
      }
    }
  }

  return null;
}

function visitHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': VISIT_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

let state = readJson(STATE_FILE, { workspaceDir: DEFAULT_WORKSPACE });
if (process.env.PAGECRAFT_DIR || !state.workspaceDir || !fs.existsSync(state.workspaceDir)) {
  state.workspaceDir = fs.existsSync(DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : ROOT_DIR;
}

// ── AI jobs ──
// Default: each request runs in a fresh headless worker (claude -p / codex exec) that sees
// only the element brief → ~1–3k tokens per request, no matter how long the session is.
// Engine "terminal": requests are queued for an agent sitting in `pagecraft wait` (long-poll).
const ENGINES = detectEngines();
const agentConfig = {
  engine: process.env.PAGECRAFT_ENGINE || ENGINES[0] || 'terminal',
  quality: process.env.PAGECRAFT_QUALITY || 'good',
};
const agentQueue = [];
const agentWaiters = new Set();
const agentRequests = new Map();
let agentLastSeen = 0;

function agentListening() {
  if (agentConfig.engine !== 'terminal') return true;
  return agentWaiters.size > 0 || Date.now() - agentLastSeen < 8000;
}

function agentStatusPayload() {
  return {
    listening: agentListening(),
    queued: agentQueue.length,
    engine: agentConfig.engine,
    quality: agentConfig.quality,
    engines: [...ENGINES, 'terminal'],
    running: [...agentRequests.values()].filter((j) => j.status === 'running' || j.status === 'queued').length,
  };
}

function broadcastAgentStatus() {
  broadcast('agent-status', agentStatusPayload());
}

function jobPayload(job) {
  return { id: job.id, kind: job.kind, status: job.status, friendlyName: job.friendlyName, file: job.file, error: job.error || '' };
}

function replyPayload(job) {
  return {
    id: job.id,
    kind: job.kind,
    file: job.file,
    token: job.token,
    selector: job.selector,
    friendlyName: job.friendlyName,
    engine: job.engine,
    ...job.reply,
  };
}

function deliverReply(job, reply) {
  job.status = 'replied';
  job.reply = reply;
  broadcast('agent-reply', replyPayload(job));
  broadcastAgentStatus();
}

function failJob(job, message) {
  job.status = 'error';
  job.error = message;
  broadcast('agent-job', jobPayload(job));
  broadcastAgentStatus();
  console.error(`[ai] ${job.id} falhou: ${message}`);
}

async function runJob(job, { engine, quality, variants, markdown }) {
  try {
    if (job.kind === 'swap') {
      // print do lugar ANTES: a IA olha a composição antes de criar (e de novo na revisão)
      const canSee = engine === 'claude' && job.file && job.selector && reviewEnabled();
      const dir = canSee ? fs.mkdtempSync(path.join(os.tmpdir(), 'pagecraft-review-')) : '';
      const antes = canSee ? path.join(dir, 'antes.png') : '';
      const temAntes = canSee && (await shotVariant({ file: path.join(state.workspaceDir, job.file), selector: job.selector, html: null, outPng: antes }));
      const r = await runWorker({
        engine,
        quality,
        system: SWAP_SYSTEM,
        readDir: temAntes ? dir : undefined,
        prompt: `${markdown}${temAntes ? `\n\n## Print do lugar hoje (ANTES) — abra com Read antes de desenhar\n${antes}` : ''}\n\n${variantInstruction(variants)}`,
      });
      const parsed = parseVariants(r.text).slice(0, 3);
      if (parsed.length === 0) return failJob(job, 'A IA não devolveu HTML.');
      const usage = { ...r.usage };
      if (canSee) {
        // revisão visual: cada versão vira print (antes × depois × rolando) e volta para a IA corrigir (em paralelo)
        const palco = /PALCO 3D|palco 3D/.test(markdown);
        try {
          await Promise.all(parsed.map(async (v, i) => {
            const png = path.join(dir, `versao-${i + 1}.png`), png2 = path.join(dir, `versao-${i + 1}-rolando.png`);
            const ok = await shotVariant({ file: path.join(state.workspaceDir, job.file), selector: job.selector, html: v.html, outPng: png, outPng2: palco ? png2 : undefined });
            if (!ok) return;
            const prints = [temAntes && `ANTES: ${antes}`, `DEPOIS: ${png}`, palco && fs.existsSync(png2) && `DEPOIS ROLANDO: ${png2}`].filter(Boolean).join('\n');
            const rv = await runWorker({
              engine, quality, system: REVIEW_SYSTEM, readDir: dir,
              prompt: `${markdown}\n\n## Versão feita (${v.name})\n\`\`\`html\n${v.html}\n\`\`\`\n\n## Prints (abra todos com Read)\n${prints}`,
            });
            const fixed = parseVariants(rv.text)[0]?.html;
            if (fixed && /<[a-z]/i.test(fixed)) v.html = fixed;
            usage.inputTokens += rv.usage.inputTokens; usage.outputTokens += rv.usage.outputTokens;
            if (usage.costUsd != null && rv.usage.costUsd != null) usage.costUsd += rv.usage.costUsd;
            v.reviewed = true;
          }));
        } catch (e) {
          console.error('[ai] revisão visual falhou:', e.message);
        }
      }
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      deliverReply(job, { variants: parsed, note: '', usage });
    } else {
      const r = await runWorker({ engine, quality, system: BRIEF_SYSTEM, prompt: markdown, editDir: state.workspaceDir });
      deliverReply(job, { variants: [], note: r.text.trim().split('\n').pop().slice(0, 220), usage: r.usage });
    }
    console.log(`[ai] ${job.id} ok · ${engine}/${quality} · ~${job.reply.usage.inputTokens + job.reply.usage.outputTokens} tokens`);
  } catch (err) {
    failJob(job, err.message);
  }
}

function pushAgentEvent(ev) {
  const waiter = agentWaiters.values().next().value;
  if (waiter) {
    agentWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    agentLastSeen = Date.now();
    sendJson(waiter.res, 200, ev);
  } else {
    agentQueue.push(ev);
  }
  broadcastAgentStatus();
}

// SSE clients + live file watcher
const sseClients = new Set();
let watcher = null;
let lastSelfSaveAt = 0;
let debounceTimer = null;

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function startWatcher(dir) {
  if (watcher) {
    try {
      watcher.close();
    } catch {}
    watcher = null;
  }
  if (!dir || !fs.existsSync(dir)) return;
  try {
    watcher = fs.watch(dir, { persistent: false }, (eventType, filename) => {
      if (!filename) return;
      if (Date.now() - lastSelfSaveAt < 900) return;
      if (filename.startsWith('.pagecraft')) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        broadcast('file-changed', {
          eventType,
          filename,
          workspaceDir: dir,
          timestamp: new Date().toISOString(),
        });
      }, 150);
    });
  } catch (err) {
    console.error('[watcher] error:', err.message);
  }
}

startWatcher(state.workspaceDir);

function listHtmlFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.html?$/i.test(d.name))
      .map((d) => {
        const full = path.join(dir, d.name);
        const stat = fs.statSync(full);
        return {
          name: d.name,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

// ── Minha galeria ──
let galleryCounter = 0;
function galleryItem(body, sourceFile, imported = false) {
  const kind = ['section', 'block', 'fx'].includes(body?.kind) ? body.kind : 'section';
  const html = typeof body?.html === 'string' ? body.html.slice(0, 3_000_000) : '';
  const fx = kind === 'fx' && body?.fx && typeof body.fx === 'object' ? cleanFx(body.fx) : undefined;
  if (kind === 'fx' ? !fx : !html.trim()) return null;
  return {
    id: 'blk_' + Date.now().toString(36) + (galleryCounter++).toString(36),
    name: String(body.name || (kind === 'fx' ? 'Estilo salvo' : 'Seção salva')).trim().slice(0, 80),
    kind,
    sourceFile,
    ...(kind === 'fx' ? { fx } : { html }),
    ...(imported ? { imported: true } : {}),
    createdAt: new Date().toISOString(),
  };
}
function cleanFx(fx) {
  const str = (v) => (typeof v === 'string' ? v.slice(0, 20000) : null);
  const style = {};
  if (fx.style && typeof fx.style === 'object')
    for (const [k, v] of Object.entries(fx.style)) if (/^[a-z-]{2,40}$/.test(k) && typeof v === 'string' && !/javascript:|expression\(/i.test(v)) style[k] = v.slice(0, 2000);
  const clip = fx.clip && typeof fx.clip === 'object' ? JSON.parse(JSON.stringify(fx.clip)) : null;
  return { motion: str(fx.motion), effects: str(fx.effects), clip, style };
}

// ── Aviso de atualização ──
const UPDATE_REPO = process.env.PAGECRAFT_REPO || 'matheusmongarde/pagecraft';
let updateCache = null;
const verParts = (v) => String(v || '').replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
function versionGt(a, b) {
  const x = verParts(a);
  const y = verParts(b);
  for (let i = 0; i < Math.max(x.length, y.length, 3); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
async function checkUpdate(force = false) {
  const local = readJson(path.join(ROOT_DIR, 'package.json'), {}).version || '0.0.0';
  const base = { local, root: ROOT_DIR, repo: UPDATE_REPO, latest: null, newer: false };
  if (process.env.PAGECRAFT_NO_UPDATE_CHECK) return base;
  if (!force && updateCache && Date.now() - updateCache.at < 6 * 3600e3) return { ...updateCache.data, local, newer: versionGt(updateCache.data.latest, local) };
  let data = base;
  try {
    const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'pagecraft-update-check', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const j = await r.json();
      const latest = String(j.tag_name || '').replace(/^v/i, '');
      data = {
        ...base,
        latest,
        newer: versionGt(latest, local),
        name: String(j.name || `v${latest}`).slice(0, 120),
        notes: String(j.body || '').slice(0, 6000),
        url: String(j.html_url || `https://github.com/${UPDATE_REPO}/releases`),
        publishedAt: j.published_at || null,
      };
    } else data = { ...base, reason: r.status === 404 ? 'sem release pública' : `GitHub ${r.status}` };
  } catch (err) {
    data = { ...base, reason: 'sem internet' };
  }
  updateCache = { at: Date.now(), data };
  return data;
}

function readBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function safeJoin(base, rel) {
  const resolved = path.resolve(base, rel);
  if (!resolved.startsWith(path.resolve(base))) return null;
  return resolved;
}

const CANVAS_PATH = path.join(DIST_DIR, '__pc_canvas.js');
const visitPages = new Map(); // file → html for /visit/

function injectBridge(html, legacy = false) {
  const tag = legacy ? '<script src="/__editor_bridge.js"></script>' : '<script src="/__pc_canvas.js"></script>';
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${tag}\n</body>`);
  }
  if (/<\/html>/i.test(html)) {
    return html.replace(/<\/html>/i, `${tag}\n</html>`);
  }
  return html + '\n' + tag;
}

// ── Design notes (.pagecraft/design.md): the "why" of the page — tone, direction, what to avoid.
// Written by the agent that builds the page (or by the user in the editor). Per-file override:
// .pagecraft/design-<arquivo>.md
function designNotesPath(file) {
  const base = path.join(state.workspaceDir, '.pagecraft');
  const perFile = file ? path.join(base, `design-${path.basename(file).replace(/\.html?$/i, '')}.md`) : '';
  if (perFile && fs.existsSync(perFile)) return perFile;
  return path.join(base, 'design.md');
}

function readDesignNotes(file) {
  try {
    return fs.readFileSync(designNotesPath(file), 'utf8').trim().slice(0, 1500);
  } catch {
    return '';
  }
}

// ── Brief builders (kept small on purpose: every char here is a token for the agent) ──
function buildSwapBrief(body) {
  const file = String(body.file || '');
  const selector = String(body.selector || '');
  const elementHtml = String(body.elementHtml || '');
  const totalHtmlChars = Number(body.totalHtmlChars || 0);
  const instruction = String(body.instruction || '').trim();
  const palette = body.palette || {};
  const includeTheme = body.includeTheme !== false;
  const includeStructure = Boolean(body.includeStructure);
  const pageContext = body.pageContext || {};
  const parentStructureHtml = String(body.parentStructureHtml || '');
  const cssVars = Array.isArray(pageContext.cssVars) ? pageContext.cssVars.slice(0, 14) : [];

  const parts = [
    `# PageCraft · trocar 1 elemento`,
    `Arquivo: ${path.join(state.workspaceDir, file)} · seletor: \`${selector}\``,
    `Regra: devolva SÓ o HTML novo deste elemento (pode trazer <style> e <script> próprios). Não leia nem reescreva o resto da página.`,
    ``,
    `## Pedido`,
    instruction || 'Substitua este elemento por uma versão visualmente mais forte, mesmo espaço e mesma paleta.',
    ``,
  ];
  if (includeTheme) {
    parts.push(
      `## Tema`,
      `fundo ${palette.bg || pageContext.bodyBg || '#ffffff'} · texto ${palette.ink || pageContext.bodyColor || '#111111'} · destaque ${palette.accent || '#18181b'} · fonte ${pageContext.bodyFont || 'system-ui'}`,
      ...(cssVars.length ? [cssVars.map((v) => `${v.name}:${v.value}`).join('; ')] : []),
      ``
    );
  }
  const designDna = String(body.designDna || '').trim().slice(0, 1400);
  const notes = readDesignNotes(file);
  if (notes || designDna) {
    parts.push(`## DNA de design da página (siga isto para não destoar)`);
    if (notes) parts.push(notes);
    if (designDna) parts.push(designDna);
    parts.push(``);
  }
  if (includeStructure && parentStructureHtml) {
    parts.push(`## Seção ao redor (só referência)`, '```html', parentStructureHtml.slice(0, 3200), '```', ``);
  }
  const box = body.box || null;
  if (box && typeof box === 'object') {
    parts.push(`## Caixa do original`, `${Math.round(box.w || 0)}×${Math.round(box.h || 0)}px · position:${box.position || 'static'}${box.fills ? ' · preenche o pai' : ''}`);
    if (Array.isArray(box.over) && box.over.length) {
      parts.push(`Por cima dele ficam (não são seus, não mexa; deixe essas áreas sem nada importante):`);
      for (const o of box.over.slice(0, 4)) parts.push(`- ${String(o.what).slice(0, 60)} em x ${o.x}, y ${o.y}, ${o.w}×${o.h}px (relativo ao elemento)`);
    }
    if (box.stage3d) parts.push(`Está num PALCO 3D que gira (preserve-3d): o objeto novo gira junto. Faça dele um objeto com espessura real — camadas com transform-style: preserve-3d e translateZ (frente, miolo, verso/borda) — sem overflow:hidden na raiz e sem perspective própria, para casar com a virada.`);
    parts.push(``);
  }
  const context = String(body.context || '').trim().slice(0, 1600);
  if (context) parts.push(`## Composição e efeitos do lugar`, context, ``);
  const shapes = findShapes(ROOT_DIR, instruction, 3);
  if (shapes.length) {
    parts.push(`## Formas prontas (desenhadas por designers; licenças MIT/ISC, pode usar)`, `Use uma delas como a figura principal em vez de desenhar à mão: escale, combine, aplique o material e o relevo por cima. Mantenha a silhueta.`);
    for (const h of shapes) parts.push(`- ${h.set}/${h.name} · viewBox="${h.viewBox}" · ${h.mode === 'fill' ? 'preenchido' : 'traço (stroke 2, sem fill)'}`, '```svg', h.body, '```');
    parts.push(``);
  }
  parts.push(`## HTML atual do elemento`, '```html', elementHtml, '```');

  const markdown = parts.join('\n');
  const elemTokens = Math.max(1, Math.round(markdown.length / 4));
  const fullTokens = Math.max(elemTokens, Math.round(totalHtmlChars / 4));
  const savedPct = Math.max(0, Math.min(99, Math.round((1 - elemTokens / fullTokens) * 100)));
  return { markdown, elemTokens, fullTokens, savedPct };
}

function buildPageBrief(body) {
  const file = String(body.file || '');
  const taskType = String(body.taskType || 'adjust');
  const customPrompt = String(body.customPrompt || '').trim();
  const annotations = Array.isArray(body.annotations) ? body.annotations.filter((a) => !a.resolved) : [];
  const references = Array.isArray(body.references) ? body.references : [];
  const taskLabel =
    taskType === 'section'
      ? 'Gerar nova seção'
      : taskType === 'icon'
        ? 'Gerar / substituir ícone SVG'
        : 'Aplicar ajustes cirúrgicos nas anotações';

  const lines = [
    `# PageCraft · ${taskLabel}`,
    `Arquivo: ${path.join(state.workspaceDir, file)}`,
    `Regra: edite só o escopo abaixo (procure pelos seletores/textos, não leia a página inteira). Preserve :root e o resto intacto.`,
    ``,
  ];
  if (customPrompt) lines.push(`## Pedido`, customPrompt, ``);
  const notes = readDesignNotes(file);
  if (notes) lines.push(`## DNA de design da página`, notes, ``);
  if (annotations.length > 0) {
    lines.push(`## Anotações (${annotations.length})`);
    annotations.forEach((a, i) => {
      lines.push(
        `${i + 1}. \`${a.selector}\` (${a.tag}${a.sectionLabel ? ` · seção "${a.sectionLabel}"` : ''})${a.textSnippet ? ` texto: "${a.textSnippet}"` : ''}`,
        `   → ${a.note}`
      );
    });
    lines.push('');
  }
  if (references.length > 0) {
    lines.push(`## Referências visuais (${references.length})`);
    references.forEach((r, i) => {
      lines.push(`${i + 1}. ${r.label}: ${r.workspacePath || path.join(REFS_DIR, r.filename)}${r.note ? ` (${r.note})` : ''}`);
    });
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Parse the request target once. `decodeURIComponent` throws URIError on a
 * malformed escape (`GET /%`), and the handler is async, so an uncaught throw
 * there rejects a promise nobody awaits and Node exits: one request killed the
 * editor. Returns null when the target cannot be parsed.
 */
function parseRequest(rawUrl) {
  try {
    const url = new URL(rawUrl || '/', `http://127.0.0.1:${PORT}`);
    return { url, pathname: decodeURIComponent(url.pathname) };
  } catch {
    return null;
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    // Any thrown route (bad path, racing fs stat, ENOSPC on save) must not take
    // the process down; answer 500 while the response is still writable.
    console.error('[http] erro não tratado:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Erro interno.' });
    else res.destroy();
  });
});

async function handleRequest(req, res) {
  const problem = securityProblem(req);
  if (problem) {
    res.writeHead(problem.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ error: problem.error }));
    return;
  }

  const parsed = parseRequest(req.url);
  if (!parsed) return sendJson(res, 400, { error: 'Caminho inválido.' });
  const { url, pathname } = parsed;

  // SSE stream
  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ workspaceDir: state.workspaceDir })}\n\n`);
    res.write(`event: agent-status\ndata: ${JSON.stringify(agentStatusPayload())}\n\n`);
    // Re-deliver replies the page never got to accept/discard (e.g. the user reloaded).
    for (const job of agentRequests.values()) {
      if (Date.now() - job.createdAt > 30 * 60 * 1000) continue;
      if (job.status === 'replied' && !job.acked) res.write(`event: agent-reply\ndata: ${JSON.stringify(replyPayload(job))}\n\n`);
      else if (job.status === 'running' || job.status === 'queued') res.write(`event: agent-job\ndata: ${JSON.stringify(jobPayload(job))}\n\n`);
    }
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // Bridge script
  if (req.method === 'GET' && pathname === '/__editor_bridge.js') {
    const js = fs.readFileSync(BRIDGE_PATH, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(js);
    return;
  }

  // "Abrir como visitante": the current (maybe unsaved) page, served clean — no editor code.
  if (req.method === 'POST' && pathname === '/api/visit') {
    try {
      const body = await readBody(req);
      const file = path.basename(String(body.file || 'index.html'));
      visitPages.set(file, String(body.html || ''));
      return sendJson(res, 200, { ok: true, url: `/visit/${encodeURIComponent(file)}?t=${Date.now()}` });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'GET' && pathname.startsWith('/visit/')) {
    const rel = pathname.slice('/visit/'.length);
    if (visitPages.has(rel)) {
      res.writeHead(200, visitHeaders('text/html; charset=utf-8'));
      res.end(visitPages.get(rel));
      return;
    }
    const full = safeJoin(state.workspaceDir, rel); // images, css… next to the page
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Não encontrado');
      return;
    }
    res.writeHead(200, visitHeaders(MIME_TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream'));
    fs.createReadStream(full).pipe(res);
    return;
  }

  // New canvas runtime (built from src/canvas by `npm run build`)
  if (req.method === 'GET' && pathname === '/__pc_canvas.js') {
    if (!fs.existsSync(CANVAS_PATH)) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('// __pc_canvas.js não foi gerado. Rode: npm run build');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(CANVAS_PATH).pipe(res);
    return;
  }

  // Preview files from active workspace
  if (req.method === 'GET' && pathname.startsWith('/preview/')) {
    const rel = pathname.slice('/preview/'.length);
    const full = safeJoin(state.workspaceDir, rel);
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404);
      res.end('Arquivo não encontrado');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    if (ext === '.html' || ext === '.htm') {
      const html = fs.readFileSync(full, 'utf8');
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
      res.end(injectBridge(html, url.searchParams.has('legacy')));
      return;
    }
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
    fs.createReadStream(full).pipe(res);
    return;
  }

  // API: Workspace
  if (req.method === 'GET' && pathname === '/api/workspace') {
    return sendJson(res, 200, {
      workspaceDir: state.workspaceDir,
      exists: fs.existsSync(state.workspaceDir),
      files: listHtmlFiles(state.workspaceDir),
    });
  }

  if (req.method === 'POST' && pathname === '/api/workspace') {
    try {
      const body = await readBody(req);
      const dir = String(body.workspaceDir || '').trim();
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return sendJson(res, 400, { error: 'Pasta não encontrada no disco.' });
      }
      state.workspaceDir = dir;
      writeJson(STATE_FILE, state);
      startWatcher(dir);
      return sendJson(res, 200, {
        workspaceDir: state.workspaceDir,
        exists: true,
        files: listHtmlFiles(state.workspaceDir),
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // API: Upload image into active workspace for inline <img> / background replacement
  if (req.method === 'POST' && pathname === '/api/upload-image') {
    try {
      const body = await readBody(req);
      const dataUrl = String(body.dataUrl || '');
      const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (!m) return sendJson(res, 400, { error: 'Imagem inválida.' });
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1].replace('+xml', '');
      const filename = `img_${Date.now().toString(36)}.${ext}`;
      const uploadDir = path.join(state.workspaceDir, '.pagecraft', 'uploads');
      fs.mkdirSync(uploadDir, { recursive: true });
      fs.writeFileSync(path.join(uploadDir, filename), Buffer.from(m[2], 'base64'));
      const relPath = `.pagecraft/uploads/${filename}`;
      return sendJson(res, 200, { ok: true, src: relPath, previewUrl: `/preview/${relPath}` });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // API: Save HTML back to workspace (with automatic backup)
  if (req.method === 'POST' && pathname === '/api/save') {
    try {
      const body = await readBody(req);
      const file = String(body.file || '').trim();
      const html = String(body.html || '');
      if (!file || !html) return sendJson(res, 400, { error: 'Arquivo e HTML são obrigatórios.' });
      const target = safeJoin(state.workspaceDir, file);
      if (!target) return sendJson(res, 400, { error: 'Caminho inválido.' });

      if (fs.existsSync(target)) {
        const histDir = path.join(state.workspaceDir, '.pagecraft', 'history');
        fs.mkdirSync(histDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(target, path.join(histDir, `${stamp}_${path.basename(file)}`));
      }

      lastSelfSaveAt = Date.now();
      fs.writeFileSync(target, html, 'utf8');
      return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString(), path: target });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // API: Curated & Imported UI/UX Catalog (Palettes, Typography, Cards, Buttons, UX)
  if (req.method === 'GET' && pathname === '/api/catalog') {
    const catalog = readJson(CATALOG_FILE, {
      palettes: [],
      typography: [],
      cards: [],
      buttons: [],
      uxGuidelines: [],
    });
    return sendJson(res, 200, catalog);
  }

  // API: Library (styles, blocks & saved element presets/effects)
  // API: is there a newer PageCraft? (GitHub releases of the public repo; cached 6h, no personal data sent)
  if (req.method === 'GET' && pathname === '/api/update') {
    return sendJson(res, 200, await checkUpdate(url.searchParams.get('force') === '1'));
  }

  if (req.method === 'GET' && pathname === '/api/library') {
    const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [], presets: [] });
    if (!Array.isArray(lib.presets)) lib.presets = [];
    return sendJson(res, 200, lib);
  }

  if (req.method === 'POST' && pathname === '/api/library/preset') {
    try {
      const body = await readBody(req);
      const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [], presets: [] });
      if (!Array.isArray(lib.presets)) lib.presets = [];
      const item = {
        id: 'pre_' + Date.now().toString(36),
        name: String(body.name || 'Estilo salvo').trim(),
        kind: String(body.kind || 'card'),
        sourceFile: String(body.sourceFile || ''),
        styles: body.styles && typeof body.styles === 'object' ? body.styles : {},
        effect: String(body.effect || 'none'),
        createdAt: new Date().toISOString(),
      };
      lib.presets.unshift(item);
      writeJson(LIBRARY_FILE, lib);
      return sendJson(res, 200, { item, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/library/preset/')) {
    const id = pathname.slice('/api/library/preset/'.length);
    const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [], presets: [] });
    if (!Array.isArray(lib.presets)) lib.presets = [];
    lib.presets = lib.presets.filter((p) => p.id !== id);
    writeJson(LIBRARY_FILE, lib);
    return sendJson(res, 200, { library: lib });
  }

  if (req.method === 'POST' && pathname === '/api/library/style') {
    try {
      const body = await readBody(req);
      const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
      const item = {
        id: 'sty_' + Date.now().toString(36),
        name: String(body.name || 'Estilo sem nome').trim(),
        sourceFile: String(body.sourceFile || ''),
        bodyBg: String(body.bodyBg || '#ffffff'),
        bodyColor: String(body.bodyColor || '#111111'),
        bodyFont: String(body.bodyFont || ''),
        tokens: Array.isArray(body.tokens) ? body.tokens : [],
        createdAt: new Date().toISOString(),
      };
      lib.styles.unshift(item);
      writeJson(LIBRARY_FILE, lib);
      return sendJson(res, 200, { item, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/library/style/')) {
    const id = pathname.slice('/api/library/style/'.length);
    const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
    lib.styles = lib.styles.filter((s) => s.id !== id);
    writeJson(LIBRARY_FILE, lib);
    return sendJson(res, 200, { library: lib });
  }

  if (req.method === 'POST' && pathname === '/api/library/block') {
    try {
      const body = await readBody(req);
      const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
      const item = galleryItem(body, String(body.sourceFile || ''));
      if (!item) return sendJson(res, 400, { error: 'Item vazio' });
      lib.blocks.unshift(item);
      writeJson(LIBRARY_FILE, lib);
      return sendJson(res, 200, { item, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Import a .pagecraft.json someone sent you. The editor already cleaned the HTML in a DOM;
  // this is a second, cruder pass so nothing executable ever lands in the gallery.
  if (req.method === 'POST' && pathname === '/api/library/import') {
    try {
      const body = await readBody(req);
      const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
      const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
      const added = [];
      for (const raw of items) {
        const item = galleryItem({ ...raw, html: stripActive(String(raw?.html || '')) }, 'importado', true);
        if (item) added.push(item);
      }
      lib.blocks.unshift(...added);
      writeJson(LIBRARY_FILE, lib);
      return sendJson(res, 200, { added: added.length, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'PATCH' && pathname.startsWith('/api/library/block/')) {
    try {
      const id = pathname.slice('/api/library/block/'.length);
      const body = await readBody(req);
      const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
      const it = lib.blocks.find((b) => b.id === id);
      if (!it) return sendJson(res, 404, { error: 'Não achei' });
      if (typeof body.name === 'string' && body.name.trim()) it.name = body.name.trim().slice(0, 80);
      writeJson(LIBRARY_FILE, lib);
      return sendJson(res, 200, { item: it });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/library/block/')) {
    const id = pathname.slice('/api/library/block/'.length);
    const lib = readJson(LIBRARY_FILE, { styles: [], blocks: [] });
    lib.blocks = lib.blocks.filter((b) => b.id !== id);
    writeJson(LIBRARY_FILE, lib);
    return sendJson(res, 200, { library: lib });
  }

  // API: Annotations per workspace + file
  if (req.method === 'GET' && pathname === '/api/annotations') {
    const file = url.searchParams.get('file') || '';
    const key = `${state.workspaceDir}::${file}`;
    const all = readJson(ANNOTATIONS_FILE, {});
    return sendJson(res, 200, { annotations: all[key] || [] });
  }

  if (req.method === 'POST' && pathname === '/api/annotations') {
    try {
      const body = await readBody(req);
      const file = String(body.file || '');
      const key = `${state.workspaceDir}::${file}`;
      const all = readJson(ANNOTATIONS_FILE, {});
      all[key] = Array.isArray(body.annotations) ? body.annotations : [];
      writeJson(ANNOTATIONS_FILE, all);
      return sendJson(res, 200, { ok: true, annotations: all[key] });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // API: Visual References (images)
  if (req.method === 'GET' && pathname === '/api/references') {
    const refs = readJson(REFERENCES_FILE, []);
    return sendJson(res, 200, { references: refs });
  }

  if (req.method === 'GET' && pathname.startsWith('/api/references/img/')) {
    const file = path.basename(pathname.slice('/api/references/img/'.length));
    const full = path.join(REFS_DIR, file);
    if (!fs.existsSync(full)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/png' });
    fs.createReadStream(full).pipe(res);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/references') {
    try {
      const body = await readBody(req);
      const dataUrl = String(body.dataUrl || '');
      const label = String(body.label || 'Referência').trim();
      const note = String(body.note || '').trim();
      const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (!m) return sendJson(res, 400, { error: 'Imagem inválida.' });
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1].replace('+xml', '');
      const filename = `ref_${Date.now().toString(36)}.${ext}`;
      const buf = Buffer.from(m[2], 'base64');
      fs.writeFileSync(path.join(REFS_DIR, filename), buf);

      // Mirror inside active workspace .pagecraft/references so Claude/Codex/Cursor can read it directly
      let workspacePath = '';
      if (fs.existsSync(state.workspaceDir)) {
        const wsRefs = path.join(state.workspaceDir, '.pagecraft', 'references');
        fs.mkdirSync(wsRefs, { recursive: true });
        workspacePath = path.join(wsRefs, filename);
        fs.writeFileSync(workspacePath, buf);
      }

      const refs = readJson(REFERENCES_FILE, []);
      const item = {
        id: 'ref_' + Date.now().toString(36),
        label,
        note,
        filename,
        url: `/api/references/img/${filename}`,
        workspacePath,
        createdAt: new Date().toISOString(),
      };
      refs.unshift(item);
      writeJson(REFERENCES_FILE, refs);
      return sendJson(res, 200, { item, references: refs });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/references/')) {
    const id = pathname.slice('/api/references/'.length);
    const refs = readJson(REFERENCES_FILE, []);
    const target = refs.find((r) => r.id === id);
    if (target) {
      try {
        fs.unlinkSync(path.join(REFS_DIR, target.filename));
      } catch {}
    }
    const next = refs.filter((r) => r.id !== id);
    writeJson(REFERENCES_FILE, next);
    return sendJson(res, 200, { references: next });
  }

  // API: Surgical Element Swap Brief (spends tokens ONLY on the isolated element + chosen page context)
  if (req.method === 'POST' && pathname === '/api/swap-brief') {
    try {
      const body = await readBody(req);
      const { markdown, elemTokens, fullTokens, savedPct } = buildSwapBrief(body);
      const swapPath = path.join(state.workspaceDir, '.pagecraft-swap.md');
      if (fs.existsSync(state.workspaceDir)) {
        fs.writeFileSync(swapPath, markdown, 'utf8');
      }
      return sendJson(res, 200, { ok: true, swapPath, markdown, elemTokens, fullTokens, savedPct });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // ── Agent API ──
  if (req.method === 'GET' && pathname === '/api/agent/status') {
    return sendJson(res, 200, { ok: true, ...agentStatusPayload(), workspaceDir: state.workspaceDir, port: PORT });
  }

  // Long-poll: the terminal agent blocks here until the browser sends something.
  if (req.method === 'GET' && pathname === '/api/agent/next') {
    agentLastSeen = Date.now();
    if (agentQueue.length > 0) {
      const ev = agentQueue.shift();
      broadcastAgentStatus();
      return sendJson(res, 200, ev);
    }
    const timeoutSec = Math.max(1, Math.min(240, Number(url.searchParams.get('timeout') || 240)));
    const waiter = { res, timer: null };
    waiter.timer = setTimeout(() => {
      agentWaiters.delete(waiter);
      agentLastSeen = Date.now();
      sendJson(res, 200, { type: 'timeout' });
    }, timeoutSec * 1000);
    res.on('close', () => {
      if (agentWaiters.delete(waiter)) {
        clearTimeout(waiter.timer);
        setTimeout(broadcastAgentStatus, 8500);
      }
    });
    agentWaiters.add(waiter);
    broadcastAgentStatus();
    return;
  }

  // Diagnostics from the browser (editor + canvas) → data/client.log
  if (req.method === 'POST' && pathname === '/api/client-log') {
    try {
      const body = await readBody(req, 64 * 1024);
      const line = JSON.stringify({ t: new Date().toISOString(), ...body }) + '\n';
      const logFile = path.join(DATA_DIR, 'client.log');
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.writeFileSync(logFile, '');
      fs.appendFileSync(logFile, line);
    } catch {}
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && pathname === '/api/client-log') {
    const logFile = path.join(DATA_DIR, 'client.log');
    const n = Number(url.searchParams.get('n') || 80);
    const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-n) : [];
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(lines.join('\n'));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/design-notes') {
    const file = url.searchParams.get('file') || '';
    return sendJson(res, 200, { notes: readDesignNotes(file), path: designNotesPath(file) });
  }

  if (req.method === 'POST' && pathname === '/api/design-notes') {
    try {
      const body = await readBody(req);
      const target = designNotesPath(String(body.file || ''));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(body.notes || '').slice(0, 4000), 'utf8');
      return sendJson(res, 200, { ok: true, path: target });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/agent/config') {
    try {
      const body = await readBody(req);
      if (body.engine && [...ENGINES, 'terminal'].includes(body.engine)) agentConfig.engine = body.engine;
      if (['fast', 'good', 'max'].includes(body.quality)) agentConfig.quality = body.quality;
      broadcastAgentStatus();
      return sendJson(res, 200, { ok: true, ...agentStatusPayload() });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Browser → AI: swap one element ("Pedir para a IA") or a page-level brief
  if (req.method === 'POST' && pathname === '/api/agent/request') {
    try {
      const body = await readBody(req);
      const id = 'rq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const kind = body.kind === 'brief' ? 'brief' : 'swap';
      const markdown = kind === 'swap' ? buildSwapBrief(body).markdown : buildPageBrief(body);
      const elemTokens = Math.round(markdown.length / 4);
      const engine = [...ENGINES, 'terminal'].includes(body.engine) ? body.engine : agentConfig.engine;
      const quality = ['fast', 'good', 'max'].includes(body.quality) ? body.quality : agentConfig.quality;
      const variants = Math.max(1, Math.min(3, Number(body.variants) || 1));
      const job = {
        id,
        kind,
        engine,
        file: String(body.file || ''),
        token: String(body.swapToken || ''),
        selector: String(body.selector || ''),
        friendlyName: String(body.friendlyName || (kind === 'swap' ? 'elemento' : 'pedido da página')),
        status: engine === 'terminal' ? 'queued' : 'running',
        createdAt: Date.now(),
        reply: null,
        acked: false,
      };
      agentRequests.set(id, job);
      broadcast('agent-job', jobPayload(job));
      if (engine === 'terminal') {
        pushAgentEvent({ type: kind, id, file: job.file, markdown, elemTokens });
      } else {
        runJob(job, { engine, quality, variants, markdown });
        broadcastAgentStatus();
      }
      return sendJson(res, 200, { ok: true, id, elemTokens, engine, listening: agentListening() });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Terminal agent → browser (engine "terminal"): replacement HTML or a note for page briefs
  if (req.method === 'POST' && pathname === '/api/agent/reply') {
    try {
      const body = await readBody(req);
      const id = String(body.id || '');
      const job = agentRequests.get(id);
      if (!job) return sendJson(res, 404, { error: `Pedido ${id} não encontrado (o servidor foi reiniciado?)` });
      const html = String(body.html || '');
      if (job.kind === 'swap' && !html.trim()) return sendJson(res, 400, { error: 'HTML vazio.' });
      deliverReply(job, {
        variants: job.kind === 'swap' ? parseVariants(html) : [],
        note: String(body.note || ''),
        usage: null,
      });
      return sendJson(res, 200, { ok: true, delivered: sseClients.size > 0 });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Browser: the user accepted/discarded a reply → don't re-deliver it on reconnect
  if (req.method === 'POST' && pathname === '/api/agent/ack') {
    try {
      const body = await readBody(req);
      const job = agentRequests.get(String(body.id || ''));
      if (job) job.acked = true;
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Browser → agent: user clicked "Pronto" (page saved and validated)
  if (req.method === 'POST' && pathname === '/api/agent/done') {
    try {
      const body = await readBody(req);
      pushAgentEvent({ type: 'done', file: String(body.file || ''), workspaceDir: state.workspaceDir });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && pathname === '/api/shutdown') {
    sendJson(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 100);
    return;
  }

  // API: Generate Agent Brief (.pagecraft-brief.md) for Claude Code / Codex / Cursor
  if (req.method === 'POST' && pathname === '/api/brief') {
    try {
      const body = await readBody(req);
      const markdown = buildPageBrief(body);
      const briefPath = path.join(state.workspaceDir, '.pagecraft-brief.md');
      if (fs.existsSync(state.workspaceDir)) {
        fs.writeFileSync(briefPath, markdown, 'utf8');
      }
      return sendJson(res, 200, { ok: true, briefPath, markdown });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Static production build fallback (dist/)
  if (fs.existsSync(DIST_DIR)) {
    const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let full = safeJoin(DIST_DIR, cleanRel);
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      if (path.extname(cleanRel)) {
        // a missing .js/.css must 404 (serving index.html as JS breaks the app silently)
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Arquivo não encontrado: ' + cleanRel);
        return;
      }
      full = path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': cleanRel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    fs.createReadStream(full).pipe(res);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
}

setInterval(broadcastAgentStatus, 5000).unref();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[PageCraft] servidor ativo em http://127.0.0.1:${PORT}`);
  console.log(`[PageCraft] pasta observada: ${state.workspaceDir}`);
});
