import { create } from "zustand";
import { readLocal } from "../storage.ts";

const PROMPTED = "jobjade.support.promptedAt";
const DISMISSED = "jobjade.support.dismissedAt";
const MONTH = 30 * 24 * 60 * 60 * 1000;

function recent(key: string): boolean {
  try {
    const value = Number(readLocal(key));
    return Number.isFinite(value) && Date.now() - value < MONTH;
  } catch {
    return false;
  }
}

function remember(key: string): void {
  try {
    localStorage.setItem(key, String(Date.now()));
  } catch {
    /* private mode: the prompt simply appears again */
  }
}

interface SupportStore {
  enabled: boolean;
  show: boolean;
  prompt: boolean;
  setEnabled: (enabled: boolean) => void;
  open: () => void;
  close: () => void;
  /** Show the after-value card at most once a month. */
  maybePrompt: () => void;
  dismissPrompt: () => void;
}

/**
 * The support link is voluntary and never gates anything. The prompt is kept
 * separate from the dialog so a dismissed card does not reopen on the next run.
 */
export const useSupportStore = create<SupportStore>((set) => ({
  enabled: false,
  show: false,
  prompt: false,
  setEnabled: (enabled) => set({ enabled }),
  open: () => set({ show: true, prompt: false }),
  close: () => set({ show: false }),
  maybePrompt: () => {
    if (!useSupportStore.getState().enabled) return;
    if (recent(PROMPTED) || recent(DISMISSED)) return;
    remember(PROMPTED);
    set({ prompt: true });
  },
  dismissPrompt: () => {
    remember(DISMISSED);
    set({ prompt: false });
  },
}));
