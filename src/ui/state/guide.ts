import { create } from "zustand";
import { readLocal } from "../storage.ts";

const KEY = "jobjade.guide.v1";

/** True once the visitor has seen or dismissed the guide. */
export function guideSeen(): boolean {
  try {
    return readLocal(KEY) === "1";
  } catch {
    // Storage unavailable (private mode): do not nag on every visit.
    return true;
  }
}

interface GuideStore {
  show: boolean;
  open: () => void;
  close: () => void;
}

export const useGuideStore = create<GuideStore>((set) => ({
  show: false,
  open: () => set({ show: true }),
  close: () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* the guide still closes for this page */
    }
    set({ show: false });
  },
}));
