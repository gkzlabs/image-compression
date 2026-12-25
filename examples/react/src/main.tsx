/**
 * React example for @gkzlabs/image-compression v2.0.0.
 * Minimal Starter Card — shared design system with the Workbench demo.
 */
import {useEffect, useRef, useState} from 'react';
import ReactDOM from 'react-dom/client';
import {
  ImageCompression,
  compress$,
  type CompressionProgress,
  type CompressionResult,
  type DeviceCapabilities,
  type OutputFormat,
} from '@gkzlabs/image-compression';
import '../../_shared/example.css';

const fmtBytes = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;

/** Zero-asset sample: 1600×1200 PNG generated on a canvas. */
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

function CompressorDemo() {
  const svcRef = useRef<ImageCompression | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [caps, setCaps] = useState<DeviceCapabilities | null>(null);
  const [format, setFormat] = useState<OutputFormat>('image/webp');
  const [quality, setQuality] = useState(0.85);
  const [maxSizeMB, setMaxSizeMB] = useState(0.5);
  const [progress, setProgress] = useState<CompressionProgress | null>(null);
  const [result, setResult] = useState<CompressionResult | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const svc = new ImageCompression();
    svcRef.current = svc;
    svc.getCapabilities().then(setCaps).catch(() => {});
    return () => {
      abortRef.current?.abort();
      svc.dispose();
    };
  }, []);

  useEffect(() => {
    if (!result) return;
    const url = URL.createObjectURL(result.file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);

  async function handleFile(file: File) {
    const svc = svcRef.current;
    if (!svc) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setError(null);
    setResult(null);
    setProgress({stage: 'decoding', percent: 0});
    try {
      for await (const evt of compress$(
        file,
        {format, quality, ...(maxSizeMB > 0 ? {maxSizeMB} : {}), signal: ac.signal},
        svc,
      )) {
        if ('percent' in evt) setProgress(evt);
        else setResult(evt);
      }
    } catch (err) {
      const code = (err as {code?: string}).code;
      setError(`${code ? code + ': ' : ''}${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProgress(null);
    }
  }

  const savedPct = result
    ? (((result.originalSize - result.compressedSize) / result.originalSize) * 100).toFixed(1)
    : null;

  return (
    <main className="ic-card">
      <header className="ic-header">
        <div className="ic-brand">
          <span>@gkzlabs/image-compression</span>
          <span className="ic-badge">React</span>
        </div>
        <nav className="ic-links">
          <a href="https://compress.gkz.info" target="_blank" rel="noreferrer">Full Workbench ↗</a>
          <a href="https://github.com/gkzlabs/image-compression/tree/main/examples/react" target="_blank" rel="noreferrer">Source</a>
        </nav>
      </header>

      {caps && (
        <div className="ic-status">
          <span><i className={`ic-dot ${caps.tier === 'high' ? 'ok' : caps.tier === 'mid' ? 'warn' : 'err'}`} />{caps.tier.toUpperCase()} tier</span>
          <span><i className={`ic-dot ${caps.hasOffscreenCanvas ? 'ok' : 'err'}`} />OffscreenCanvas</span>
          <span><i className={`ic-dot ${caps.hasWorker ? 'ok' : 'err'}`} />Worker</span>
          <span><i className={`ic-dot ${caps.hasWebCodecs ? 'ok' : 'err'}`} />WebCodecs</span>
          <span>{caps.hardwareConcurrency} cores</span>
        </div>
      )}

      <section className="ic-controls">
        <div className="ic-field">
          <label htmlFor="fmt">Format</label>
          <select id="fmt" value={format} onChange={(e) => setFormat(e.target.value as OutputFormat)}>
            <option value="image/webp">WebP</option>
            <option value="image/jpeg">JPEG</option>
            <option value="image/png">PNG</option>
          </select>
        </div>
        <div className="ic-field">
          <label htmlFor="q"><span>Quality</span><span>{quality.toFixed(2)}</span></label>
          <input id="q" type="range" min={0.1} max={1} step={0.05} value={quality}
            onChange={(e) => setQuality(Number(e.target.value))} />
        </div>
        <div className="ic-field">
          <label htmlFor="mb">Max Size (MB)</label>
          <input id="mb" type="number" min={0} step={0.1} value={maxSizeMB}
            onChange={(e) => setMaxSizeMB(Number(e.target.value))} />
        </div>
      </section>

      <section className="ic-body">
        <div
          className={`ic-dropzone${dragging ? ' dragging' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files[0];
            if (f) void handleFile(f);
          }}
        >
          <input ref={inputRef} type="file" accept="image/*,.heic,.heif" hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }} />
          <p>Drop an image here or click to browse</p>
          <span>Supports JPEG, PNG, WebP, HEIC</span>
          <button type="button" className="ic-btn"
            onClick={async (e) => { e.stopPropagation(); void handleFile(await createSampleFile()); }}>
            Try sample photo
          </button>
        </div>

        {progress && (
          <div className="ic-progress">
            <span>{progress.stage} ({progress.percent}%)</span>
            <button type="button" className="ic-btn" onClick={() => abortRef.current?.abort()}>Cancel</button>
          </div>
        )}
        {error && <div className="ic-error">{error}</div>}

        {result && previewUrl && (
          <div className="ic-result">
            <img className="ic-thumb" src={previewUrl} alt={result.file.name} />
            <div className="ic-metrics">
              <div>
                {fmtBytes(result.originalSize)} → <strong>{fmtBytes(result.compressedSize)}</strong>{' '}
                <span className="ic-delta">(-{savedPct}%)</span>
              </div>
              <div className="ic-sub">
                {result.width}×{result.height} · {result.mimeType} · {Math.round(result.durationMs)} ms · {result.path}
              </div>
            </div>
            <a className="ic-btn primary" href={previewUrl} download={result.file.name}>Download</a>
          </div>
        )}
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('app')!).render(<CompressorDemo />);
