import { useEffect, useId, useRef, type ReactNode } from "react";

type Props = {
  title: string;
  /** The safe choice: it takes the focus on opening, and Escape and a click on the dimmed page take it too. */
  keepLabel: string;
  confirmLabel: string;
  /** While the confirmed action is under way: nothing closes the dialog, so its answer has somewhere to show. */
  busy: boolean;
  onKeep: () => void;
  onConfirm: () => void;
  children: ReactNode;
};

/**
 * The shell every confirmation shares. Opens on the safe choice; Tab stays within it, and focus
 * goes back where it was on closing.
 */
export function ConfirmDialog({ title, keepLabel, confirmLabel, busy, onKeep, onConfirm, children }: Props) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // On opening, and again when a failed action hands the dialog back: the buttons were disabled
  // while it ran, which drops the focus from whichever one held it.
  useEffect(() => {
    if (!busy) keep.current?.focus();
  }, [busy]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onKeep();
      if (event.key !== "Tab") return;
      event.preventDefault();
      const buttons = [...(dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (buttons.length === 0) return;
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey ? at - 1 : at + 1;
      buttons[(next + buttons.length) % buttons.length].focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onKeep, busy]);

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onKeep()}>
      <div ref={dialog} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {children}
        <div className="actions">
          <button ref={keep} className="btn btn-quiet" type="button" disabled={busy} onClick={onKeep}>
            {keepLabel}
          </button>
          <button className="btn" type="button" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
