import { useId } from "react";
import { GuideHelp } from "../guide/GuideHelp";
import { useGetAiAvailabilityQuery, type AiAvailability } from "./aiApi";

/**
 * How the page's own Ticker lookup went. `none` is a Company Compass has no readable filings for, so
 * its form is typed by hand and never eligible; `failed` is an outage, which a retry may clear.
 */
export type LookupOutcome = "found" | "none" | "failed";

type Props = {
  ticker: string;
  lookup: LookupOutcome;
};

const SENT_LINE =
  "Pressing either sends this Company's filed figures and your Horizons to Anthropic's Claude; a Review also sends your assumptions. Nothing that identifies you is sent.";

/** A moment as a time of day on the reader's own clock. */
const clockTime = (moment: string) => new Date(moment).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** What the buttons show: whether they can run, why not, and the count when it means something. */
type Ask = {
  available: boolean;
  reason: { text: string; failure?: true } | null;
  count: Pick<AiAvailability, "remaining" | "dailyLimit"> | null;
};

function ask(lookup: LookupOutcome, availability: AiAvailability | undefined, failed: boolean): Ask {
  if (lookup === "none") {
    return {
      available: false,
      reason: {
        text: "Suggest and Review need a company Compass has looked up. This one was typed in by hand, so the AI has no confirmed company or filed history to work from.",
      },
      count: null,
    };
  }
  if (failed) {
    return {
      available: false,
      reason: { text: "Suggest and Review could not be checked just now. Reload the page to try again.", failure: true },
      count: null,
    };
  }
  // Not while the answer is awaited: a press then could not be told whether it may run.
  if (!availability) return { available: false, reason: null, count: null };
  // Before eligibility: a server without them stays that way, whatever a retry brings.
  if (!availability.configured) {
    return {
      available: false,
      reason: { text: "Suggest and Review are not set up on this server, so they are switched off." },
      count: null,
    };
  }
  if (lookup === "failed" || !availability.eligible) {
    return {
      available: false,
      reason: {
        text: "Suggest and Review need the company's filed figures, and Compass could not confirm them just now. Reload the page to try again.",
        failure: true,
      },
      count: null,
    };
  }
  if (availability.remaining <= 0) {
    return {
      available: false,
      reason: {
        text: `You have used today's ${availability.dailyLimit} requests. They reset at midnight UTC, ${clockTime(availability.resetsAt)} your time.`,
      },
      count: availability,
    };
  }
  return { available: true, reason: null, count: availability };
}

/**
 * Suggest and Review, under the Assumptions caption (ADR 0012): the buttons, how many requests are
 * left today, and where the figures go. Whether they can run is the API's to say, with no call to
 * the model.
 */
export function AiAsk({ ticker, lookup }: Props) {
  const reasonId = useId();
  // Still asked after a failed lookup: only the server can say whether the feature is set up at all.
  const { currentData, isError } = useGetAiAvailabilityQuery(ticker, { skip: lookup === "none" });
  const { available, reason, count } = ask(lookup, currentData, isError);

  return (
    <div className="ai-ask">
      <div className="ai-ask-row">
        {(["Suggest", "Review"] as const).map((label) => (
          // `aria-disabled`, not `disabled`: a screen reader can still reach the button and its reason.
          <button
            key={label}
            type="button"
            className="btn btn-quiet"
            aria-disabled={!available}
            aria-describedby={reason ? reasonId : undefined}
          >
            {label}
          </button>
        ))}
        <GuideHelp id="suggest-and-review" name="Suggest and Review" />
        {count && (
          <span className="note">
            {count.remaining} of {count.dailyLimit} left today
          </span>
        )}
      </div>
      {reason ? (
        <p id={reasonId} className={reason.failure ? "statement-note mt-2" : "mt-2"}>
          {reason.text}
        </p>
      ) : (
        <p className="note mt-2 text-xs">{SENT_LINE}</p>
      )}
    </div>
  );
}
