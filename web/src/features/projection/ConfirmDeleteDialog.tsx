import { useState } from "react";
import { useDispatch } from "react-redux";
import { ConfirmDialog } from "../../app/ConfirmDialog";
import { detail, isStatus } from "../../app/problemDetails";
import { showToast } from "../../app/toast";
import { printDate } from "./dates";
import { useDeleteProjectionMutation, type ProjectionSummary } from "./projectionApi";
import { scenarioTitles } from "./projectionForm";

type Props = {
  projection: ProjectionSummary;
  /** Called on Keep it, and once the projection is deleted. */
  onClose: () => void;
};

/** Asks before deleting a projection for good, then deletes it; a failure stays here, in the dialog. */
export function ConfirmDeleteDialog({ projection, onClose }: Props) {
  const dispatch = useDispatch();
  const [deleteProjection, deleting] = useDeleteProjectionMutation();
  const [problem, setProblem] = useState<string | null>(null);

  const confirm = async () => {
    const result = await deleteProjection(projection.ticker);
    if ("error" in result) {
      // A 401 has already sent the app back to sign in (see the store); there is nothing to say here.
      if (isStatus(result.error, 401)) return;
      setProblem(detail(result.error) ?? "Your projection could not be deleted just now. Try again shortly.");
      return;
    }
    dispatch(showToast(`Deleted your projection for ${projection.ticker}.`));
    onClose();
  };

  return (
    <ConfirmDialog
      title={`Delete your projection for ${projection.ticker}?`}
      keepLabel="Keep it"
      confirmLabel="Delete"
      busy={deleting.isLoading}
      onKeep={onClose}
      onConfirm={confirm}
    >
      <p>
        Your {scenarioTitles(projection.scenarios)} assumptions for {projection.companyName}, saved{" "}
        {printDate(projection.updatedAt, "local")}, will be gone for good. There is no undo.
      </p>
      {problem && (
        <p role="alert" className="statement-note">
          {problem}
        </p>
      )}
    </ConfirmDialog>
  );
}
