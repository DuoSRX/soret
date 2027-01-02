// Compute RGB/luma histogram and clipping counts from RGBA pixels.
// When clipInPlace is true, also transform `data` into clipping warning pixels
// in the same pass (red for highlights, blue for shadows, transparent otherwise).
export function histogramFromPixels(data, clipInPlace = false) {
  const bins = () => new Uint32Array(256);
  const h = { r: bins(), g: bins(), b: bins(), luma: bins(), clipped_shadows: 0, clipped_highlights: 0 };
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    h.r[r]++;
    h.g[g]++;
    h.b[b]++;
    h.luma[Math.round(.2126 * r + .7152 * g + .0722 * b)]++;
    const hi = r === 255 || g === 255 || b === 255;
    const lo = !r || !g || !b;
    if (lo) h.clipped_shadows++;
    if (hi) h.clipped_highlights++;
    if (clipInPlace) {
      if (hi) {
        data[i] = 255;
        data[i + 1] = data[i + 2] = 0;
      } else if (lo) {
        data[i] = data[i + 1] = 0;
        data[i + 2] = 255;
      } else data[i + 3] = 0;
    }
  }
  return h;
}

// Server JPEGs have no side channel. Count the actually displayed sRGB pixels
// for those frames, using the same any-channel clipping rule as heme.develop.
// When clipTarget is passed, populate that clipping canvas from the same single
// getImageData readback so clipping mode never reads the decoded JPEG twice.
export function jpegHistogram(image, clipTarget = null) {
  const width = image.naturalWidth, height = image.naturalHeight;
  const canvas = clipTarget || document.createElement('canvas');
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const frame = ctx.getImageData(0, 0, width, height);
  const h = histogramFromPixels(frame.data, Boolean(clipTarget));
  if (clipTarget) ctx.putImageData(frame, 0, 0);
  else canvas.width = canvas.height = 0;
  return h;
}

export function paintHistogram(histogram) {
  const canvas = document.querySelector('#histogram');
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  for (const end of ['shadows', 'highlights']) {
    const dot = document.querySelector('#clip-' + end);
    const count = histogram?.['clipped_' + end] || 0;
    dot.classList.toggle('clipped', count > 0);
    dot.title = count.toLocaleString() + ' pixels with clipped ' + end;
  }
  if (!histogram) return;
  const channels = { r: '#ff524d', g: '#50dd91', b: '#468aff', luma: '#f2f4ff' };
  const peak = Math.max(1, ...histogram.r, ...histogram.g, ...histogram.b, ...histogram.luma);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.lineWidth = 2.5;
  for (const [name, color] of Object.entries(channels)) {
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const y = height - Math.sqrt(histogram[name][i] / peak) * (height - 8);
      ctx.lineTo((i + .5) * width / 256, y);
    }
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.globalAlpha = name === 'luma' ? .85 : .65;
    ctx.stroke();
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.globalAlpha = name === 'luma' ? .1 : .45;
    ctx.fill();
  }
  ctx.restore();
}
