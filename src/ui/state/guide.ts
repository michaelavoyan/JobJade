import { create } from "zustand";

interface GuideStore {
  show: boolean;
  open: () => void;
  close: () => void;
}

export const useGuideStore = create<GuideStore>((set) => ({
  show: false,
  open: () => set({ show: true }),
  close: () => set({ show: false }),
}));
