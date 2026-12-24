import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { SceneDocument } from './App';
import type { Mark, Note, Point } from './artReview';
import { drawMark, ink } from './reviewImage';
import { selectionBounds } from './editorSelection';
import { selectedLeafIds, layerIndex, layersOf } from './sceneLayers';
import { handles, moveHandle, type Handle, type View } from './reviewGeometry';

export type Tool = Mark['type'] | 'pan';

export function useArtwork(scene?: SceneDocument) {
  const [frame, setFrame] = useState<{ scene: SceneDocument; src?: string; message?: string }>();
  useEffect(() => {
    if (!scene) return;
    let active = true;
    import('./renderPreview')
      .then(({ renderPreview }) => renderPreview(scene, { format: 'png', maxSize: 2048, quality: 1 }))
      .then((result) => {
        if (active) setFrame({ scene, src: result.dataUrl, message: result.warnings?.join('\n') });
      })
      .catch((error) => {
        if (active) setFrame({ scene, message: String(error) });
      });
    return () => {
      active = false;
    };
  }, [scene]);
  return frame?.scene === scene ? frame : undefined;
}

type Drag = {
  pointer: number;
  start: Point;
  view: View;
  tool: Tool;
  scene: SceneDocument;
  from: Point;
  editing?: { note: Note; key: Handle; point: Point };
};
export function ReviewCanvas({
  scene,
  frame,
  label,
  view,
  setView,
  notes,
  active,
  tool,
  onMark,
  onPick,
  onAdjust,
}: {
  scene: SceneDocument;
  frame: ReturnType<typeof useArtwork>;
  label: string;
  view: View;
  setView: (v: View) => void;
  notes: Note[];
  active?: Note;
  tool: Tool;
  onMark: (mark: Mark) => void;
  onPick: (id: string) => void;
  onAdjust: (id: string, mark: Mark) => void;
}) {
  const root = useRef<HTMLDivElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });
  const drag = useRef<Drag>();
  const [draft, setDraft] = useState<Mark>();
  const { width, height } = scene.canvas;
  const scale = Math.max(0.001, Math.min((size.w - 48) / width, (size.h - 48) / height)) * view.zoom;
  const x = size.w / 2 - view.x * width * scale,
    y = size.h / 2 - view.y * height * scale;
  const bounds = useMemo(() => {
    if (!active?.targetIds.length) return;
    const index = layerIndex(layersOf(scene));
    const ids = new Set(
      selectedLeafIds(
        scene,
        active.targetIds.filter((id) => index.has(id))
      )
    );
    return selectionBounds(scene.elements.filter((e) => ids.has(e.id)));
  }, [scene, active?.targetIds]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) => setSize({ w: r.width, h: r.height }));
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const canvas = overlay.current!;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * ratio);
    canvas.height = Math.round(size.h * ratio);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    if (bounds) {
      ctx.save();
      ctx.strokeStyle = '#098e93';
      ctx.lineWidth = 2 / scale;
      ctx.setLineDash([5 / scale, 3 / scale]);
      ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
      ctx.restore();
    }
    notes.forEach((n, i) => {
      if (n !== active) drawMark(ctx, n, i + 1, 1 / scale, ink(n));
    });
    const adjusting = drag.current?.editing;
    if (active) {
      const mark = adjusting && draft ? draft : active;
      drawMark(ctx, mark, notes.indexOf(active) + 1, 1.17 / scale, '#164dc1');
      if (tool !== 'pan')
        for (const [, p] of handles(mark).slice(1)) {
          if (Math.hypot(mark.from.x - p.x, mark.from.y - p.y) * scale < 19) continue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5 / scale, 0, 2 * Math.PI);
          ctx.fillStyle = '#fff';
          ctx.fill();
          ctx.lineWidth = 2 / scale;
          ctx.strokeStyle = '#164dc1';
          ctx.stroke();
        }
    }
    if (draft && !adjusting) drawMark(ctx, draft, notes.length + 1, 1 / scale, '#164dc1');
  }, [size, x, y, scale, notes, draft, active, bounds, tool]);
  function position(e: { clientX: number; clientY: number }) {
    const r = root.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - x) / scale, y: (e.clientY - r.top - y) / scale };
  }
  function clamp(p: Point) {
    return { x: Math.max(0, Math.min(width, Math.round(p.x))), y: Math.max(0, Math.min(height, Math.round(p.y))) };
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!frame?.src || drag.current || e.button > 1) return;
    const p = position(e),
      pan = tool === 'pan' || e.button === 1 || e.altKey;
    let editing: Drag['editing'];
    if (!pan && !e.shiftKey) {
      const distance = (q: Point) => Math.hypot(q.x - p.x, q.y - p.y) * scale;
      const handle = active && handles(active).find(([k, q]) => distance(q) < (k === 'from' ? 13 : 10));
      if (active && handle) editing = { note: active, key: handle[0], point: handle[1] };
      else {
        const hit = [...notes].reverse().find((n) => distance(n.from) < 12);
        if (hit) {
          onPick(hit.id);
          return;
        }
      }
    }
    if (!editing && !pan && (p.x < 0 || p.y < 0 || p.x > width || p.y > height)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId,
      view,
      scene,
      tool: pan ? 'pan' : tool,
      start: { x: e.clientX, y: e.clientY },
      from: clamp(p),
      editing,
    };
  }
  function move(e: PointerEvent, finish = false) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    if (finish) {
      drag.current = undefined;
      setDraft(undefined);
    }
    if (d.scene !== scene) return;
    const dx = e.clientX - d.start.x,
      dy = e.clientY - d.start.y;
    if (d.tool === 'pan') {
      setView({ ...d.view, x: d.view.x - dx / (width * scale), y: d.view.y - dy / (height * scale) });
      return;
    }
    if (d.editing) {
      const { note, key, point } = d.editing;
      if (note.id !== active?.id || Math.hypot(dx, dy) < 3) {
        setDraft(undefined);
        return;
      }
      const mark = moveHandle(note, key, clamp({ x: point.x + dx / scale, y: point.y + dy / scale }));
      if (finish) onAdjust(note.id, mark);
      else setDraft(mark);
      return;
    }
    const mark = { type: d.tool, from: d.from, to: d.tool === 'point' ? d.from : clamp(position(e)) };
    if (!finish) {
      setDraft(mark);
      return;
    }
    if (mark.from.x === mark.to.x && mark.from.y === mark.to.y) mark.type = 'point';
    onMark(mark);
  }
  return (
    <div
      ref={root}
      className="review-canvas"
      data-tool={tool}
      onPointerDown={start}
      onPointerMove={(e) => move(e)}
      onPointerUp={(e) => move(e, true)}
      onLostPointerCapture={() => {
        drag.current = undefined;
        setDraft(undefined);
      }}
      onWheel={(e) => {
        if (drag.current) return;
        const zoom = Math.max(0.25, Math.min(12, view.zoom * Math.exp(-e.deltaY * 0.0015)));
        const p = position(e),
          delta = 1 - view.zoom / zoom;
        setView({ zoom, x: view.x + (p.x / width - view.x) * delta, y: view.y + (p.y / height - view.y) * delta });
      }}
    >
      {frame?.src ? (
        <img
          alt={label}
          draggable={false}
          src={frame.src}
          style={{ left: x, top: y, width: width * scale, height: height * scale }}
        />
      ) : (
        <span>{frame?.message || '…'}</span>
      )}
      <canvas ref={overlay} />
      <small title={frame?.message}>
        {label}
        {frame?.message ? ' ⚠' : ''}
      </small>
    </div>
  );
}
