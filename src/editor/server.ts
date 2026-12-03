// Small client for the PageCraft local server.
export interface WorkspaceInfo {
  workspaceDir: string;
  exists: boolean;
  files: { name: string; size: number; modifiedAt: string }[];
}

async function json<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

export const post = <T = unknown>(url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => json<T>(r));

export const getWorkspace = () => fetch('/api/workspace').then((r) => json<WorkspaceInfo>(r));
export const setWorkspace = (dir: string) => post<WorkspaceInfo>('/api/workspace', { workspaceDir: dir });
export const saveFile = (file: string, html: string) => post<{ ok: boolean; savedAt: string }>('/api/save', { file, html });

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

/** Uploads into <workspace>/.pagecraft/uploads and returns a src relative to the page. */
export async function uploadImage(file: File): Promise<string> {
  const dataUrl = await readAsDataUrl(file);
  const r = await post<{ src: string }>('/api/upload-image', { dataUrl });
  return r.src;
}

/** Diagnostic line → data/client.log on the local server. Never throws. */
export function diag(event: string, data: Record<string, unknown> = {}) {
  try {
    const body = JSON.stringify({ src: 'editor', event, ...data });
    if (!navigator.sendBeacon?.('/api/client-log', new Blob([body], { type: 'application/json' })))
      fetch('/api/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {}
}
