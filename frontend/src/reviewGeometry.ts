import type { Mark, Point } from './artReview';

// Center in fractions of the artwork, so a split view can change the fit scale
// without changing which part of the artwork the reviewer is looking at.
export type View = Point & { zoom: number };
export const fit: View = { zoom: 1, x: 0.5, y: 0.5 };
type CanvasSize = { width: number; height: number };
export function focusMark(view: View, mark: Mark, canvas: CanvasSize): View {
  if (view.zoom <= 1) return { ...fit, zoom: view.zoom };
  const center = (a: number, b: number, dimension: number) => {
    const edge = 0.5 / view.zoom;
    return Math.min(1 - edge, Math.max(edge, (a + b) / (2 * dimension)));
  };
  return {
    zoom: view.zoom,
    x: center(mark.from.x, mark.to.x, canvas.width),
    y: center(mark.from.y, mark.to.y, canvas.height),
  };
}

export type Handle = 'from' | 'to' | 'fromX' | 'fromY';
export function handles(mark: Mark): [Handle, Point][] {
  const { from, to } = mark;
  const list: [Handle, Point][] = [['from', from]];
  if (mark.type !== 'point') list.push(['to', to]);
  if (mark.type === 'box') list.push(['fromX', { x: from.x, y: to.y }], ['fromY', { x: to.x, y: from.y }]);
  return list;
}

export function moveHandle(mark: Mark, key: Handle, p: Point): Mark {
  const { type, from, to } = mark;
  if (type === 'point') return { type, from: p, to: p };
  if (key === 'from') return { type, from: p, to };
  if (key === 'to') return { type, from, to: p };
  if (key === 'fromX') return { type, from: { ...from, x: p.x }, to: { ...to, y: p.y } };
  return { type, from: { ...from, y: p.y }, to: { ...to, x: p.x } };
}
