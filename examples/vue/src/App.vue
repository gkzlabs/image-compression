<template>
  <main class="ic-card">
    <header class="ic-header">
      <div class="ic-brand">
        <span>@gkzlabs/image-compression</span>
        <span class="ic-badge">Vue</span>
      </div>
      <nav class="ic-links">
        <a href="https://compress.gkz.info" target="_blank" rel="noreferrer">Full Workbench ↗</a>
        <a href="https://github.com/gkzlabs/image-compression/tree/main/examples/vue" target="_blank" rel="noreferrer">Source</a>
      </nav>
    </header>

    <div v-if="caps" class="ic-status">
      <span><i class="ic-dot" :class="dot(caps.tier === 'high', caps.tier === 'mid')" />{{ caps.tier.toUpperCase() }} tier</span>
      <span><i class="ic-dot" :class="dot(caps.hasOffscreenCanvas)" />OffscreenCanvas</span>
      <span><i class="ic-dot" :class="dot(caps.hasWorker)" />Worker</span>
      <span><i class="ic-dot" :class="dot(caps.hasWebCodecs)" />WebCodecs</span>
      <span>{{ caps.hardwareConcurrency }} cores</span>
    </div>

    <section class="ic-controls">
      <div class="ic-field">
        <label for="fmt">Format</label>
        <select id="fmt" v-model="format">
          <option value="image/webp">WebP</option>
          <option value="image/jpeg">JPEG</option>
          <option value="image/png">PNG</option>
        </select>
      </div>
      <div class="ic-field">
        <label for="q"><span>Quality</span><span>{{ quality.toFixed(2) }}</span></label>
        <input id="q" type="range" min="0.1" max="1" step="0.05" v-model.number="quality" />
      </div>
      <div class="ic-field">
        <label for="mb">Max Size (MB)</label>
        <input id="mb" type="number" min="0" step="0.1" v-model.number="maxSizeMB" />
      </div>
    </section>

    <section class="ic-body">
      <div
        class="ic-dropzone"
        :class="{ dragging }"
        role="button"
        tabindex="0"
        @click="input?.click()"
        @keydown.enter.prevent="input?.click()"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="onDrop"
      >
        <input ref="input" type="file" accept="image/*,.heic,.heif" hidden @change="onFileInput" />
        <p>Drop an image here or click to browse</p>
        <span>Supports JPEG, PNG, WebP, HEIC</span>
        <button type="button" class="ic-btn" @click.stop="trySample">Try sample photo</button>
      </div>

      <div v-if="progress" class="ic-progress">
        <span>{{ progress.stage }} ({{ progress.percent }}%)</span>
        <button type="button" class="ic-btn" @click="abort?.abort()">Cancel</button>
      </div>
      <div v-if="error" class="ic-error">{{ error }}</div>

      <div v-if="result && previewUrl" class="ic-result">
        <img class="ic-thumb" :src="previewUrl" :alt="result.file.name" />
        <div class="ic-metrics">
          <div>
            {{ fmtBytes(result.originalSize) }} → <strong>{{ fmtBytes(result.compressedSize) }}</strong>
            <span class="ic-delta">(-{{ savedPct }}%)</span>
          </div>
          <div class="ic-sub">
            {{ result.width }}×{{ result.height }} · {{ result.mimeType }} ·
            {{ Math.round(result.durationMs) }} ms · {{ result.path }}
          </div>
        </div>
        <a class="ic-btn primary" :href="previewUrl" :download="result.file.name">Download</a>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
/**
 * Vue 3 example for @gkzlabs/image-compression v2.0.0.
 * Minimal Starter Card — shared design system with the Workbench demo.
 */
import {computed, onMounted, onUnmounted, ref, watch} from 'vue';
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
const input = ref<HTMLInputElement | null>(null);
const caps = ref<DeviceCapabilities | null>(null);
const format = ref<OutputFormat>('image/webp');
const quality = ref(0.85);
const maxSizeMB = ref(0.5);
const progress = ref<CompressionProgress | null>(null);
const result = ref<CompressionResult | null>(null);
const previewUrl = ref<string | null>(null);
const error = ref<string | null>(null);
const dragging = ref(false);
let abort: AbortController | null = null;

onMounted(async () => {
  try {
    caps.value = await svc.getCapabilities();
  } catch {
    /* keep null */
  }
});
onUnmounted(() => {
  abort?.abort();
  svc.dispose();
});

watch(result, (r, _old, onCleanup) => {
  if (!r) return;
  const url = URL.createObjectURL(r.file);
  previewUrl.value = url;
  onCleanup(() => {
    if (previewUrl.value === url) previewUrl.value = null;
    URL.revokeObjectURL(url);
  });
});

const savedPct = computed(() =>
  result.value
    ? (((result.value.originalSize - result.value.compressedSize) / result.value.originalSize) * 100).toFixed(1)
    : null,
);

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
  error.value = null;
  result.value = null;
  progress.value = {stage: 'decoding', percent: 0};
  try {
    for await (const evt of compress$(
      file,
      {
        format: format.value,
        quality: quality.value,
        ...(maxSizeMB.value > 0 ? {maxSizeMB: maxSizeMB.value} : {}),
        signal: ac.signal,
      },
      svc,
    )) {
      if ('percent' in evt) progress.value = evt;
      else result.value = evt;
    }
  } catch (err) {
    const code = (err as {code?: string}).code;
    error.value = `${code ? code + ': ' : ''}${err instanceof Error ? err.message : String(err)}`;
  } finally {
    progress.value = null;
  }
}

function onFileInput(e: Event) {
  const el = e.target as HTMLInputElement;
  const f = el.files?.[0];
  if (f) void handleFile(f);
  el.value = '';
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  const f = e.dataTransfer?.files?.[0];
  if (f) void handleFile(f);
}

async function trySample() {
  void handleFile(await createSampleFile());
}
</script>
