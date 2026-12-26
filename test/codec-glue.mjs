// Test-only codec glue module served same-origin to the browser smoke harness.
let calls = 0;

export function check_dimensions() {}

export function encode_jpeg(rgba, width, height, quality) {
  calls++;
  globalThis.__IC_CODEC_CALLS = calls;
  if (!rgba || rgba.length !== width * height * 4) throw new Error('bad rgba dimensions');
  return new Uint8Array(Math.max(1, Math.round(quality)));
}

export function decode_heic(bytes) {
  if (!bytes || bytes.length === 0) throw new Error('empty heic');
  const data = new Uint8ClampedArray(4 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 200;
    data[i + 3] = 255;
  }
  return {data, width: 2, height: 2};
}

export async function decode_heic_bitmap(bytes) {
  if (!bytes || bytes.length === 0) throw new Error('empty heic');
  const data = new Uint8ClampedArray(4 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 200;
    data[i + 3] = 255;
  }
  return createImageBitmap(new ImageData(data, 2, 2));
}
