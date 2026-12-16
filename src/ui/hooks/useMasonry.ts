import { useEffect, type RefObject } from "react";

/**
 * Cards flow around the wizard: beside it at the top, and across all three
 * columns once the form ends. CSS grid alone cannot wrap around an obstacle
 * with variable-height items, so each item is given a row span from its real
 * height. Below the desktop breakpoint the spans are cleared and normal flow
 * takes over.
 */
const ROW = 8;
const GAP = 12;
const DESKTOP = "(min-width: 981px)";

function gridItems(container: HTMLElement): HTMLElement[] {
  const items: HTMLElement[] = [];
  const walk = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.classList.contains("run-progress")) continue;
      if (getComputedStyle(child).display === "contents") {
        walk(child);
        continue;
      }
      items.push(child);
    }
  };
  walk(container);
  return items;
}

export function useMasonry(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const found = ref.current;
    if (!found) return;
    const container: HTMLElement = found;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(DESKTOP);
    const styled = new Set<HTMLElement>();
    const observed = new Set<HTMLElement>();
    let timer = 0;
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;

    function clear() {
      for (const el of styled) el.style.gridRowEnd = "";
      styled.clear();
    }

    function apply() {
      if (!media.matches) {
        clear();
        return;
      }
      const items = gridItems(container);
      if (resize) {
        for (const el of items) {
          if (observed.has(el)) continue;
          observed.add(el);
          resize.observe(el);
        }
        for (const el of observed) {
          if (el.isConnected) continue;
          observed.delete(el);
          resize.unobserve(el);
        }
      }
      // Read first, write second: one layout pass for every card.
      const measured = items.map((el) => {
        const rect = el.getBoundingClientRect();
        const marginBottom = parseFloat(getComputedStyle(el).marginBottom) || 0;
        return { el, height: rect.height + marginBottom };
      });
      for (const { el, height } of measured) {
        if (!height) {
          if (el.style.gridRowEnd) {
            el.style.gridRowEnd = "";
            styled.delete(el);
          }
          continue;
        }
        const span = Math.max(1, Math.ceil((height + GAP) / ROW));
        const next = `span ${span}`;
        if (el.style.gridRowEnd !== next) el.style.gridRowEnd = next;
        styled.add(el);
      }
    }

    // Coalesce bursts of mutations into one measurement, before the next paint.
    function schedule() {
      if (timer) return;
      timer = requestAnimationFrame(() => {
        timer = 0;
        apply();
      });
    }

    resize?.observe(container);
    apply();
    const mutations = new MutationObserver(schedule);
    mutations.observe(container, { childList: true, subtree: true });
    const onViewport = () => schedule();
    window.addEventListener("resize", onViewport);
    media.addEventListener?.("change", onViewport);

    return () => {
      if (timer) cancelAnimationFrame(timer);
      mutations.disconnect();
      resize?.disconnect();
      window.removeEventListener("resize", onViewport);
      media.removeEventListener?.("change", onViewport);
      clear();
    };
  }, [ref]);
}
