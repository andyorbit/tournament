import { useCallback, useEffect, useRef, useState } from 'react';
import { api, del, mediaUrl } from '../lib/api';
import { bytes, fmtDateTime } from '../lib/format';
import type { MediaItem } from '../lib/types';
import { Icon, Modal } from './ui';
import { useApp } from '../lib/app';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

async function derive(file: File, maxW: number, quality: number): Promise<{ blob: Blob; w: number; h: number } | null> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxW / bmp.width);
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
    if (!blob || blob.type !== 'image/webp') {
      const jpg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
      return jpg ? { blob: jpg, w, h } : null;
    }
    return { blob, w, h };
  } catch {
    return null;
  }
}

async function dims(file: File) {
  try {
    const b = await createImageBitmap(file);
    return { width: b.width, height: b.height };
  } catch {
    return {};
  }
}

async function sha256(file: File) {
  if (file.size > 60e6) return undefined;
  const h = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function xhrPut(url: string, body: Blob, contentType: string, onProgress: (p: number) => void, extra: Record<string, string> = {}): { promise: Promise<void>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<void>((resolve, reject) => {
    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', contentType);
    for (const [k, v] of Object.entries(extra)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        try {
          reject(new Error(JSON.parse(xhr.responseText).message));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      }
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.onabort = () => reject(new Error('Cancelled'));
    xhr.send(body);
  });
  return { promise, abort: () => xhr.abort() };
}

interface Item {
  key: string;
  file: File;
  preview: string | null;
  progress: number;
  state: 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';
  error?: string;
  abort?: () => void;
  mediaId?: string;
}

export interface UploaderProps {
  entityType: string;
  entityId: string;
  role: 'gallery' | 'attachment' | 'showcase' | 'library';
  accept?: string;
  onDone?: (mediaIds: string[]) => void;
  label?: string;
  compact?: boolean;
  pasteTarget?: boolean;
}

/** Multi-file uploader: drag & drop, Ctrl+V paste, file picker, mobile photos, per-file progress/cancel/retry. */
export function Uploader({ entityType, entityId, role, accept = 'image/*', onDone, label = 'Add screenshots', compact, pasteTarget = true }: UploaderProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const running = useRef(0);
  const finished = useRef<string[]>([]);
  const { toast } = useApp();

  const update = (key: string, patch: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const uploadOne = useCallback(
    async (it: Item) => {
      running.current++;
      update(it.key, { state: 'uploading', progress: 0, error: undefined });
      let mediaId: string | undefined;
      try {
        const isImg = IMAGE_TYPES.includes(it.file.type);
        const meta = isImg ? await dims(it.file) : {};
        const r = await api<{ mediaId: string; uploadUrl: string; duplicateOf: string | null }>('/api/uploads', {
          body: { filename: it.file.name || 'pasted.png', size: it.file.size, mime: it.file.type || 'application/octet-stream', entityType, entityId, role, ...meta, sha256: await sha256(it.file) },
        });
        mediaId = r.mediaId;
        if (r.duplicateOf) toast(`${it.file.name}: an identical file was uploaded before — keeping both.`);
        const up = xhrPut(r.uploadUrl, it.file, it.file.type || 'application/octet-stream', (p) => update(it.key, { progress: p * 0.85 }));
        update(it.key, { abort: up.abort, mediaId });
        await up.promise;
        if (isImg) {
          for (const [name, w, q] of [
            ['thumb', 480, 0.8],
            ['medium', 1600, 0.86],
          ] as const) {
            if (it.file.type === 'image/gif' && name === 'medium') continue; // keep animation in the original
            const d = await derive(it.file, w, q);
            if (d) await xhrPut(`${r.uploadUrl}/variant/${name}`, d.blob, d.blob.type, () => {}, { 'x-width': String(d.w), 'x-height': String(d.h) }).promise;
          }
        }
        update(it.key, { progress: 0.95 });
        await api(`${r.uploadUrl}/complete`, { body: {} });
        update(it.key, { state: 'done', progress: 1 });
        finished.current.push(mediaId);
      } catch (e) {
        const msg = (e as Error).message;
        if (mediaId) await del(`/api/uploads/${mediaId}`).catch(() => {});
        update(it.key, { state: msg === 'Cancelled' ? 'cancelled' : 'error', error: msg, mediaId: undefined });
      } finally {
        running.current--;
      }
    },
    [entityId, entityType, role, toast],
  );

  // Simple queue: up to 3 concurrent uploads.
  useEffect(() => {
    const queued = items.filter((i) => i.state === 'queued');
    const slots = 3 - items.filter((i) => i.state === 'uploading').length;
    queued.slice(0, Math.max(0, slots)).forEach((q) => void uploadOne(q));
    if (items.length && items.every((i) => ['done', 'error', 'cancelled'].includes(i.state)) && finished.current.length) {
      onDone?.(finished.current);
      finished.current = [];
      const t = setTimeout(() => setItems((xs) => xs.filter((x) => x.state !== 'done')), 1500);
      return () => clearTimeout(t);
    }
  }, [items, uploadOne, onDone]);

  const add = (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.size > 0);
    setItems((xs) => [...xs, ...list.map((f, i) => ({ key: `${Date.now()}-${i}-${f.name}`, file: f, preview: IMAGE_TYPES.includes(f.type) ? URL.createObjectURL(f) : null, progress: 0, state: 'queued' as const }))]);
  };

  useEffect(() => {
    if (!pasteTarget) return;
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) {
        e.preventDefault();
        add(files.map((f, i) => (f.name ? f : new File([f], `pasted-${Date.now()}-${i}.png`, { type: f.type }))));
        toast(`Pasted ${files.length} image${files.length > 1 ? 's' : ''}`);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [pasteTarget, toast]);

  return (
    <div
      className={`dropzone ${over ? 'over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        add(e.dataTransfer.files);
      }}
    >
      <div className={compact ? 'row' : 'stack-sm'} style={compact ? { justifyContent: 'center' } : undefined}>
        {!compact && (
          <div style={{ color: 'var(--primary)', display: 'flex', justifyContent: 'center' }}>
            <Icon name="upload" size={28} />
          </div>
        )}
        <div>
          <button type="button" className="btn primary" onClick={() => inputRef.current?.click()}>
            {label}
          </button>
        </div>
        <div className="small muted">Drag files here{pasteTarget ? ', or paste with Ctrl+V' : ''}. You can select many at once.</div>
      </div>
      <input ref={inputRef} type="file" multiple accept={accept} hidden onChange={(e) => e.target.files && add(e.target.files)} />
      {items.length > 0 && (
        <div className="uploads" aria-live="polite">
          {items.map((it) => (
            <div key={it.key} className={`upl ${it.state === 'error' ? 'err' : ''}`}>
              {it.preview ? <img src={it.preview} alt="" /> : <span className="ph" />}
              <div style={{ minWidth: 0 }}>
                <div className="row between nowrap">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.file.name || 'Pasted image'}</span>
                  <span className="muted tiny">{bytes(it.file.size)}</span>
                </div>
                <div className="bar" role="progressbar" aria-valuenow={Math.round(it.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${it.file.name}`}>
                  <span style={{ width: `${Math.round(it.progress * 100)}%` }} />
                </div>
                {it.error && <div className="tiny" style={{ color: 'var(--bad)' }}>{it.error}</div>}
              </div>
              <div>
                {it.state === 'uploading' && (
                  <button className="btn sm ghost" onClick={() => it.abort?.()}>
                    Cancel
                  </button>
                )}
                {(it.state === 'error' || it.state === 'cancelled') && (
                  <button className="btn sm" onClick={() => update(it.key, { state: 'queued' })}>
                    Retry
                  </button>
                )}
                {it.state === 'done' && <Icon name="check" label="Uploaded" />}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- Gallery + lightbox ---------- */
export function Gallery({ items, style = 'masonry', onChanged, canManage }: { items: MediaItem[]; style?: 'masonry' | 'grid'; onChanged?: () => void; canManage?: (m: MediaItem) => boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!items.length) return null;
  return (
    <>
      <div className={`gallery ${style === 'grid' ? 'grid' : ''}`}>
        {items.map((m, i) => (
          <button key={m.attachment_id ?? m.id} className="shot" onClick={() => setOpen(i)} aria-label={`Open image ${i + 1} of ${items.length}${m.caption ? `: ${m.caption}` : ''}`}>
            <img src={mediaUrl(m.id, 'thumb')!} alt={m.alt_text ?? m.caption ?? 'Screenshot'} loading="lazy" width={m.variants.thumb?.w ?? m.width ?? undefined} height={m.variants.thumb?.h ?? m.height ?? undefined} />
            {m.featured ? (
              <span className="star badge solid">
                <Icon name="star" size={12} /> Cover
              </span>
            ) : null}
            {m.caption && <span className="cap">{m.caption}</span>}
          </button>
        ))}
      </div>
      {open !== null && <Lightbox items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)} onChanged={onChanged} canManage={canManage} />}
    </>
  );
}

export function Lightbox({ items, index, onIndex, onClose, onChanged, canManage }: { items: MediaItem[]; index: number; onIndex: (i: number) => void; onClose: () => void; onChanged?: () => void; canManage?: (m: MediaItem) => boolean }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [editing, setEditing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const m = items[index];
  const { toast } = useApp();
  const go = useCallback(
    (d: number) => {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      onIndex((index + d + items.length) % items.length);
    },
    [index, items.length, onIndex],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(5, z * 1.4));
      if (e.key === '-') setZoom((z) => Math.max(1, z / 1.4));
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [go, onClose, editing]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => go(1), 4000);
    return () => clearInterval(t);
  }, [playing, go]);
  if (!m) return null;
  const manage = canManage?.(m) && m.attachment_id;
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Image viewer">
      <div className="bar">
        <span className="ui small">
          {index + 1} / {items.length}
        </span>
        <span className="grow" />
        <button className="icon-btn" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause slideshow' : 'Play slideshow'} aria-pressed={playing}>
          <Icon name={playing ? 'close' : 'play'} />
        </button>
        <button className="icon-btn" onClick={() => setZoom((z) => Math.min(5, z * 1.4))} aria-label="Zoom in">
          <Icon name="zoomin" />
        </button>
        <button className="icon-btn" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} aria-label="Reset zoom">
          <Icon name="zoomout" />
        </button>
        <a className="icon-btn" href={`${mediaUrl(m.id, 'original')}?download=1`} aria-label="Download original">
          <Icon name="download" />
        </a>
        {manage && (
          <>
            <button
              className="icon-btn"
              aria-label="Set as cover image"
              onClick={async () => {
                await api(`/api/attachments/${m.attachment_id}/feature`, { body: {} });
                toast('Cover image updated');
                onChanged?.();
              }}
            >
              <Icon name="star" />
            </button>
            <button className="icon-btn" aria-label="Edit caption" onClick={() => setEditing(true)}>
              <Icon name="edit" />
            </button>
            <button
              className="icon-btn"
              aria-label="Remove image"
              onClick={async () => {
                if (!confirm('Remove this image?')) return;
                await del(`/api/attachments/${m.attachment_id}`);
                onChanged?.();
                onClose();
              }}
            >
              <Icon name="trash" />
            </button>
          </>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close viewer">
          <Icon name="close" />
        </button>
      </div>
      <div
        className="stage"
        onWheel={(e) => setZoom((z) => Math.min(5, Math.max(1, z * (e.deltaY < 0 ? 1.15 : 0.87))))}
        onPointerDown={(e) => zoom > 1 && (drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y })}
        onPointerMove={(e) => drag.current && setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })}
        onPointerUp={() => (drag.current = null)}
        onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchEnd={(e) => {
          if (!touch.current || zoom > 1) return;
          const dx = e.changedTouches[0].clientX - touch.current.x;
          if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
          touch.current = null;
        }}
        onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2.5))}
      >
        <img src={mediaUrl(m.id, zoom > 1.5 ? 'original' : 'medium')!} alt={m.alt_text ?? m.caption ?? 'Screenshot'} style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, cursor: zoom > 1 ? 'grab' : 'zoom-in' }} draggable={false} />
        {items.length > 1 && (
          <>
            <button className="nav-btn prev" onClick={() => go(-1)} aria-label="Previous image">
              ‹
            </button>
            <button className="nav-btn next" onClick={() => go(1)} aria-label="Next image">
              ›
            </button>
          </>
        )}
      </div>
      <div className="foot">
        <span>{m.caption ?? <span className="muted">No caption</span>}</span>
        <span className="muted small">
          {m.uploader ? `Uploaded by ${m.uploader}` : ''} {m.created_at ? `· ${fmtDateTime(m.created_at)}` : ''}
        </span>
      </div>
      {editing && <CaptionEditor m={m} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged?.(); }} />}
    </div>
  );
}

function CaptionEditor({ m, onClose, onSaved }: { m: MediaItem; onClose: () => void; onSaved: () => void }) {
  const [caption, setCaption] = useState(m.caption ?? '');
  const [alt, setAlt] = useState(m.alt_text ?? '');
  return (
    <Modal title="Caption and description" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await api(`/api/attachments/${m.attachment_id}`, { method: 'PUT', body: { caption, alt } });
          onSaved();
        }}
      >
        <div className="field">
          <label htmlFor="cap">Caption</label>
          <input id="cap" type="text" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={500} />
        </div>
        <div className="field">
          <label htmlFor="alt">Alternative text</label>
          <input id="alt" type="text" value={alt} onChange={(e) => setAlt(e.target.value)} maxLength={500} />
          <div className="hint">Describe what the image shows for people using screen readers.</div>
        </div>
        <button className="btn primary">Save</button>
      </form>
    </Modal>
  );
}

/* ---------- Avatar / banner cropper ---------- */
export function ImageCropper({ aspect, outW, title, onCancel, onSave }: { aspect: number; outW: number; title: string; onCancel: () => void; onSave: (blob: Blob, w: number, h: number) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const boxW = 320;
  const boxH = Math.round(boxW / aspect);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files?.[0];
      if (f && f.type.startsWith('image/')) setFile(f);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const i = new Image();
    i.onload = () => {
      setImg(i);
      setZoom(1);
      setOff({ x: 0, y: 0 });
    };
    i.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const base = img ? Math.max(boxW / img.width, boxH / img.height) : 1;
  const s = base * zoom;
  const clamp = (o: { x: number; y: number }) => (img ? { x: Math.min(0, Math.max(boxW - img.width * s, o.x)), y: Math.min(0, Math.max(boxH - img.height * s, o.y)) } : o);
  useEffect(() => {
    if (img) setOff((o) => clamp(o.x === 0 && o.y === 0 ? { x: (boxW - img.width * s) / 2, y: (boxH - img.height * s) / 2 } : o));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, zoom]);
  const save = async () => {
    if (!img) return;
    setBusy(true);
    const outH = Math.round(outW / aspect);
    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const k = outW / boxW;
    c.getContext('2d')!.drawImage(img, off.x * k, off.y * k, img.width * s * k, img.height * s * k);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', 0.9));
    if (blob) await onSave(blob, outW, outH);
    setBusy(false);
  };
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="stack">
        <div
          className="dropzone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) setFile(f);
          }}
        >
          <label className="btn" style={{ display: 'inline-flex' }}>
            Choose image
            <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => e.target.files?.[0] && setFile(e.target.files[0])} />
          </label>
          <div className="small muted" style={{ marginTop: 6 }}>
            …or drag one here, or paste with Ctrl+V. JPEG, PNG, WebP or GIF.
          </div>
        </div>
        {img && (
          <>
            <div
              style={{ width: boxW, height: boxH, overflow: 'hidden', position: 'relative', margin: '0 auto', border: '1px solid var(--primary)', cursor: 'grab', touchAction: 'none', background: '#000' }}
              onPointerDown={(e) => {
                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                dragging.current = { x: e.clientX - off.x, y: e.clientY - off.y };
              }}
              onPointerMove={(e) => dragging.current && setOff(clamp({ x: e.clientX - dragging.current.x, y: e.clientY - dragging.current.y }))}
              onPointerUp={() => (dragging.current = null)}
              aria-label="Drag to reposition"
            >
              <img src={img.src} alt="Preview" draggable={false} style={{ position: 'absolute', left: off.x, top: off.y, width: img.width * s, height: img.height * s, maxWidth: 'none' }} />
            </div>
            <div className="field">
              <label htmlFor="zoom">Zoom</label>
              <input id="zoom" type="range" min={1} max={4} step={0.01} value={zoom} onChange={(e) => setZoom(+e.target.value)} />
            </div>
            <div className="small muted">Drag the image to reposition. Arrow keys also work when the zoom slider is focused.</div>
          </>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" disabled={!img || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Upload a single already-processed blob (e.g. a cropped avatar) through the normal pipeline. */
export async function uploadBlob(blob: Blob, filename: string, entityType: string, entityId: string, role: string, w: number, h: number): Promise<string> {
  const r = await api<{ mediaId: string; uploadUrl: string }>('/api/uploads', { body: { filename, size: blob.size, mime: blob.type, entityType, entityId, role, width: w, height: h } });
  await xhrPut(r.uploadUrl, blob, blob.type, () => {}).promise;
  const file = new File([blob], filename, { type: blob.type });
  const t = await derive(file, 160, 0.85);
  if (t) await xhrPut(`${r.uploadUrl}/variant/thumb`, t.blob, t.blob.type, () => {}, { 'x-width': String(t.w), 'x-height': String(t.h) }).promise;
  await api(`${r.uploadUrl}/complete`, { body: {} });
  return r.mediaId;
}

/* ---------- Media picker (reuse library assets) ---------- */
export function MediaPicker({ onPick, onClose, title = 'Choose an image' }: { onPick: (ref: string) => void; onClose: () => void; title?: string }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<(MediaItem & { original_filename: string; category: string })[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setTimeout(async () => {
      const r = await api<{ media: (MediaItem & { original_filename: string; category: string })[] }>(`/api/media?category=image&q=${encodeURIComponent(q)}`);
      setList(r.media);
    }, 200);
    return () => clearTimeout(t);
  }, [q, tick]);
  const builtIn = ['battlefield', 'ruin', 'victory', 'frost', 'necro', 'forge', 'crest', 'trophy', 'avatar'];
  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="stack">
        <h3 className="ui small muted">Built-in artwork</h3>
        <div className="media-grid">
          {builtIn.map((b) => (
            <button key={b} className="media-tile" onClick={() => onPick(`art:${b}`)}>
              <img src={`/art/${b}.svg`} alt="" />
              <div className="meta">{b}</div>
            </button>
          ))}
        </div>
        <div className="row between">
          <h3 className="ui small muted" style={{ margin: 0 }}>
            Media library
          </h3>
          <input type="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} aria-label="Search media" />
        </div>
        <Uploader entityType="library" entityId="library" role="library" label="Upload new" compact pasteTarget={false} onDone={() => setTick((t) => t + 1)} />
        <div className="media-grid">
          {list.map((m) => (
            <button key={m.id} className="media-tile" onClick={() => onPick(`media:${m.id}`)}>
              <img src={mediaUrl(m.id, 'thumb')!} alt={m.alt_text ?? ''} loading="lazy" />
              <div className="meta">{m.caption ?? m.original_filename}</div>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
