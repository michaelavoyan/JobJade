import { create } from "zustand";

interface TermsStore {
  show: boolean;
  open: () => void;
  close: () => void;
}

export const useTermsStore = create<TermsStore>((set) => ({
  show: false,
  open: () => set({ show: true }),
  close: () => set({ show: false }),
}));
