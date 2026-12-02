import { useRef, useState } from "react";

/**
 * Lets a dialog be moved by dragging its header. Returns props for the header
 * and a style for the dialog. Clicks on controls inside the header still work.
 */
export function useDraggable() {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const start = useRef<{ px: number; py: number; x: number; y: number; rect: DOMRect } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, select, textarea, a, label")) return;
    const dialog = e.currentTarget.parentElement ?? e.currentTarget;
    start.current = { px: e.clientX, py: e.clientY, x: offset.x, y: offset.y, rect: dialog.getBoundingClientRect() };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s) return;
    // Keep the header on screen so the dialog can always be dragged back.
    const { rect } = s;
    const dx = Math.max(80 - rect.right, Math.min(window.innerWidth - 80 - rect.left, e.clientX - s.px));
    const dy = Math.max(-rect.top, Math.min(window.innerHeight - 60 - rect.top, e.clientY - s.py));
    setOffset({ x: s.x + dx, y: s.y + dy });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    start.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return {
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onDoubleClick: () => setOffset({ x: 0, y: 0 }),
    },
    style: { transform: `translate(${offset.x}px, ${offset.y}px)` } as React.CSSProperties,
  };
}
