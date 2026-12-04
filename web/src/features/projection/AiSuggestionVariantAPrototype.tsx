// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// Variant A, "Pencil marks in the table": the proposal is written under each of the user's own
// figures in the Assumptions table; a mark opens its Rationale in a row beneath; accept sits in the column.

import { useId, useState } from "react";
import { AiDisclaimerPrototype, aiTitle, AskButtonPrototype, SourcesPrototype, StreamedProsePrototype } from "./AiPiecesPrototype";
import type { AiSlots } from "./AiSuggestionPrototype";
import { changes, GUESSES, KIND_LABEL, KIND_TITLE, printed, type GuessField, type ProposedFigure } from "./aiSuggestionCannedPrototype";
import { BLANK } from "./figures";
import { SCENARIO_NAMES, type ScenarioName } from "./projectionApi";
import { SCENARIO_TITLE, scenarioTitles, type ScenarioForm } from "./projectionForm";
import { DAILY_LIMIT, FAILED_MESSAGE, INCOMPLETE_MESSAGE, SENT_LINE, type AiPrototype } from "./useAiRequestPrototype";

const isGuess = (field: string): field is GuessField => GUESSES.some((guess) => guess.field === field);

/** The mark as it fits a 76px column: an arrow for a change, a plus for a blank, a tick for agreement. */
function mark(field: GuessField, figure: ProposedFigure, mine: ScenarioForm) {
  const theirs = field === "exitMultiple" ? `${figure.value} ${KIND_LABEL[figure.kind ?? "pe"]}` : figure.value;
  const yours = printed(field, mine[field], mine.kind);
  if (figure.verdict === "agrees") return { text: "✓ reasonable", changed: false, spoken: `the AI finds your ${yours} reasonable` };
  if (!changes(field, figure, mine)) return { text: `= ${theirs}`, changed: false, spoken: `the AI proposes ${printed(field, figure.value, figure.kind)}, the same as yours` };
  return {
    text: `${yours ? "→" : "+"} ${theirs}`,
    changed: true,
    spoken: `the AI proposes ${printed(field, figure.value, figure.kind)}; ${yours ? `yours is ${yours}` : "you have none"}`,
  };
}

export function useVariantAPrototype(ai: AiPrototype): AiSlots {
  const [open, setOpen] = useState<{ name: ScenarioName; field: GuessField } | null>(null);
  const [proseHidden, setProseHidden] = useState(false);
  const reasonId = useId();
  const { request, proposal, accepted, form } = ai;

  const asking: AiPrototype = {
    ...ai,
    start: (kind) => {
      setOpen(null);
      setProseHidden(false);
      ai.start(kind);
    },
  };

  const underCaption = (
    <div className="border-b border-hairline py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <AskButtonPrototype ai={asking} kind="suggestion" className="btn btn-quiet" reasonId={reasonId} />
        <AskButtonPrototype ai={asking} kind="review" className="btn btn-quiet" reasonId={reasonId} />
        <span className="note">
          {ai.remaining} of {DAILY_LIMIT} left today
        </span>
      </div>
      {ai.unavailable ? (
        <p id={reasonId} className="mt-2">
          {ai.unavailable}
        </p>
      ) : (
        <p className="note mt-2 text-xs">{SENT_LINE}</p>
      )}

      {request.status === "failed" && (
        <p role="alert" className="mt-3 font-medium">
          {FAILED_MESSAGE}{" "}
          <button type="button" className="link font-normal" onClick={ai.dismiss}>
            Dismiss
          </button>
        </p>
      )}

      {(request.status === "streaming" || request.status === "done" || request.status === "incomplete") && (
        <section aria-label={aiTitle(request.kind)} className="mt-3 border-t border-rule pt-3">
          <p className="flex flex-wrap items-baseline gap-x-3">
            <b className="font-semibold">{aiTitle(request.kind)}</b>
            {request.status === "streaming" && <span className="note">writing…</span>}
            {request.status === "incomplete" && <b className="border border-ink px-1 text-xs font-medium">Incomplete</b>}
            {request.status === "done" && (
              <button type="button" className="link ml-auto text-xs" aria-expanded={!proseHidden} onClick={() => setProseHidden(!proseHidden)}>
                {proseHidden ? "Show summary" : "Hide summary"}
              </button>
            )}
          </p>
          {!proseHidden && <StreamedProsePrototype text={request.text} streaming={request.status === "streaming"} className="mt-2 max-w-[60ch]" />}

          {request.status === "incomplete" && (
            <p role="alert" className="mt-3 font-medium">
              {INCOMPLETE_MESSAGE}
            </p>
          )}
          {request.status === "done" && (
            <p role="status" className="mt-3">
              {accepted.length === 0
                ? `The ${KIND_TITLE[request.kind]} is pencilled in under your own figures below. Press a mark to read its Rationale. Nothing changes until you accept.`
                : `Accepted into the form: ${scenarioTitles(SCENARIO_NAMES.filter((name) => accepted.includes(name)))}. Not saved; Save is still yours to press.`}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-4">
            {request.status === "done" && !ai.allAccepted && (
              <button type="button" className="btn btn-quiet" onClick={ai.acceptAll}>
                Accept all
              </button>
            )}
            {request.status !== "streaming" && (
              <button type="button" className="link" onClick={ai.dismiss}>
                {ai.allAccepted ? "Close" : "Dismiss"}
              </button>
            )}
          </div>
          <AiDisclaimerPrototype className="text-xs" />
        </section>
      )}
    </div>
  );

  if (!proposal) return { underCaption };

  return {
    underCaption,

    cell: (name, field) => {
      if (!isGuess(field) || accepted.includes(name)) return null;
      const { text, changed, spoken } = mark(field, proposal.scenarios[name].figures[field], form.scenarios[name]);
      const isOpen = open?.name === name && open.field === field;
      const label = GUESSES.find((guess) => guess.field === field)!.label.toLowerCase();
      return (
        <button
          type="button"
          className={`block w-full cursor-pointer py-1 text-right text-xs font-medium ${changed ? "text-pencil" : "text-ink-2"}${isOpen ? " bg-pencil-tint" : ""}`}
          aria-expanded={isOpen}
          aria-label={`${SCENARIO_TITLE[name]} ${label}: ${spoken}. Rationale`}
          onClick={() => setOpen(isOpen ? null : { name, field })}
        >
          {text}
        </button>
      );
    },

    afterRow: (field) => {
      if (!open || open.field !== field || accepted.includes(open.name)) return null;
      const figure = proposal.scenarios[open.name].figures[open.field];
      const mine = form.scenarios[open.name];
      const guess = GUESSES.find((g) => g.field === field)!;
      return (
        <tr>
          <td colSpan={4} className="h-auto bg-paper-2 py-3 text-sm">
            <div className="px-2">
              <p>
                <b className="font-semibold">
                  {SCENARIO_TITLE[open.name]} · {guess.label}
                </b>
              </p>
              <p className="note">
                Yours {printed(open.field, mine[open.field], mine.kind) || BLANK}
                {figure.verdict === "agrees" ? " · reasonable, no change" : ` → AI ${printed(open.field, figure.value, figure.kind)}`}
              </p>
              <p className="mt-2 max-w-[60ch]">{figure.rationale}</p>
              <SourcesPrototype sources={figure.sources} />
              <button type="button" className="link mt-1 py-1 text-xs" onClick={() => setOpen(null)}>
                Close
              </button>
            </div>
          </td>
        </tr>
      );
    },

    beforeOutputs: (
      <tr>
        <th scope="row" className="label">
          {aiTitle(proposal.kind)} <small>take a column's figures</small>
        </th>
        {SCENARIO_NAMES.map((name) => {
          const { addition, figures } = proposal.scenarios[name];
          const anyChange = GUESSES.some(({ field }) => changes(field, figures[field], form.scenarios[name]));
          return (
            <td key={name} className="num text-xs">
              {accepted.includes(name) ? (
                <span className="text-ink-2">Accepted</span>
              ) : !anyChange ? (
                <span className="text-ink-2">No change</span>
              ) : (
                <button type="button" className="link py-2 font-medium" aria-label={`${addition ? "Add" : "Accept"} the AI's ${SCENARIO_TITLE[name]}`} onClick={() => ai.accept([name])}>
                  {addition ? "Add" : "Accept"}
                </button>
              )}
            </td>
          );
        })}
      </tr>
    ),
  };
}
