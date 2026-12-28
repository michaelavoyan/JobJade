import { useEffect, useRef, type ReactNode } from "react";

interface DialogProps {
  onClose: () => void;
  className: string;
  labelledBy?: string;
  label?: string;
  backdropClassName?: string;
  canClose?: () => boolean;
  closeOnBackdrop?: boolean;
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stack: symbol[] = [];

function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true",
  );
}

/** One accessible modal: focus containment, topmost Escape, backdrop policy and focus restore. */
export function Dialog({
  onClose,
  className,
  labelledBy,
  label,
  backdropClassName = "onboarding-backdrop",
  canClose,
  closeOnBackdrop = true,
  children,
}: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const id = useRef(Symbol("dialog")).current;
  const latest = useRef({ onClose, canClose });
  latest.current = { onClose, canClose };

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stack.push(id);
    panel.current?.focus({ preventScroll: false });
    const onKey = (event: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      if (event.key === "Escape") {
        if (latest.current.canClose && !latest.current.canClose()) return;
        event.preventDefault();
        event.stopPropagation();
        latest.current.onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const root = panel.current;
      if (!root) return;
      const items = focusableIn(root);
      if (!items.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (active === root) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const index = stack.lastIndexOf(id);
      if (index >= 0) stack.splice(index, 1);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [id]);

  const requestClose = () => {
    if (canClose && !canClose()) return;
    onClose();
  };

  return (
    <div
      className={backdropClassName}
      onClick={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        className={className}
        tabIndex={-1}
        ref={panel}
        role="dialog"
        aria-modal="true"
        {...(labelledBy ? { "aria-labelledby": labelledBy } : {})}
        {...(label ? { "aria-label": label } : {})}
      >
        {children}
      </div>
    </div>
  );
}
