import type { Mark, Note } from './artReview';

export function drawMark(ctx: CanvasRenderingContext2D, mark: Mark, number: number, unit: number, color: string) {
  const { from: a, to: b } = mark;
  ctx.save();
  ctx.beginPath();
  if (mark.type === 'box') ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
  if (mark.type === 'arrow') {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    for (const d of [-0.48, 0.48]) {
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * unit * Math.cos(angle + d), b.y - 12 * unit * Math.sin(angle + d));
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 5 * unit;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.lineWidth = 2.6 * unit;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(a.x, a.y, 11 * unit, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2 * unit;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${number > 99 ? 10 * unit : 12 * unit}px sans-serif`;
  ctx.fillText(String(number), a.x, a.y);
  ctx.restore();
}

export const ink = (n: Note) => (n.status === 'confirmed' ? '#32715d' : n.intent === 'protect' ? '#7352ab' : '#c43442');

export function download(blob: Blob, filename: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

/** Same canvas units as hit testing; panel zoom, pan and selection never enter the export. */
export async function annotatedPng(src: string, width: number, height: number, notes: Note[], labels: string[]) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(2048 / Math.max(width, height), Math.max(1, 720 / Math.max(width, height)));
  const w = Math.round(width * scale),
    h = Math.round(height * scale);
  canvas.width = Math.max(w + 40, 640);
  const ctx = canvas.getContext('2d')!;
  ctx.font = '16px sans-serif';
  const legend = labels.flatMap((text, i) => {
    const rows: string[] = [];
    let line = `${i + 1}. `;
    for (const char of text.replace(/\s+/g, ' ')) {
      if (ctx.measureText(line + char).width > canvas.width - 60) {
        if (rows.length === 1) {
          line += '…';
          break;
        }
        rows.push(line);
        line = '    ';
      }
      line += char;
    }
    return [...rows, line].map((line) => ({ line, color: ink(notes[i]) }));
  });
  canvas.height = h + 40 + legend.length * 25;
  ctx.fillStyle = '#f5f8f4';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate((canvas.width - w) / 2, 20);
  ctx.drawImage(image, 0, 0, w, h);
  ctx.scale(scale, scale);
  notes.forEach((n, i) => drawMark(ctx, n, i + 1, 1.25 / scale, ink(n)));
  ctx.restore();
  ctx.font = '16px sans-serif';
  legend.forEach(({ line, color }, i) => {
    ctx.fillStyle = color;
    ctx.fillText(line, 20, h + 57 + i * 25);
  });
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  if (!blob) throw new Error('PNG encoding failed');
  download(blob, 'art-review.png');
}
