import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";

interface Row {
  el: HTMLElement;
  top: number;
  bottom: number;
  height: number;
}

const glide = "transform 155ms cubic-bezier(.22,1,.36,1)";

function edgeSpeed(y: number, bounds: DOMRect): number {
  const edge = Math.min(44, bounds.height / 4);
  if (!edge) return 0;
  if (y < bounds.top + edge) return -Math.min(1, (bounds.top + edge - y) / edge);
  return Math.max(0, Math.min(1, (y - bounds.bottom + edge) / edge));
}

/** A pointer release after a drag must not open the grip's click menu, even if Escape cancelled the drag. */
function ignoreReleaseClick(handle: HTMLButtonElement): void {
  const guard = new AbortController();
  const options = { capture: true, signal: guard.signal };
  window.addEventListener("pointerdown", () => guard.abort(), { ...options, once: true });
  window.addEventListener("click", (event) => {
    if (event.detail === 0) return;
    if (event.composedPath().includes(handle)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    guard.abort();
  }, options);
}

export function useHarnessDrag(listRef: RefObject<HTMLDivElement | null>, ids: readonly string[], onCommit: (order: string[]) => void) {
  const abort = useRef<(() => void) | null>(null);
  const commit = useRef(onCommit);
  useLayoutEffect(() => { commit.current = onCommit; }, [onCommit]);
  const signature = ids.join("|");
  useEffect(() => () => abort.current?.(), [signature]);

  return useCallback((event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    const list = listRef.current;
    if (!list || abort.current || event.button !== 0 || event.isPrimary === false) return;
    const handle = event.currentTarget;
    const scroll = list.closest<HTMLElement>(".settings-body");
    const elements = Array.from(list.querySelectorAll<HTMLElement>(":scope > .hcard"));
    const order = elements.map((el) => el.dataset.harnessId!);
    const from = order.indexOf(id);
    if (!scroll || from < 0 || elements.length < 2) return;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const rows: Row[] = elements.map((el) => {
      for (const a of el.getAnimations?.() ?? []) if (a.id === "hcard-drag-move" || a.id === "hcard-key-move") a.cancel();
      const { top, bottom, height } = el.getBoundingClientRect();
      return { el, top, bottom, height };
    });
    const card = rows[from]!;
    const initialScroll = scroll.scrollTop;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    let y = startY;
    let active = false;
    let finished = false;
    let frame = 0;
    let to = from;
    let precedingFrame = 0;

    function position(): void {
      const dy = Math.min(rows.at(-1)!.bottom - card.bottom, Math.max(rows[0]!.top - card.top, y - startY + scroll!.scrollTop - initialScroll));
      to = from;
      if (dy > 0) {
        for (let i = from + 1; i < rows.length; i++) {
          const row = rows[i]!;
          if (card.bottom + dy < row.top + row.height / 2) break;
          to = i;
        }
      } else {
        for (let i = from - 1; i >= 0; i--) {
          const row = rows[i]!;
          if (card.top + dy > row.top + row.height / 2) break;
          to = i;
        }
      }
      rows.forEach((row, index) => {
        let offset = 0;
        if (index === from) offset = dy;
        else if (index > from && index <= to) offset = -card.height;
        else if (index < from && index >= to) offset = card.height;
        const value = offset ? `translateY(${offset}px)` : "";
        if (row.el.style.transform !== value) row.el.style.transform = value;
      });
    }

    function tick(time: number): void {
      frame = 0;
      if (!active || finished) return;
      const intensity = edgeSpeed(y, scroll!.getBoundingClientRect());
      const previous = scroll!.scrollTop;
      const delta = precedingFrame ? Math.min(32, time - precedingFrame) : 16;
      precedingFrame = time;
      if (intensity) scroll!.scrollTop += Math.sign(intensity) * Math.ceil(intensity * intensity * delta * .75);
      position();
      if (scroll!.scrollTop !== previous) frame = requestAnimationFrame(tick);
    }

    function requestFrame(): void {
      if (active && !frame) frame = requestAnimationFrame(tick);
    }

    function move(e: PointerEvent): void {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      if (!active) {
        if (Math.abs(y - startY) < 4) return;
        active = true;
        list!.dataset.sorting = "";
        card.el.dataset.dragging = "";
        for (const row of rows) row.el.style.transition = row === card || reduce ? "none" : glide;
      }
      e.preventDefault();
      requestFrame();
    }

    function finish(drop: boolean, animate = true): void {
      if (finished) return;
      finished = true;
      abort.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancelled, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
      handle.removeEventListener("lostpointercapture", cancelled);
      scroll!.removeEventListener("scroll", requestFrame);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      if (!active) return;
      if (drop) position();
      const before = animate && !reduce ? rows.map((row) => row.el.getBoundingClientRect().top) : [];
      for (const row of rows) {
        row.el.style.transition = "none";
        row.el.style.transform = "";
      }
      delete list!.dataset.sorting;
      delete card.el.dataset.dragging;
      if (drop && from !== to) {
        const next = [...order];
        next.splice(from, 1);
        next.splice(to, 0, id);
        flushSync(() => commit.current(next));
      }
      rows.forEach((row, index) => {
        const top = row.el.getBoundingClientRect().top;
        row.el.style.transition = "";
        const old = before[index];
        if (old === undefined || !row.el.animate || Math.abs(old - top) < 0.5) return;
        row.el.animate([{ transform: `translateY(${old - top}px)` }, { transform: "none" }], { id: "hcard-drag-move", duration: 155, easing: "cubic-bezier(.22,1,.36,1)" });
      });
      ignoreReleaseClick(handle);
      if (drop && document.activeElement === document.body) handle.focus({ preventScroll: true });
    }
    function up(e: PointerEvent): void {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      finish(true);
    }
    function cancelled(e: PointerEvent): void {
      if (e.pointerId === pointerId) finish(false);
    }
    function cancel(): void { finish(false); }
    function key(e: KeyboardEvent): void {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    }
    abort.current = () => finish(false, false);
    window.addEventListener("pointermove", move, { capture: true, passive: false });
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancelled, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
    handle.addEventListener("lostpointercapture", cancelled);
    scroll.addEventListener("scroll", requestFrame, { passive: true });
    if (handle.setPointerCapture) {
      try { handle.setPointerCapture(pointerId); } catch { /* Window listeners still own this pointer. */ }
    }
  }, [listRef]);
}
