import { useId } from "react";
import { useGetAiAvailabilityQuery, type AiAvailability } from "./aiApi";

type Props = {
  ticker: string;
  /** Whether the page's own lookup found the Company: a form filled by hand is never eligible. */
  resolved: boolean;
};

const SENT_LINE =
  "Pressing either sends this Company's filed figures and your Horizons to Anthropic's Claude; a Review also sends your assumptions. Nothing that identifies you is sent.";

/** The next UTC midnight on the reader's own clock. */
const localTime = (moment: string) => new Date(moment).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Why the buttons cannot run, in plain words, or null when they can. */
function unavailableReason(availability: AiAvailability | undefined, resolved: boolean, failed: boolean): string | null {
  if (failed) return "Suggest and Review could not be checked just now. Reload the page to try again.";
  if (!availability) return null;
  if (!resolved || !availability.eligible) {
    return "Suggest and Review need a company Compass has looked up. This one was typed in by hand, so the AI has no confirmed company or filed history to work from.";
  }
  if (!availability.configured) return "Suggest and Review are not set up on this server, so they are switched off.";
  if (availability.remaining <= 0) {
    return `You have used today's ${availability.dailyLimit} requests. They reset at midnight UTC, ${localTime(availability.resetsAt)} your time.`;
  }
  return null;
}

/**
 * Suggest and Review, under the Assumptions caption (ADR 0012): the buttons, how many requests are
 * left today, and where the figures go. Whether they can run is the API's to say, with no call to
 * the model.
 */
export function AiAsk({ ticker, resolved }: Props) {
  const reasonId = useId();
  const { currentData: availability, isError } = useGetAiAvailabilityQuery(ticker);
  const reason = unavailableReason(availability, resolved, isError);
  // Not while the answer is awaited either: a press then could not be told whether it may run.
  const off = availability === undefined || reason !== null;
  // A count means nothing for a feature that is off, or a company it can never run for.
  const counted = availability !== undefined && availability.configured && availability.eligible && resolved;

  return (
    <div className="ai-ask">
      <div className="ai-ask-row">
        {(["Suggest", "Review"] as const).map((label) => (
          // `aria-disabled`, not `disabled`: a screen reader can still reach the button and its reason.
          <button
            key={label}
            type="button"
            className="btn btn-quiet"
            aria-disabled={off}
            aria-describedby={reason ? reasonId : undefined}
          >
            {label}
          </button>
        ))}
        {counted && (
          <span className="note">
            {availability.remaining} of {availability.dailyLimit} left today
          </span>
        )}
      </div>
      {reason ? (
        <p id={reasonId} className="mt-2">
          {reason}
        </p>
      ) : (
        <p className="note mt-2 text-xs">{SENT_LINE}</p>
      )}
    </div>
  );
}
