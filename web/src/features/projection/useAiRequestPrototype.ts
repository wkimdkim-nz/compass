// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// This file: the fake request. A timer stands in for the stream; ?state= picks how it ends.

import { useEffect, useRef, useState } from "react";
import { buildProposal, proseFor, withAccepted, type Proposal, type RequestKind } from "./aiSuggestionCannedPrototype";
import { SCENARIO_NAMES, type ScenarioName } from "./projectionApi";
import type { ProjectionForm, ScenarioForm } from "./projectionForm";

export const PROTO_STATES = [
  { key: "normal", name: "Normal" },
  { key: "stream-fails", name: "Stream fails mid-answer" },
  { key: "request-fails", name: "Request fails before start" },
  { key: "limit", name: "Daily limit used" },
  { key: "not-configured", name: "Not configured" },
  { key: "hand-typed", name: "Hand-typed company" },
] as const;
export type ProtoState = (typeof PROTO_STATES)[number]["key"];

export const DAILY_LIMIT = 10;
const TICK_MS = 50;
const WORDS_PER_TICK = 2;
/** The beat between the last word of prose and the structured figures arriving. */
const FIGURES_AFTER_TICKS = 14;
const REFUSED_AFTER_TICKS = 16;

export type AiRequest =
  | { status: "idle" }
  | { status: "streaming"; kind: RequestKind; text: string }
  | { status: "done"; kind: RequestKind; text: string; proposal: Proposal }
  /** The stream broke after some prose: there are no figures, so there is nothing to accept. */
  | { status: "incomplete"; kind: RequestKind; text: string }
  /** Refused or failed before any answer began. */
  | { status: "failed"; kind: RequestKind };

export const FAILED_MESSAGE = "The AI could not answer just now. Your form is unchanged and this request was not counted. Try again in a moment.";
export const INCOMPLETE_MESSAGE =
  "The connection dropped before the figures arrived, so there is nothing to accept. Your form is unchanged. The request still counts towards today's 10.";
export const SENT_LINE =
  "Pressing either sends this Company's filed figures and your Horizons to Anthropic's Claude; a Review also sends your assumptions. Nothing that identifies you is sent.";

/** Next UTC midnight, as the reader's own clock shows it. Read outside render, since it reads the clock. */
function resetTime(): string {
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return midnight.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

type Options = {
  protoState: ProtoState;
  /** The Ticker lookup resolved this Company. */
  eligible: boolean;
  form: ProjectionForm;
  /** Writes Scenarios into the form the way typing does. */
  apply: (scenarios: Partial<Record<ScenarioName, ScenarioForm>>) => void;
};

export type AiPrototype = ReturnType<typeof useAiRequestPrototype>;

export function useAiRequestPrototype({ protoState, eligible, form, apply }: Options) {
  const [request, setRequest] = useState<AiRequest>({ status: "idle" });
  const [used, setUsed] = useState(3);
  const [accepted, setAccepted] = useState<ScenarioName[]>([]);
  const [resetsAt] = useState(resetTime);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => () => clearInterval(timer.current), []);

  const remaining = protoState === "limit" ? 0 : DAILY_LIMIT - used;
  const busy = request.status === "streaming";

  const unavailable =
    protoState === "hand-typed" || !eligible
      ? "Suggest and Review need a company Compass has looked up. This one was typed in by hand, so the AI has no confirmed company or filed history to work from."
      : protoState === "not-configured"
        ? "Suggest and Review are not set up on this server, so they are switched off."
        : remaining <= 0
          ? `You have used today's ${DAILY_LIMIT} requests. They reset at midnight UTC, ${resetsAt} your time.`
          : null;

  const start = (kind: RequestKind) => {
    if (busy || unavailable) return;
    clearInterval(timer.current);
    setAccepted([]);
    setRequest({ status: "streaming", kind, text: "" });

    if (protoState === "request-fails") {
      let waited = 0;
      timer.current = setInterval(() => {
        if (++waited < REFUSED_AFTER_TICKS) return;
        clearInterval(timer.current);
        setRequest({ status: "failed", kind });
      }, TICK_MS);
      return;
    }

    // Counted as it is handed to the model, whether or not the answer completes (ADR 0012).
    setUsed((n) => n + 1);
    // A Review is of the assumptions as they stood when it was asked for; the form stays editable meanwhile.
    const proposal = buildProposal(kind, form);
    const words = proseFor(proposal).match(/\S+\s*/g) ?? [];
    const breaksAt = protoState === "stream-fails" ? Math.floor(words.length * 0.45) : Infinity;
    let sent = 0;
    let settled = 0;
    timer.current = setInterval(() => {
      if (sent < words.length) {
        sent = Math.min(sent + WORDS_PER_TICK, words.length);
        const text = words.slice(0, sent).join("");
        if (sent >= breaksAt) {
          clearInterval(timer.current);
          setRequest({ status: "incomplete", kind, text });
        } else {
          setRequest({ status: "streaming", kind, text });
        }
        return;
      }
      if (++settled < FIGURES_AFTER_TICKS) return;
      clearInterval(timer.current);
      setRequest({ status: "done", kind, text: words.join(""), proposal });
    }, TICK_MS);
  };

  const accept = (names: readonly ScenarioName[]) => {
    if (request.status !== "done") return;
    const fresh = names.filter((name) => !accepted.includes(name));
    if (fresh.length === 0) return;
    apply(withAccepted(request.proposal, fresh, form));
    setAccepted([...accepted, ...fresh]);
  };

  const dismiss = () => {
    clearInterval(timer.current);
    setAccepted([]);
    setRequest({ status: "idle" });
  };

  return {
    request,
    proposal: request.status === "done" ? request.proposal : null,
    busy,
    remaining,
    unavailable,
    accepted,
    allAccepted: accepted.length === SCENARIO_NAMES.length,
    form,
    start,
    accept,
    acceptAll: () => accept(SCENARIO_NAMES),
    dismiss,
  };
}
