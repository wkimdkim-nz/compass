import { useId } from "react";
import { Disclaimer } from "../../app/Disclaimer";
import { GuideHelp } from "../guide/GuideHelp";
import { useGetAiAvailabilityQuery, type AiAvailability } from "./aiApi";
import type { AiKind, Failure, Step, Suggestion } from "./suggestion";

/**
 * How the page's own Ticker lookup went. `none` is a Company Compass has no readable filings for, so
 * its form is typed by hand and never eligible; `failed` is an outage, which a retry may clear.
 */
export type LookupOutcome = "found" | "none" | "failed";

type Props = {
  ticker: string;
  lookup: LookupOutcome;
  suggestion: Suggestion;
  onAsk: (kind: AiKind) => void;
  onAcceptAll: () => void;
  /** Whether accepting the proposal would change anything in the form. */
  changesForm: boolean;
};

/** The steps, in Compass's words: nothing of what the model searched for or read is shown. */
const STEP: Record<Step, string> = {
  filedFigures: "Reading the company's filed figures…",
  searching: "Searching filings, results and call transcripts…",
  readingResults: "Reading what the search found…",
  writing: "Writing the answer…",
};

const UNCHANGED = "Nothing in your form has changed.";

/** What the answer is called on the page, by the kind asked for. */
export const ANSWER_NAME: Record<AiKind, string> = { suggestion: "Suggestion", review: "Review" };

const BUTTONS = [
  { label: "Suggest", kind: "suggestion" },
  { label: "Review", kind: "review" },
] as const;

/** The plain message for a failure. An `error` after some prose arrived is an answer cut short. */
function failureText(failure: Failure, partway: boolean, kind: AiKind) {
  if (typeof failure === "object") {
    return `You have used today's requests. They reset at midnight UTC, ${clockTime(failure.resetsAt)} your time. ${UNCHANGED}`;
  }
  const what = {
    error: partway
      ? "The answer stopped partway, so it is incomplete and cannot be accepted."
      : `The ${ANSWER_NAME[kind]} could not be completed.`,
    declined: "The AI model declined to answer this request.",
    unavailable: "Suggest and Review are unavailable right now. Try again later.",
  }[failure];
  return `${what} ${UNCHANGED}`;
}

const NO_RECENT_SOURCES =
  "No recent sources were found, so this answer rests on the filed figures and the model's general knowledge, which may be out of date.";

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
 * the model. Below them, a Suggestion's or a Review's prose as it streams, and Accept all and
 * Dismiss; its figures are pencilled into the table by the form, with Accept per Scenario.
 */
export function AiAsk({ ticker, lookup, suggestion, onAsk, onAcceptAll, changesForm }: Props) {
  const reasonId = useId();
  const incompleteId = useId();
  // Still asked after a failed lookup: only the server can say whether the feature is set up at all.
  const { currentData, isError } = useGetAiAvailabilityQuery(ticker, { skip: lookup === "none" });
  const { available, reason, count } = ask(lookup, currentData, isError);
  const { state, busy, dismiss } = suggestion;
  const pressable = available && !busy;
  // Prose that arrived before the answer failed: kept to read, never to act on.
  const incomplete = state.status === "failed" && state.summary.trim() !== "";

  return (
    <div className="ai-ask">
      <div className="ai-ask-row">
        {BUTTONS.map(({ label, kind }) => (
          // `aria-disabled`, not `disabled`: a screen reader can still reach the button and its reason.
          <button
            key={label}
            type="button"
            className="btn btn-quiet"
            aria-disabled={!pressable}
            aria-describedby={reason ? reasonId : undefined}
            onClick={pressable ? () => onAsk(kind) : undefined}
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

      {state.status !== "idle" && (
        <section aria-label={`AI ${ANSWER_NAME[state.kind]}`} className="ai-answer">
          <p className="ai-answer-title">
            <b>AI {ANSWER_NAME[state.kind]}</b>
            {busy && <span className="note">working…</span>}
          </p>
          {/* Kept in place while the request runs, so each step that replaces the last is read once. */}
          {busy && (
            <p role="status" className="note">
              {state.status === "streaming" && !state.summary && state.step ? STEP[state.step] : ""}
            </p>
          )}
          {busy && !state.summary && <p className="note text-xs">An answer usually takes about 40 seconds.</p>}
          {incomplete && (
            <p id={incompleteId} className="ai-incomplete">
              Incomplete
            </p>
          )}
          {/* A log, so a screen reader reads each new piece of the prose once as it lands. Never
              aria-busy: that would let it hold the prose back until the answer ends; "working…"
              above says a request is running. */}
          <div role="log" aria-live="polite" aria-describedby={incomplete ? incompleteId : undefined} className="ai-prose">
            {state.summary.split(/\n+/).map((paragraph, at) => paragraph.trim() && <p key={at}>{paragraph}</p>)}
          </div>
          {state.status === "failed" && (
            <p role="alert" className="statement-note mt-3">
              {failureText(state.failure, incomplete, state.kind)}
            </p>
          )}
          {state.status === "done" && state.proposal.noRecentSources && (
            <p className="statement-note mt-3">{NO_RECENT_SOURCES}</p>
          )}
          {state.status === "done" && (
            <p className="mt-3">
              {changesForm
                ? `The ${ANSWER_NAME[state.kind]} is pencilled in under your own figures. Press a mark to read why. Nothing changes until you accept.`
                : "Nothing left to accept. Press a mark to read why."}
            </p>
          )}
          {!busy && (
            <div className="ai-answer-actions">
              {state.status === "done" && changesForm && (
                <button type="button" className="btn btn-quiet" onClick={onAcceptAll}>
                  Accept all
                </button>
              )}
              <button type="button" className="link" onClick={dismiss}>
                {state.status === "done" && !changesForm ? "Close" : "Dismiss"}
              </button>
            </div>
          )}
          <Disclaimer as="ai" />
        </section>
      )}
    </div>
  );
}
