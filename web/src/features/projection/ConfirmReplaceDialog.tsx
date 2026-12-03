import { ConfirmDialog } from "../../app/ConfirmDialog";

type Props = {
  ticker: string;
  /** Absent for a projection saved a moment ago on this page. */
  savedOn: string | undefined;
  busy: boolean;
  onKeep: () => void;
  onReplace: () => void;
};

/** The confirmation an Update waits on. */
export function ConfirmReplaceDialog({ ticker, savedOn, busy, onKeep, onReplace }: Props) {
  return (
    <ConfirmDialog
      title={`Replace your saved projection for ${ticker}?`}
      keepLabel="Keep saved"
      confirmLabel="Replace"
      busy={busy}
      onKeep={onKeep}
      onConfirm={onReplace}
    >
      <p>
        The assumptions you saved{savedOn && ` on ${savedOn}`} will be overwritten with the ones on this page. Filed
        figures are never stored.
      </p>
    </ConfirmDialog>
  );
}
