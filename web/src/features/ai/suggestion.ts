import { useCallback, useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { api } from "../../app/api";
import { parseFigure, toUi } from "../projection/figures";
import { SCENARIO_NAMES, type ExitMultipleKind, type ScenarioName } from "../projection/projectionApi";
import { SCENARIO_UNITS, type ProjectionForm, type ScenarioField, type ScenarioForm } from "../projection/projectionForm";

// The wire shapes of a Suggestion (README, "The API"): one JSON event a line. Decimals and raw
// values, as everywhere on the wire (ADR 0011).

/** The guesses the AI proposes a figure for: never a Base Fact, never the Horizon (ADR 0012). */
export type Guess = Exclude<ScenarioField, "horizon">;

export type ProposedFigure = {
  scenario: ScenarioName;
  guess: Guess;
  value: number;
  multipleKind: ExitMultipleKind | null;
  rationale: string;
  basis: "sourced" | "filedFigures" | "generalKnowledge";
  sources: string[];
};

export type ProposalEvent = {
  type: "proposal";
  /** Every Scenario's Horizon, as the server decided and told the model. */
  horizons: Record<ScenarioName, number>;
  figures: ProposedFigure[];
};

export type AiStreamEvent = { type: "summary"; text: string } | ProposalEvent | { type: "failed" };

export type AiRequestBody = { kind: "suggestion"; horizons: Record<ScenarioName, number | null> };

export type SuggestionState =
  | { status: "idle" }
  | { status: "streaming"; summary: string }
  | { status: "done"; summary: string; proposal: ProposalEvent }
  | { status: "failed"; summary: string };

/** A Horizon as the request carries it: whole years from 1, or none. */
const horizonOf = (scenario: ScenarioForm) => {
  const years = parseFigure(scenario.horizon);
  return years !== null && Number.isInteger(years) && years >= 1 ? years : null;
};

const horizonsOf = (form: ProjectionForm) =>
  Object.fromEntries(SCENARIO_NAMES.map((name) => [name, horizonOf(form.scenarios[name])])) as AiRequestBody["horizons"];

/**
 * A Suggestion for one Company, held in page state only: it is dropped on leaving the page, and
 * a request still running then is cancelled.
 */
export function useSuggestion(ticker: string) {
  const [state, setState] = useState<SuggestionState>({ status: "idle" });
  const running = useRef<AbortController | null>(null);
  const dispatch = useDispatch();

  useEffect(() => () => running.current?.abort(), []);

  const start = useCallback(
    async (form: ProjectionForm) => {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      setState({ status: "streaming", summary: "" });
      let summary = "";
      let ended: SuggestionState | null = null;

      const take = (event: AiStreamEvent) => {
        if (event.type === "summary") {
          summary += event.text;
          setState({ status: "streaming", summary });
        } else if (event.type === "proposal") {
          ended = { status: "done", summary, proposal: event };
        } else {
          ended = { status: "failed", summary };
        }
      };

      try {
        const body: AiRequestBody = { kind: "suggestion", horizons: horizonsOf(form) };
        // A `Request` built from the relative path, as the app's base query builds every other.
        const response = await fetch(
          new Request(`/api/ai/${encodeURIComponent(ticker)}/requests`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
          }),
        );
        if (response.ok && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let pending = "";
          for (;;) {
            const { done, value } = await reader.read();
            pending += decoder.decode(value, { stream: !done });
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) if (line.trim()) take(JSON.parse(line) as AiStreamEvent);
            if (done) break;
          }
        }
        // A stream that ends with no terminal event is as incomplete as one that says it failed.
        setState(ended ?? { status: "failed", summary });
      } catch {
        if (!controller.signal.aborted) setState({ status: "failed", summary });
      } finally {
        running.current = null;
        if (!controller.signal.aborted) dispatch(api.util.invalidateTags(["AiUsage"]));
      }
    },
    [ticker, dispatch],
  );

  const dismiss = useCallback(() => {
    running.current?.abort();
    setState({ status: "idle" });
  }, []);

  return { state, busy: state.status === "streaming", start, dismiss };
}

export type Suggestion = ReturnType<typeof useSuggestion>;

const figureFor = (proposal: ProposalEvent, name: ScenarioName, guess: Guess) =>
  proposal.figures.find((figure) => figure.scenario === name && figure.guess === guess);

const isGuess = (field: ScenarioField): field is Guess => field !== "horizon";

/** The proposed figure in the units its field is typed in. */
const proposedText = (figure: ProposedFigure) => toUi(figure.value, SCENARIO_UNITS[figure.guess]);

/** Whether the proposal is what the field already says, figure and kind, as the field would print it. */
const sameAsForm = (figure: ProposedFigure, scenario: ScenarioForm) =>
  parseFigure(scenario[figure.guess]) === parseFigure(proposedText(figure)) &&
  (figure.guess !== "exitMultiple" || figure.multipleKind === scenario.kind);

/** The pencil mark under a figure the proposal would change: what to print and what to say. None where it agrees. */
export function markFor(proposal: ProposalEvent, name: ScenarioName, field: ScenarioField, scenario: ScenarioForm) {
  if (!isGuess(field)) return null;
  const figure = figureFor(proposal, name, field);
  if (!figure || sameAsForm(figure, scenario)) return null;
  const kind = figure.multipleKind === "ps" ? " P/S" : figure.multipleKind === "pe" ? " P/E" : "";
  return { text: `→ ${proposedText(figure)}${kind}`, spoken: `AI proposes ${proposedText(figure)}${kind}` };
}

export const proposalChangesForm = (proposal: ProposalEvent, form: ProjectionForm) =>
  proposal.figures.some((figure) => !sameAsForm(figure, form.scenarios[figure.scenario]));

/**
 * The form with every proposed figure written in, as typing them would. A Scenario whose Horizon
 * the request could not send, blank or mistyped, takes the one the server decided and told the
 * model, so the column holds the Horizon the figures were proposed for.
 */
export function acceptAll(form: ProjectionForm, proposal: ProposalEvent): ProjectionForm {
  const scenarios = { ...form.scenarios };
  for (const name of SCENARIO_NAMES) {
    const next = { ...scenarios[name] };
    if (horizonOf(next) === null) next.horizon = toUi(proposal.horizons[name], SCENARIO_UNITS.horizon);
    for (const figure of proposal.figures.filter((f) => f.scenario === name)) {
      next[figure.guess] = proposedText(figure);
      if (figure.guess === "exitMultiple" && figure.multipleKind) next.kind = figure.multipleKind;
    }
    scenarios[name] = next;
  }
  return { ...form, scenarios };
}
