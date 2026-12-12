import { useCallback, useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { api } from "../../app/api";
import { parseFigure, toUi, toWire } from "../projection/figures";
import { SCENARIO_NAMES, type ExitMultipleKind, type ScenarioName } from "../projection/projectionApi";
import {
  KIND_LABEL,
  SCENARIO_TITLE,
  SCENARIO_UNITS,
  untouched,
  type ProjectionForm,
  type ScenarioField,
  type ScenarioForm,
} from "../projection/projectionForm";

// The wire shapes of a Suggestion and a Review (README, "The API"): one JSON event a line.
// Decimals and raw values, as everywhere on the wire (ADR 0011).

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
  /** A Review's alone: what it makes of the user's figure. */
  verdict?: Verdict;
};

/**
 * A Review's word on one of the user's figures: it returns it unchanged, offers its own, or fills
 * a field the user left blank.
 */
export type Verdict = "agrees" | "disagrees" | "fillsBlank";

/** Two kinds of request, one engine: a Review is also sent the user's assumptions (ADR 0012). */
export type AiKind = "suggestion" | "review";

/** One Scenario's guesses as a Review is sent them; null for a blank field. */
export type SentAssumptions = {
  growthRate: number | null;
  futureNetMargin: number | null;
  exitMultiple: { kind: ExitMultipleKind; value: number | null };
  dilutionRate: number | null;
};

export type ProposalEvent = {
  type: "proposal";
  /** Every Scenario's Horizon, as the server decided and told the model. */
  horizons: Record<ScenarioName, number>;
  /** Where the server took each Horizon from: the request's own, another Scenario's, or the default. */
  horizonFrom: Record<ScenarioName, HorizonSource>;
  figures: ProposedFigure[];
  /** No figure is sourced: the answer rests on the filed figures and general knowledge alone. */
  noRecentSources: boolean;
};

/** `own` is the Horizon the request carried for that Scenario; a Scenario's name, the one it took. */
export type HorizonSource = "own" | ScenarioName | "default";

/** Where a request is while nothing readable has arrived: the model reads, searches, then writes. */
export type Step = "filedFigures" | "searching" | "readingResults" | "writing";

export type AiStreamEvent =
  | { type: "step"; step: Step }
  | { type: "keepAlive" }
  | { type: "summary"; text: string }
  | ProposalEvent
  | { type: "failed"; reason: "declined" | "error" | "unavailable" };

/** Why a request ended with no proposal, each told plainly. */
export type Failure = "error" | "declined" | "unavailable" | { resetsAt: string };

type Horizons = Record<ScenarioName, number | null>;

export type AiRequestBody =
  | { kind: "suggestion"; horizons: Horizons }
  | { kind: "review"; horizons: Horizons; assumptions: Record<ScenarioName, SentAssumptions> };

/** One proposed figure, by Scenario and guess. */
export type FigureKey = `${ScenarioName}.${Guess}`;

export const keyOf = (name: ScenarioName, guess: Guess): FigureKey => `${name}.${guess}`;

/** A figure a Review agreed with: the user's own already, so Accept has nothing to write or tick. */
const agreed = (figure: ProposedFigure) => figure.verdict === "agrees";

/**
 * What the user has done with the proposal so far, page state only (ADR 0012): the figures taken
 * into the form, those since typed over (their marks go), the Scenarios added, and the one figure
 * whose Rationale is open.
 */
export type Taken = {
  accepted: ReadonlySet<FigureKey>;
  edited: ReadonlySet<FigureKey>;
  added: ReadonlySet<ScenarioName>;
  open: FigureKey | null;
};

export type Answered = {
  status: "done";
  kind: AiKind;
  summary: string;
  proposal: ProposalEvent;
  taken: Taken;
};

export type SuggestionState =
  | { status: "idle" }
  | { status: "streaming"; kind: AiKind; summary: string; step: Step | null }
  | Answered
  | { status: "failed"; kind: AiKind; summary: string; failure: Failure };

const NOTHING_TAKEN: Taken = { accepted: new Set(), edited: new Set(), added: new Set(), open: null };

/** A change to what the user has done with the proposal; nothing while there is none. */
const retaking =
  (change: (answered: Answered) => Partial<Taken>) =>
  (now: SuggestionState): SuggestionState =>
    now.status === "done" ? { ...now, taken: { ...now.taken, ...change(now) } } : now;

/** A Horizon as the request carries it: whole years from 1, or none. */
const horizonOf = (scenario: ScenarioForm) => {
  const years = parseFigure(scenario.horizon);
  return years !== null && Number.isInteger(years) && years >= 1 ? years : null;
};

const horizonsOf = (form: ProjectionForm) =>
  Object.fromEntries(SCENARIO_NAMES.map((name) => [name, horizonOf(form.scenarios[name])])) as Horizons;

/** A figure as a Review is sent it. One the field cannot read is sent blank, for the Review to fill. */
const sentFigure = (scenario: ScenarioForm, guess: Guess) => {
  const value = parseFigure(scenario[guess]);
  return value === null || Number.isNaN(value) ? null : toWire(value, SCENARIO_UNITS[guess]);
};

const assumptionsOf = (form: ProjectionForm) =>
  Object.fromEntries(
    SCENARIO_NAMES.map((name) => {
      const scenario = form.scenarios[name];
      const sent: SentAssumptions = {
        growthRate: sentFigure(scenario, "growthRate"),
        futureNetMargin: sentFigure(scenario, "futureNetMargin"),
        exitMultiple: { kind: scenario.kind, value: sentFigure(scenario, "exitMultiple") },
        dilutionRate: sentFigure(scenario, "dilutionRate"),
      };
      return [name, sent];
    }),
  ) as Record<ScenarioName, SentAssumptions>;

const bodyFor = (kind: AiKind, form: ProjectionForm): AiRequestBody =>
  kind === "review"
    ? { kind, horizons: horizonsOf(form), assumptions: assumptionsOf(form) }
    : { kind, horizons: horizonsOf(form) };

/**
 * A Suggestion or a Review for one Company, held in page state only: it is dropped on leaving the page, and
 * a request still running then is cancelled.
 */
export function useSuggestion(ticker: string) {
  const [state, setState] = useState<SuggestionState>({ status: "idle" });
  const running = useRef<AbortController | null>(null);
  const dispatch = useDispatch();

  useEffect(() => () => running.current?.abort(), []);

  const start = useCallback(
    async (form: ProjectionForm, kind: AiKind) => {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      setState({ status: "streaming", kind, summary: "", step: null });
      let summary = "";
      let ended: SuggestionState | null = null;
      const failed = (failure: Failure = "error"): SuggestionState => ({
        status: "failed",
        kind,
        summary,
        failure,
      });

      const take = (event: AiStreamEvent) => {
        if (event.type === "step") {
          setState({ status: "streaming", kind, summary, step: event.step });
        } else if (event.type === "summary") {
          summary += event.text;
          setState({ status: "streaming", kind, summary, step: null });
        } else if (event.type === "proposal") {
          ended = { status: "done", kind, summary, proposal: event, taken: NOTHING_TAKEN };
        } else if (event.type === "failed") {
          ended = failed(event.reason);
        }
      };

      const body = bodyFor(kind, form);
      try {
        // A `Request` built from the relative path, as the app's base query builds every other.
        const response = await fetch(
          new Request(`/api/ai/${encodeURIComponent(ticker)}/requests`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
          }),
        );
        // The server has counted the request (or refused it) by the time it answers: refresh the
        // count now, not at the end, so leaving the page mid-answer cannot leave it stale.
        dispatch(api.util.invalidateTags(["AiUsage"]));
        if (!response.ok) {
          setState(failed(await refusal(response)));
          return;
        }
        if (response.body) {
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
        // A stream that ends with no terminal event has failed as surely as one that says so.
        setState(ended ?? failed());
      } catch {
        // Aborted only when the page is left or the answer dismissed: nobody is waiting for it. A
        // terminal event already read stands: a connection lost after it cannot change the answer.
        if (!controller.signal.aborted) setState(ended ?? failed());
      } finally {
        running.current = null;
      }
    },
    [ticker, dispatch],
  );

  const dismiss = useCallback(() => {
    running.current?.abort();
    setState({ status: "idle" });
  }, []);

  /** Open a figure's Rationale, or close it if it is the one open. */
  const toggle = useCallback(
    (key: FigureKey) => setState(retaking(({ taken }) => ({ open: taken.open === key ? null : key }))),
    [],
  );

  /** The user typed over a field: a proposed figure there loses its mark, and its Rationale closes. */
  const markEdited = useCallback((name: ScenarioName, field: ScenarioField | "kind") => {
    const guess = field === "kind" ? "exitMultiple" : field;
    if (!isGuess(guess)) return;
    const key = keyOf(name, guess);
    setState(retaking(({ taken }) => ({ edited: new Set(taken.edited).add(key), open: taken.open === key ? null : taken.open })));
  }, []);

  /** Note what `accept` wrote for these Scenarios; the form itself is the caller's to change. */
  const noteAccepted = useCallback((form: ProjectionForm, names: readonly ScenarioName[]) => {
    setState(retaking(({ proposal, taken }) => {
      const keys = proposal.figures
        .filter((f) => names.includes(f.scenario) && !agreed(f))
        .map((f) => keyOf(f.scenario, f.guess));
      const added = names.filter((name) => untouched(form.scenarios[name]));
      return {
        accepted: new Set([...taken.accepted, ...keys]),
        // Add wrote every figure, cleared ones included, so each has its mark again.
        edited: new Set([...taken.edited].filter((key) => !added.some((name) => key.startsWith(`${name}.`)))),
        added: new Set([...taken.added, ...added]),
      };
    }));
  }, []);

  return { state, busy: state.status === "streaming", start, dismiss, toggle, markEdited, noteAccepted };
}

export type Suggestion = ReturnType<typeof useSuggestion>;

/** Why the server refused a request before the model: 503 and 429 each have their own message. */
async function refusal(response: Response): Promise<Failure> {
  if (response.status === 503) return "unavailable";
  if (response.status !== 429) return "error";
  const problem = (await response.json().catch(() => null)) as { resetsAt?: unknown } | null;
  return typeof problem?.resetsAt === "string" ? { resetsAt: problem.resetsAt } : "error";
}

export const figureFor = (proposal: ProposalEvent, key: FigureKey) =>
  proposal.figures.find((figure) => keyOf(figure.scenario, figure.guess) === key);

export const isGuess = (field: ScenarioField): field is Guess => field !== "horizon";

/** The figure in this row whose Rationale is open, if any. */
export function openIn(answered: Answered, guess: Guess) {
  const name = SCENARIO_NAMES.find((scenario) => answered.taken.open === keyOf(scenario, guess));
  const figure = name && figureFor(answered.proposal, keyOf(name, guess));
  return name && figure ? { name, key: keyOf(name, guess), figure } : null;
}

/** The proposed figure in the units its field is typed in. */
const proposedText = (figure: ProposedFigure) => toUi(figure.value, SCENARIO_UNITS[figure.guess]);

/** The proposed figure as the page prints it: the exit multiple with its kind. */
export const proposedPrint = (figure: ProposedFigure) =>
  `${proposedText(figure)}${figure.multipleKind ? ` ${KIND_LABEL[figure.multipleKind]}` : ""}`;

const horizonText = (proposal: ProposalEvent, name: ScenarioName) => toUi(proposal.horizons[name], SCENARIO_UNITS.horizon);

/** Whether the proposal is what the field already says, figure and kind, as the field would print it. */
const sameAsForm = (figure: ProposedFigure, scenario: ScenarioForm) =>
  parseFigure(scenario[figure.guess]) === parseFigure(proposedText(figure)) &&
  (figure.guess !== "exitMultiple" || figure.multipleKind === scenario.kind);

/**
 * Whether two wire values print alike in a guess's field: the test the API holds a Review's
 * `agrees` to, so that a Review never disagrees by less than the page shows (ADR 0011).
 */
export const printAlike = (guess: Guess, a: number, b: number) =>
  toUi(a, SCENARIO_UNITS[guess]) === toUi(b, SCENARIO_UNITS[guess]);

/**
 * Whether the field still holds a figure the Review agreed with, judged as the API judged it:
 * printed alike, so 8.04 typed and 8 agreed with still agree, and Accept leaves the 8.04.
 */
const stillAgreed = (figure: ProposedFigure, scenario: ScenarioForm) => {
  const given = sentFigure(scenario, figure.guess);
  return (
    given !== null &&
    printAlike(figure.guess, given, figure.value) &&
    (figure.guess !== "exitMultiple" || figure.multipleKind === scenario.kind)
  );
};

/**
 * Whether the column holds the Horizon its figures were proposed for. It may not: the request
 * could not send it (blank or mistyped), or the user changed it while the answer was written.
 */
const sameHorizon = (proposal: ProposalEvent, name: ScenarioName, scenario: ScenarioForm) =>
  horizonOf(scenario) === proposal.horizons[name];

/**
 * The proposed figures still pencilled into a column that Accept would write: all of them, less
 * those the user typed over and those a Review agreed with, which are the user's already.
 */
const marked = ({ proposal, taken }: Answered, name: ScenarioName) =>
  proposal.figures.filter(
    (figure) => figure.scenario === name && !agreed(figure) && !taken.edited.has(keyOf(name, figure.guess)),
  );

/** A proposed net margin the calculator does not use: the Scenario is on price-to-sales. */
export const notUsedOn = (field: ScenarioField, scenario: ScenarioForm) => field === "futureNetMargin" && scenario.kind === "ps";

export type Mark = {
  text: string;
  spoken: string;
  /** A figure's mark opens its Rationale; a Horizon's only says something. */
  figure: FigureKey | null;
  /** Nothing to change: agreement, or a figure already accepted. */
  quiet: boolean;
  /** A net margin on a price-to-sales Scenario, which the calculator does not use. */
  notUsed: boolean;
};

/**
 * The pencil mark under a field. A proposed figure is marked until the user types over it: an
 * arrow where it would change the field, an equals sign where it agrees, a tick once accepted. A
 * Review says so where it agrees, with a tick and "reasonable", and marks a figure for a field the
 * user left blank with a plus. The Horizon is not the AI's to propose, but Accept writes back the
 * one the figures were proposed for, so a column whose Horizon differs is marked too, and an added
 * column says where its Horizon came from.
 */
export function markFor(answered: Answered, name: ScenarioName, field: ScenarioField, scenario: ScenarioForm): Mark | null {
  const { proposal, taken } = answered;
  if (!isGuess(field)) {
    const years = horizonText(proposal, name);
    if (!sameHorizon(proposal, name, scenario)) {
      return { text: `→ ${years}`, spoken: `Proposed for ${years} years`, figure: null, quiet: false, notUsed: false };
    }
    if (!taken.added.has(name)) return null;
    // Said by the server, which decided it: the page does not work it out again.
    const from = proposal.horizonFrom[name];
    if (from === "own") return null;
    return from === "default"
      ? { text: "default", spoken: `Horizon set to the default, ${years} years`, figure: null, quiet: true, notUsed: false }
      : { text: `from ${SCENARIO_TITLE[from]}`, spoken: `Horizon taken from ${SCENARIO_TITLE[from]}`, figure: null, quiet: true, notUsed: false };
  }
  const key = keyOf(name, field);
  const figure = figureFor(proposal, key);
  if (!figure || taken.edited.has(key)) return null;
  const notUsed = notUsedOn(field, scenario);
  const unused = notUsed ? `; not used while ${SCENARIO_TITLE[name]} is on P/S` : "";
  const printed = proposedPrint(figure);
  if (agreed(figure)) {
    // Agreed with a figure the user has changed since: as typed over, with nothing to accept.
    return stillAgreed(figure, scenario)
      ? { text: "✓ reasonable", spoken: `AI Review: reasonable${unused}`, figure: key, quiet: true, notUsed }
      : null;
  }
  if (!sameAsForm(figure, scenario)) {
    // Not once the user has filled the field in, as they may while the answer is written.
    return figure.verdict === "fillsBlank" && scenario[field].trim() === ""
      ? { text: `+ ${printed}`, spoken: `AI proposes ${printed} for the blank field${unused}`, figure: key, quiet: false, notUsed }
      : { text: `→ ${printed}`, spoken: `AI proposes ${printed}${unused}`, figure: key, quiet: false, notUsed };
  }
  return taken.accepted.has(key)
    ? { text: "✓", spoken: `Accepted from the AI${unused}`, figure: key, quiet: true, notUsed }
    : { text: `= ${printed}`, spoken: `AI proposes ${printed}, the same as yours${unused}`, figure: key, quiet: true, notUsed };
}

/** What a column's Accept would do: add a Scenario the user does not have, change one, or nothing. */
export type Offer = "add" | "accept" | "accepted" | "none";

/** Whether pressing the column's button would write anything into the form. */
export const takes = (offer: Offer) => offer === "add" || offer === "accept";

export function offerFor(answered: Answered, name: ScenarioName, scenario: ScenarioForm): Offer {
  if (untouched(scenario)) return "add";
  if (!sameHorizon(answered.proposal, name, scenario) || marked(answered, name).some((figure) => !sameAsForm(figure, scenario))) {
    return "accept";
  }
  return answered.proposal.figures.some((figure) => figure.scenario === name && answered.taken.accepted.has(keyOf(name, figure.guess)))
    ? "accepted"
    : "none";
}

export const proposalChangesForm = (answered: Answered, form: ProjectionForm) =>
  SCENARIO_NAMES.some((name) => takes(offerFor(answered, name, form.scenarios[name])));

/**
 * The form with these Scenarios' proposed figures written in, as typing them would, less any the
 * user has typed over since, and each one's Horizon set to the one the server decided and told the
 * model: the figures were proposed for that Horizon, whatever the column says now. An empty column
 * takes every figure: a field cleared to nothing holds no figure of the user's to keep.
 */
export function accept(form: ProjectionForm, answered: Answered, names: readonly ScenarioName[]): ProjectionForm {
  const scenarios = { ...form.scenarios };
  for (const name of names) {
    const next = { ...scenarios[name], horizon: horizonText(answered.proposal, name) };
    const figures = untouched(form.scenarios[name])
      ? answered.proposal.figures.filter((figure) => figure.scenario === name)
      : marked(answered, name);
    for (const figure of figures) {
      next[figure.guess] = proposedText(figure);
      if (figure.guess === "exitMultiple" && figure.multipleKind) next.kind = figure.multipleKind;
    }
    scenarios[name] = next;
  }
  return { ...form, scenarios };
}
