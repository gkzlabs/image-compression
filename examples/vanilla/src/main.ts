/**
 * Vanilla TypeScript example for @gkzlabs/image-compression v2.0.0.
 * Minimal Starter Card — no framework, just DOM APIs.
 */
import {ImageCompression, compress$, type CompressionProgress, type CompressionResult, type DeviceCapabilities, type OutputFormat} from '@gkzlabs/image-compression';
import '../../_shared/example.css';

const fmtBytes = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;
const dot = (ok: boolean, warn = false) => (ok ? 'ok' : warn ? 'warn' : 'err');

async function createSampleFile(): Promise<File> {
  const c = document.createElement('canvas');
  c.width = 1600;
  c.height = 1200;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1d4ed8');
  grad.addColorStop(1, '#38bdf8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = `hsla(${(i * 19) % 360}, 75%, 65%, 0.25)`;
    ctx.beginPath();
    ctx.arc((i * 173) % c.width, (i * 131) % c.height, 40 + (i % 5) * 35, 0, Math.PI * 2);
    ctx.fill();
  }
  const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
  return new File([blob], 'sample-1600x1200.png', {type: 'image/png'});
}

const root = document.getElementById('app')!;
root.innerHTML = `
  <main class="ic-card">
    <header class="ic-header">
      <div class="ic-brand">
        <span>@gkzlabs/image-compression</span>
        <span class="ic-badge">Vanilla</span>
      </div>
      <nav class="ic-links">
        <a href="https://compress.gkz.info" target="_blank" rel="noreferrer">Full Workbench ↗</a>
        <a href="https://github.com/gkzlabs/image-compression/tree/main/examples/vanilla" target="_blank" rel="noreferrer">Source</a>
      </nav>
    </header>
    <div class="ic-status" id="status" hidden></div>
    <section class="ic-controls">
      <div class="ic-field">
        <label for="fmt">Format</label>
        <select id="fmt">
          <option value="image/webp">WebP</option>
          <option value="image/jpeg">JPEG</option>
          <option value="image/png">PNG</option>
        </select>
      </div>
      <div class="ic-field">
        <label for="q"><span>Quality</span><span id="q-val">0.85</span></label>
        <input id="q" type="range" min="0.1" max="1" step="0.05" value="0.85" />
      </div>
      <div class="ic-field">
        <label for="mb">Max Size (MB)</label>
        <input id="mb" type="number" min="0" step="0.1" value="0.5" />
      </div>
    </section>
    <section class="ic-body">
      <div class="ic-dropzone" id="drop" role="button" tabindex="0">
        <input id="file" type="file" accept="image/*,.heic,.heif" hidden />
        <p>Drop an image here or click to browse</p>
        <span>Supports JPEG, PNG, WebP, HEIC</span>
        <button type="button" class="ic-btn" id="sample">Try sample photo</button>
      </div>
      <div id="slot"></div>
    </section>
  </main>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $('status');
const slot = $('slot');
const drop = $('drop');
const fileInput = $<HTMLInputElement>('file');
const fmtEl = $<HTMLSelectElement>('fmt');
const qEl = $<HTMLInputElement>('q');
const qVal = $('q-val');
const mbEl = $<HTMLInputElement>('mb');

const svc = new ImageCompression();
let caps: DeviceCapabilities | null = null;
let abort: AbortController | null = null;
let previewUrl: string | null = null;
let progress: CompressionProgress | null = null;
let result: CompressionResult | null = null;
let error: string | null = null;
let dragging = false;

function renderStatus() {
  if (!caps) return;
  statusEl.hidden = false;
  statusEl.innerHTML = `
    <span><i class="ic-dot ${dot(caps.tier === 'high', caps.tier === 'mid')}"></i>${caps.tier.toUpperCase()} tier</span>
    <span><i class="ic-dot ${dot(caps.hasOffscreenCanvas)}"></i>OffscreenCanvas</span>
    <span><i class="ic-dot ${dot(caps.hasWorker)}"></i>Worker</span>
    <span><i class="ic-dot ${dot(caps.hasWebCodecs)}"></i>WebCodecs</span>
    <span>${caps.hardwareConcurrency} cores</span>`;
}

function renderSlot() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  if (result) previewUrl = URL.createObjectURL(result.file);
  const savedPct = result
    ? (((result.originalSize - result.compressedSize) / result.originalSize) * 100).toFixed(1)
    : '';
  slot.innerHTML = `
    ${progress ? `<div class="ic-progress"><span>${progress.stage} (${progress.percent}%)</span><button type="button" class="ic-btn" id="cancel">Cancel</button></div>` : ''}
    ${error ? `<div class="ic-error">${error}</div>` : ''}
    ${result && previewUrl ? `
      <div class="ic-result">
        <img class="ic-thumb" src="${previewUrl}" alt="${result.file.name}" />
        <div class="ic-metrics">
          <div>${fmtBytes(result.originalSize)} → <strong>${fmtBytes(result.compressedSize)}</strong> <span class="ic-delta">(-${savedPct}%)</span></div>
          <div class="ic-sub">${result.width}×${result.height} · ${result.mimeType} · ${Math.round(result.durationMs)} ms · ${result.path}</div>
        </div>
        <a class="ic-btn primary" href="${previewUrl}" download="${result.file.name}">Download</a>
      </div>` : ''}`;
  $('cancel')?.addEventListener('click', () => abort?.abort());
}

async function handleFile(file: File) {
  abort?.abort();
  const ac = new AbortController();
  abort = ac;
  error = null;
  result = null;
  progress = {stage: 'decoding', percent: 0};
  renderSlot();
  const format = fmtEl.value as OutputFormat;
  const quality = Number(qEl.value);
  const maxSizeMB = Number(mbEl.value);
  try {
    for await (const evt of compress$(
      file,
      {format, quality, ...(maxSizeMB > 0 ? {maxSizeMB} : {}), signal: ac.signal},
      svc,
    )) {
      if ('percent' in evt) progress = evt;
      else result = evt;
      renderSlot();
    }
  } catch (err) {
    const code = (err as {code?: string}).code;
    error = `${code ? code + ': ' : ''}${err instanceof Error ? err.message : String(err)}`;
  } finally {
    progress = null;
    renderSlot();
  }
}

drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') fileInput.click();
});
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  dragging = true;
  drop.classList.add('dragging');
});
drop.addEventListener('dragleave', () => {
  dragging = false;
  drop.classList.remove('dragging');
});
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  dragging = false;
  drop.classList.remove('dragging');
  const f = (e as DragEvent).dataTransfer?.files?.[0];
  if (f) void handleFile(f);
});
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) void handleFile(f);
  fileInput.value = '';
});
$('sample').addEventListener('click', async (e) => {
  e.stopPropagation();
  void handleFile(await createSampleFile());
});
qEl.addEventListener('input', () => (qVal.textContent = Number(qEl.value).toFixed(2)));

window.addEventListener('beforeunload', () => {
  abort?.abort();
  svc.dispose();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
});

svc
  .getCapabilities()
  .then((c) => {
    caps = c;
    renderStatus();
  })
  .catch(() => {});
