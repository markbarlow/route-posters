import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Poster } from './Poster';
import type { RenderedPoster } from '../../poster/layout';

const MIN_SCALE = 1;
const MAX_SCALE = 8;
/** Share of the window the poster fills at 100%, leaving a quiet margin of backdrop. */
const FIT = 0.94;
/** How much poster must stay on screen while panning, so it can't be dragged out of reach. */
const KEEP_PX = 48;

interface View {
  scale: number;
  /** Top-left of the poster box, in container pixels. */
  x: number;
  y: number;
}

interface Props {
  model: RenderedPoster;
  onClose: () => void;
}

/**
 * Full-window, inspect-only view of the poster. The poster is an SVG, so rather than scaling a
 * bitmap we simply make its box larger — text and hairline route strokes re-render sharp at any
 * zoom. Editing stays in the normal view; this never touches the project or the export.
 */
export function ZoomView({ model, onClose }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View | null>(null);
  const drag = useRef<{ px: number; py: number; vx: number; vy: number; moved: boolean } | null>(
    null,
  );

  const aspect = model.width / model.height;
  const fitW = Math.min(size.w * FIT, size.h * FIT * aspect);
  const fitH = fitW / aspect;

  const centered = useCallback(
    (scale: number): View => ({
      scale,
      x: (size.w - fitW * scale) / 2,
      y: (size.h - fitH * scale) / 2,
    }),
    [size, fitW, fitH],
  );

  const clamp = useCallback(
    (v: View): View => {
      const axis = (pos: number, box: number, avail: number) =>
        box <= avail ? (avail - box) / 2 : Math.min(KEEP_PX, Math.max(avail - box - KEEP_PX, pos));
      return {
        scale: v.scale,
        x: axis(v.x, fitW * v.scale, size.w),
        y: axis(v.y, fitH * v.scale, size.h),
      };
    },
    [size, fitW, fitH],
  );

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the view valid when the window resizes (and set it up once we know the size).
  useEffect(() => {
    if (size.w === 0) return;
    setView((v) => (v ? clamp(v) : centered(1)));
  }, [size, clamp, centered]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Native listener: React's onWheel is passive, and we need preventDefault to stop the page
  // behind from scrolling.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      setView((v) => {
        if (!v) return v;
        const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * Math.exp(-e.deltaY * 0.0015)));
        if (next === v.scale) return v;
        const k = next / v.scale;
        return clamp({ scale: next, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k });
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [clamp]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!view || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.zoomview__hud')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, vx: view.x, vy: view.y, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !view) return;
    const dx = e.clientX - d.px;
    const dy = e.clientY - d.py;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.moved) setView(clamp({ scale: view.scale, x: d.vx + dx, y: d.vy + dy }));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    // A plain click on the empty backdrop closes the view; a drag never does.
    if (d && !d.moved && e.target === e.currentTarget) onClose();
  };

  const reset = () => setView(centered(1));

  /** Zoom to an exact level about the middle of the window (the wheel zooms about the cursor). */
  const zoomTo = (target: number) => {
    setView((v) => {
      if (!v) return v;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, target));
      const k = next / v.scale;
      const cx = size.w / 2;
      const cy = size.h / 2;
      return clamp({ scale: next, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k });
    });
  };

  const pct = view ? Math.round(view.scale * 100) : 100;
  // While typing, show the draft; otherwise follow the live zoom level.
  const [draft, setDraft] = useState<string | null>(null);
  const cancelEdit = useRef(false);

  const commitDraft = () => {
    const n = parseInt(draft ?? '', 10);
    setDraft(null);
    if (Number.isFinite(n)) zoomTo(n / 100);
  };

  const onPctKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      commitDraft();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      // First Esc abandons the edit; it must not also close the whole view.
      e.stopPropagation();
      cancelEdit.current = true;
      setDraft(null);
      e.currentTarget.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = (e.shiftKey ? 50 : 10) * (e.key === 'ArrowUp' ? 1 : -1);
      const base = parseInt(draft ?? '', 10);
      const next = Math.min(MAX_SCALE * 100, Math.max(MIN_SCALE * 100, (Number.isFinite(base) ? base : pct) + step));
      setDraft(String(next));
      zoomTo(next / 100);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`zoomview${view && view.scale > 1 ? ' zoomview--zoomed' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Zoomed poster preview"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('.zoomview__hud')) reset();
      }}
    >
      {view ? (
        <div
          className="zoomview__poster"
          style={{ width: fitW * view.scale, height: fitH * view.scale, left: view.x, top: view.y }}
        >
          <Poster model={model} />
        </div>
      ) : null}
      <div className="zoomview__hud">
        <label className="zoomview__pct" title="Type a zoom level (100–800%). Double-click the poster to fit.">
          <input
            type="text"
            inputMode="numeric"
            aria-label="Zoom percentage"
            value={draft ?? String(pct)}
            onFocus={(e) => {
              setDraft(String(pct));
              e.currentTarget.select();
            }}
            onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 3))}
            onBlur={() => {
              if (!cancelEdit.current && draft !== null) commitDraft();
              cancelEdit.current = false;
            }}
            onKeyDown={onPctKeyDown}
          />
          %
        </label>
        <button type="button" onClick={onClose} aria-label="Close zoomed view" title="Close (Esc)">
          ✕
        </button>
      </div>
    </div>
  );
}
