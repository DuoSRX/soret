// Decode Heme's ThumbHash (LPQA triangular DCT). The basis tables depend only
// on the aspect header and are shared by all photos of the same shape.
const bases = new Map();
function basis(size) {
  if (!bases.has(size)) {
    const table = new Float32Array(size * 7);
    for (let x = 0; x < size; x++) {
      for (let k = 0; k < 7; k++) table[x * 7 + k] = Math.cos(Math.PI * (x + .5) * k / size);
    }
    bases.set(size, table);
  }
  return bases.get(size);
}

// In the virtual grid, paint directly on the tile's reusable canvas. This
// avoids a PNG encode, data URI and a second image decode on every recycle.
export function paintThumbHash(canvas, base64) {
  if (!base64 || base64.length > 128) return false;
  let bytes;
  try { bytes = Uint8Array.from(atob(base64), x => x.charCodeAt(0)); }
  catch { return false; }
  const a = bytes[0] | bytes[1] << 8 | bytes[2] << 16;
  const b = bytes[3] | bytes[4] << 8;
  const alpha = a >>> 23;
  const long = alpha ? 5 : 7, short = b & 7;
  if (!short || short > long) return false;
  const lx = b >>> 15 ? long : short, ly = b >>> 15 ? short : long;
  const w = Math.round(32 * lx / long), h = Math.round(32 * ly / long);
  const fx = basis(w), fy = basis(h);
  let nibble = (5 + alpha) * 2;

  function channel(nx, ny, dc, scale) {
    const values = new Float32Array(w * h).fill(dc);
    for (let j = 0; j < ny; j++) {
      for (let i = j ? 0 : 1; i * ny < nx * (ny - j); i++) {
        const term = bytes[nibble >> 1] >> ((nibble & 1) * 4) & 15;
        nibble++;
        const amplitude = (term / 7.5 - 1) * scale * 2;
        if (!amplitude) continue;
        for (let y = 0; y < h; y++) {
          const v = amplitude * fy[y * 7 + j];
          for (let x = 0; x < w; x++) values[y * w + x] += v * fx[x * 7 + i];
        }
      }
    }
    return values;
  }

  const l = channel(Math.max(lx, 3), Math.max(ly, 3), (a & 63) / 63, (a >> 18 & 31) / 31);
  const p = channel(3, 3, (a >> 6 & 63) / 31.5 - 1, (b >> 3 & 63) * 1.25 / 63);
  const q = channel(3, 3, (a >> 12 & 63) / 31.5 - 1, (b >> 9 & 63) * 1.25 / 63);
  const opacity = alpha && channel(5, 5, (bytes[5] & 15) / 15, (bytes[5] >> 4) / 15);
  if (Math.ceil(nibble / 2) !== bytes.length) return false;

  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  const image = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const blue = l[i] - 2 * p[i] / 3;
    const red = (3 * l[i] - blue + q[i]) / 2;
    image.data[i * 4] = red * 255;
    image.data[i * 4 + 1] = (red - q[i]) * 255;
    image.data[i * 4 + 2] = blue * 255;
    image.data[i * 4 + 3] = alpha ? opacity[i] * 255 : 255;
  }
  ctx.putImageData(image, 0, 0);
  return true;
}

export function thumbHashToDataURL(base64) {
  const canvas = document.createElement('canvas');
  return paintThumbHash(canvas, base64) ? canvas.toDataURL() : '';
}
