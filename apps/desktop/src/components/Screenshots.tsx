/**
 * Attach screenshots: choose files, drop them, or paste (Ctrl+V) while typing. Big pictures are shrunk first so they upload fast and the
 * agent reads them quickly. With a task id the pictures belong to that task; without one they are staged for a coding task.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api } from '../api.ts';
import { ApiError } from '../api.ts';
import { KEEP_AS_IS_BYTES, MAX_UPLOAD_BYTES, base64Of, fitSize, isUsableImage } from '../brief.ts';
import { friendlyError } from '../errors.ts';
import { Icon } from './Icon.tsx';

export interface Shot { id: string; name: string; dataUrl?: string }

const readAsDataUrl = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error('Could not read that image.'));
  r.readAsDataURL(blob);
});

/** The picture as a data address, shrunk to a sensible size when it is large. */
export async function prepareImage(file: File): Promise<{ name: string; dataUrl: string }> {
  if (!isUsableImage(file)) throw new Error('Only PNG, JPEG, WebP and GIF images can be attached.');
  if (file.size <= KEEP_AS_IS_BYTES) return { name: file.name || 'screenshot.png', dataUrl: await readAsDataUrl(file) };
  const bmp = await createImageBitmap(file);
  const { w, h } = fitSize(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
  if (!blob || blob.size > MAX_UPLOAD_BYTES) throw new Error('That image is too large even after shrinking it. Use a smaller screenshot.');
  return { name: (file.name || 'screenshot').replace(/\.[^.]*$/, '') + '.jpg', dataUrl: await readAsDataUrl(blob) };
}

export function useScreenshots(api: Api, taskId?: string) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  // A task's saved screenshots load once; staged ones start empty.
  useEffect(() => {
    setShots([]);
    if (!taskId) return;
    void (async () => {
      try {
        const metas = await api.attachments(taskId);
        const full = await Promise.all(metas.map((m) => api.attachment(m.id).then((a) => ({ id: a.id, name: a.name, dataUrl: a.dataUrl })).catch(() => ({ id: m.id, name: m.name }))));
        if (live.current) setShots(full);
      } catch (e) { if (live.current) setError(e instanceof ApiError ? friendlyError(e.message) : e instanceof Error ? e.message : String(e)); }
    })();
  }, [api, taskId]);

  const add = useCallback(async (files: File[]) => {
    const images = files.filter(isUsableImage);
    if (images.length === 0) { if (files.length) setError('Only PNG, JPEG, WebP and GIF images can be attached.'); return; }
    setBusy(true);
    setError(null);
    try {
      for (const f of images) {
        const p = await prepareImage(f);
        const meta = await api.uploadAttachment({ name: p.name, dataBase64: base64Of(p.dataUrl), ...(taskId ? { taskId } : {}) });
        if (live.current) setShots((s) => [...s, { id: meta.id, name: meta.name, dataUrl: p.dataUrl }]);
      }
    } catch (e) {
      if (live.current) setError(e instanceof ApiError ? friendlyError(e.message) : e instanceof Error ? e.message : String(e));
    } finally {
      if (live.current) setBusy(false);
    }
  }, [api, taskId]);

  const remove = useCallback(async (id: string) => {
    setError(null);
    try {
      await api.deleteAttachment(id);
      if (live.current) setShots((s) => s.filter((x) => x.id !== id));
    } catch (e) { if (live.current) setError(e instanceof Error ? e.message : String(e)); }
  }, [api]);

  /** Forget the staged pictures once a coding task has taken them. */
  const clear = useCallback(() => setShots([]), []);

  /** For onPaste on a container: pasted images are attached; pasted text is left alone. */
  const onPaste = useCallback((e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter(isUsableImage);
    if (files.length) { e.preventDefault(); void add(files); }
  }, [add]);

  return { shots, ids: shots.map((s) => s.id), busy, error, add, remove, clear, onPaste };
}

export type ScreenshotState = ReturnType<typeof useScreenshots>;

export function ScreenshotStrip({ state, label = 'Screenshots' }: { state: ScreenshotState; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div className={`shots${over ? ' over' : ''}`} role="group" aria-label={label}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void state.add(Array.from(e.dataTransfer.files)); }}>
      <div className="shots-head">
        <button type="button" className="ghost small" disabled={state.busy} onClick={() => input.current?.click()}><Icon name="plus" size={16} /> {state.busy ? 'Adding…' : 'Add screenshot'}</button>
        <span className="muted small">or drop images here, or paste with Ctrl+V. The agent can see them.</span>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={(e) => { void state.add(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      </div>
      {state.shots.length > 0 && (
        <ul className="shots-list">
          {state.shots.map((s) => (
            <li key={s.id}>
              {s.dataUrl ? <img src={s.dataUrl} alt={s.name} /> : <span className="shot-missing">{s.name}</span>}
              <button type="button" className="ghost small shot-x" aria-label={`Remove ${s.name}`} onClick={() => void state.remove(s.id)}>×</button>
            </li>
          ))}
        </ul>
      )}
      {state.error && <div className="error small" role="alert">{state.error}</div>}
    </div>
  );
}
