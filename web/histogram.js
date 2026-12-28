// Server JPEGs have no side channel. Count the actually displayed sRGB pixels
// for those frames, using the same any-channel clipping rule as heme.develop.
export function jpegHistogram(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const bins = () => new Uint32Array(256);
  const h = { r: bins(), g: bins(), b: bins(), luma: bins(), clipped_shadows: 0, clipped_highlights: 0 };
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    h.r[r]++;
    h.g[g]++;
    h.b[b]++;
    h.luma[Math.round(.2126 * r + .7152 * g + .0722 * b)]++;
    if (!r || !g || !b) h.clipped_shadows++;
    if (r === 255 || g === 255 || b === 255) h.clipped_highlights++;
  }
  canvas.width = canvas.height = 0;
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
