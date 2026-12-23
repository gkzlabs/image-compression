/**
 * v1.6.0 — `.d.ts` compatibility harness (TypeScript 5.2+ / 5.9 with
 * `lib: [..., "ESNext.Disposable"]`): `using` must work on both disposable
 * types.
 */
import { ImageCompression, toPictureSet } from '../dist/index.js';

async function check(file: File): Promise<void> {
  {
    using svc = new ImageCompression();
    void svc;
  }
  {
    using set = await toPictureSet(file, {});
    const revoked: boolean = set.revoked;
    void revoked;
  }
}

void check;
