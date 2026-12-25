/**
 * Angular 22 standalone example for @gkzlabs/image-compression v2.0.0.
 * Minimal Starter Card — shared design system with the Workbench demo.
 */
import {Component, DestroyRef, OnInit, computed, inject, signal} from '@angular/core';
import {
  ImageCompression,
  compress$,
  type CompressionProgress,
  type CompressionResult,
  type DeviceCapabilities,
  type OutputFormat,
} from '@gkzlabs/image-compression';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit {
  private readonly svc = new ImageCompression();
  private readonly destroyRef = inject(DestroyRef);
  private abort: AbortController | null = null;
  private previewUrl: string | null = null;

  caps = signal<DeviceCapabilities | null>(null);
  format = signal<OutputFormat>('image/webp');
  quality = signal(0.85);
  maxSizeMB = signal(0.5);
  progress = signal<CompressionProgress | null>(null);
  result = signal<CompressionResult | null>(null);
  previewUrlSig = signal<string | null>(null);
  error = signal<string | null>(null);
  dragging = signal(false);

  savedPct = computed(() => {
    const r = this.result();
    return r
      ? (((r.originalSize - r.compressedSize) / r.originalSize) * 100).toFixed(1)
      : null;
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.abort?.abort();
      this.svc.dispose();
      if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    });
  }

  async ngOnInit(): Promise<void> {
    try {
      this.caps.set(await this.svc.getCapabilities());
    } catch {
      /* keep null */
    }
  }

  dot(ok: boolean, warn = false): string {
    return ok ? 'ok' : warn ? 'warn' : 'err';
  }

  fmtBytes(b: number): string {
    return b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`;
  }

  onFormat(e: Event): void {
    this.format.set((e.target as HTMLSelectElement).value as OutputFormat);
  }
  onQuality(e: Event): void {
    this.quality.set(Number((e.target as HTMLInputElement).value));
  }
  onMaxSize(e: Event): void {
    this.maxSizeMB.set(Number((e.target as HTMLInputElement).value));
  }

  async createSampleFile(): Promise<File> {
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

  async onFileInput(e: Event): Promise<void> {
    const el = e.target as HTMLInputElement;
    const f = el.files?.[0];
    el.value = '';
    if (f) await this.handleFile(f);
  }

  async onDrop(e: DragEvent): Promise<void> {
    e.preventDefault();
    this.dragging.set(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) await this.handleFile(f);
  }

  async onTrySample(): Promise<void> {
    await this.handleFile(await this.createSampleFile());
  }

  cancel(): void {
    this.abort?.abort();
  }

  private clearPreview(): void {
    if (this.previewUrl) {
      URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = null;
    }
    this.previewUrlSig.set(null);
  }

  async handleFile(file: File): Promise<void> {
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    this.error.set(null);
    this.result.set(null);
    this.clearPreview();
    this.progress.set({stage: 'decoding', percent: 0});
    const maxMB = this.maxSizeMB();
    try {
      for await (const evt of compress$(
        file,
        {
          format: this.format(),
          quality: this.quality(),
          ...(maxMB > 0 ? {maxSizeMB: maxMB} : {}),
          signal: ac.signal,
        },
        this.svc,
      )) {
        if ('percent' in evt) this.progress.set(evt);
        else {
          this.result.set(evt);
          this.previewUrl = URL.createObjectURL(evt.file);
          this.previewUrlSig.set(this.previewUrl);
        }
      }
    } catch (err) {
      const code = (err as {code?: string}).code;
      this.error.set(`${code ? code + ': ' : ''}${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.progress.set(null);
    }
  }
}
