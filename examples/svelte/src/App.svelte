<script lang="ts">
  /**
   * Svelte 5 (runes) example for @gkzlabs/image-compression v2.0.0.
   * Minimal Starter Card — shared design system with the Workbench demo.
   */
  import {onDestroy, onMount} from 'svelte';
  import {
    ImageCompression,
    compress$,
    type CompressionProgress,
    type CompressionResult,
    type DeviceCapabilities,
    type OutputFormat,
  } from '@gkzlabs/image-compression';
  import '../../_shared/example.css';

  const svc = new ImageCompression();
  let input: HTMLInputElement | undefined = $state();
  let caps = $state<DeviceCapabilities | null>(null);
  let format = $state<OutputFormat>('image/webp');
  let quality = $state(0.85);
  let maxSizeMB = $state(0.5);
  let progress = $state<CompressionProgress | null>(null);
  let result = $state<CompressionResult | null>(null);
  let previewUrl = $state<string | null>(null);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let abort: AbortController | null = null;

  $effect(() => {
    const r = result;
    if (!r) {
      previewUrl = null;
      return;
    }
    const url = URL.createObjectURL(r.file);
    previewUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  const savedPct = $derived(
    result
      ? (((result.originalSize - result.compressedSize) / result.originalSize) * 100).toFixed(1)
      : null,
  );

  onMount(async () => {
    try {
      caps = await svc.getCapabilities();
    } catch {
      /* keep null */
    }
  });
  onDestroy(() => {
    abort?.abort();
    svc.dispose();
  });

  function dot(ok: boolean, warn = false): string {
    return ok ? 'ok' : warn ? 'warn' : 'err';
  }
  function fmtBytes(b: number): string {
    return b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;
  }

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

  async function handleFile(file: File) {
    abort?.abort();
    const ac = new AbortController();
    abort = ac;
    error = null;
    result = null;
    progress = {stage: 'decoding', percent: 0};
    try {
      for await (const evt of compress$(
        file,
        {
          format,
          quality,
          ...(maxSizeMB > 0 ? {maxSizeMB} : {}),
          signal: ac.signal,
        },
        svc,
      )) {
        if ('percent' in evt) progress = evt;
        else result = evt;
      }
    } catch (err) {
      const code = (err as {code?: string}).code;
      error = `${code ? code + ': ' : ''}${err instanceof Error ? err.message : String(err)}`;
    } finally {
      progress = null;
    }
  }

  function onFileInput(e: Event) {
    const el = e.target as HTMLInputElement;
    const f = el.files?.[0];
    if (f) void handleFile(f);
    el.value = '';
  }
  function onDrop(e: DragEvent) {
    dragging = false;
    const f = e.dataTransfer?.files?.[0];
    if (f) void handleFile(f);
  }
  async function trySample() {
    void handleFile(await createSampleFile());
  }
</script>

<main class="ic-card">
  <header class="ic-header">
    <div class="ic-brand">
      <span>@gkzlabs/image-compression</span>
      <span class="ic-badge">Svelte</span>
    </div>
    <nav class="ic-links">
      <a href="https://compress.gkz.info" target="_blank" rel="noreferrer">Full Workbench ↗</a>
      <a href="https://github.com/gkzlabs/image-compression/tree/main/examples/svelte" target="_blank" rel="noreferrer">Source</a>
    </nav>
  </header>

  {#if caps}
    <div class="ic-status">
      <span><i class="ic-dot {dot(caps.tier === 'high', caps.tier === 'mid')}"></i>{caps.tier.toUpperCase()} tier</span>
      <span><i class="ic-dot {dot(caps.hasOffscreenCanvas)}"></i>OffscreenCanvas</span>
      <span><i class="ic-dot {dot(caps.hasWorker)}"></i>Worker</span>
      <span><i class="ic-dot {dot(caps.hasWebCodecs)}"></i>WebCodecs</span>
      <span>{caps.hardwareConcurrency} cores</span>
    </div>
  {/if}

  <section class="ic-controls">
    <div class="ic-field">
      <label for="fmt">Format</label>
      <select id="fmt" bind:value={format}>
        <option value="image/webp">WebP</option>
        <option value="image/jpeg">JPEG</option>
        <option value="image/png">PNG</option>
      </select>
    </div>
    <div class="ic-field">
      <label for="q"><span>Quality</span><span>{quality.toFixed(2)}</span></label>
      <input id="q" type="range" min="0.1" max="1" step="0.05" bind:value={quality} />
    </div>
    <div class="ic-field">
      <label for="mb">Max Size (MB)</label>
      <input id="mb" type="number" min="0" step="0.1" bind:value={maxSizeMB} />
    </div>
  </section>

  <section class="ic-body">
    <div
      class="ic-dropzone {dragging ? 'dragging' : ''}"
      role="button"
      tabindex="0"
      onclick={() => input?.click()}
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') input?.click();
      }}
      ondragover={(e) => {
        e.preventDefault();
        dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={(e) => {
        e.preventDefault();
        onDrop(e);
      }}
    >
      <input bind:this={input} type="file" accept="image/*,.heic,.heif" hidden onchange={onFileInput} />
      <p>Drop an image here or click to browse</p>
      <span>Supports JPEG, PNG, WebP, HEIC</span>
      <button type="button" class="ic-btn" onclick={(e) => { e.stopPropagation(); void trySample(); }}>
        Try sample photo
      </button>
    </div>

    {#if progress}
      <div class="ic-progress">
        <span>{progress.stage} ({progress.percent}%)</span>
        <button type="button" class="ic-btn" onclick={() => abort?.abort()}>Cancel</button>
      </div>
    {/if}
    {#if error}
      <div class="ic-error">{error}</div>
    {/if}

    {#if result && previewUrl}
      <div class="ic-result">
        <img class="ic-thumb" src={previewUrl} alt={result.file.name} />
        <div class="ic-metrics">
          <div>
            {fmtBytes(result.originalSize)} → <strong>{fmtBytes(result.compressedSize)}</strong>
            <span class="ic-delta">(-{savedPct}%)</span>
          </div>
          <div class="ic-sub">
            {result.width}×{result.height} · {result.mimeType} · {Math.round(result.durationMs)} ms · {result.path}
          </div>
        </div>
        <a class="ic-btn primary" href={previewUrl} download={result.file.name}>Download</a>
      </div>
    {/if}
  </section>
</main>
