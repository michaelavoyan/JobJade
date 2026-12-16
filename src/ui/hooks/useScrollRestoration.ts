import { useEffect } from "react";
import { readSession } from "../storage.ts";

const PREFIX = "jobjade.scroll.v1";

function keyForLocation(): string {
  return `${PREFIX}:${window.location.pathname}${window.location.search}`;
}

function isReload(): boolean {
  try {
    const entries = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (entries.length) return entries[0].type === "reload";
    const legacy = performance as Performance & { navigation?: { type?: number } };
    return legacy.navigation?.type === 1;
  } catch {
    return false;
  }
}

function storedPosition(): number {
  try {
    const value = Number(readSession(keyForLocation()) ?? "0");
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function rememberPosition(): void {
  try {
    sessionStorage.setItem(keyForLocation(), String(Math.round(window.scrollY)));
  } catch {
    /* private mode may forbid sessionStorage */
  }
}

/**
 * Keeps the reader's place across a reload. The page grows asynchronously
 * (state, cards, masonry), so the browser's own restore often runs while the
 * document is still short and lands at the top. We save the position per URL
 * in sessionStorage and, only on a reload, wait for enough height before
 * scrolling back to it.
 */
export function useScrollRestoration(): void {
  useEffect(() => {
    const target = isReload() ? storedPosition() : 0;
    let saveFrame = 0;
    let restoreFrame = 0;
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let restored = target === 0;

    const save = () => {
      saveFrame = 0;
      rememberPosition();
    };
    const onScroll = () => {
      if (!saveFrame) saveFrame = requestAnimationFrame(save);
    };
    const onPageHide = () => rememberPosition();

    // If the reader starts scrolling while waiting for content, let them be.
    const cancelRestore = () => {
      restored = true;
      if (restoreFrame) cancelAnimationFrame(restoreFrame);
      if (restoreTimer) clearTimeout(restoreTimer);
    };
    const onIntent = () => {
      if (!restored) cancelRestore();
    };

    const finish = () => {
      if (restored) return;
      restored = true;
      if (restoreFrame) cancelAnimationFrame(restoreFrame);
      if (restoreTimer) clearTimeout(restoreTimer);
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(target, max));
    };

    const tryRestore = () => {
      if (restored) return;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (max >= target - 1) {
        finish();
        return;
      }
      restoreFrame = requestAnimationFrame(tryRestore);
    };

    if (!restored) {
      restoreFrame = requestAnimationFrame(tryRestore);
      // Do not wait forever if the page is genuinely shorter now.
      restoreTimer = setTimeout(finish, 4_000);
      window.addEventListener("wheel", onIntent, { passive: true, once: true });
      window.addEventListener("touchstart", onIntent, { passive: true, once: true });
      window.addEventListener("keydown", onIntent, { once: true });
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onPageHide);

    return () => {
      if (saveFrame) cancelAnimationFrame(saveFrame);
      if (restoreFrame) cancelAnimationFrame(restoreFrame);
      if (restoreTimer) clearTimeout(restoreTimer);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("wheel", onIntent);
      window.removeEventListener("touchstart", onIntent);
      window.removeEventListener("keydown", onIntent);
    };
  }, []);
}
