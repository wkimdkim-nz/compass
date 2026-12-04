// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// Variant B, "Bottom sheet": a bar fixed to the window's foot holds the buttons; the answer opens
// above it as a sheet with the prose first, then one comparison table (yours over the AI's), accept-all primary.

import { Fragment, useId, useState } from "react";
import { AiDisclaimerPrototype, aiTitle, AskButtonPrototype, SourcesPrototype, StreamedProsePrototype } from "./AiPiecesPrototype";
import { changes, GUESSES, printed, type GuessField } from "./aiSuggestionCannedPrototype";
import { BLANK } from "./figures";
import { SCENARIO_NAMES } from "./projectionApi";
import { SCENARIO_TITLE, scenarioTitles } from "./projectionForm";
import { DAILY_LIMIT, FAILED_MESSAGE, INCOMPLETE_MESSAGE, type AiPrototype } from "./useAiRequestPrototype";

export function VariantBPrototype({ ai }: { ai: AiPrototype }) {
  const [expanded, setExpanded] = useState(true);
  const [why, setWhy] = useState<GuessField | null>(null);
  const reasonId = useId();
  const bodyId = useId();
  const { request, proposal, accepted, form } = ai;
  const answering = request.status === "streaming" || request.status === "done" || request.status === "incomplete";

  const asking: AiPrototype = {
    ...ai,
    start: (kind) => {
      setExpanded(true);
      setWhy(null);
      ai.start(kind);
    },
  };

  return (
    <>
      {/* Keeps the Save actions and the footer clear of the bar. */}
      <div aria-hidden="true" className="h-[9rem]" />
      <section aria-label="AI Suggestion and Review" className="fixed z-10 border-t-2 border-rule bg-paper" style={{ left: 0, right: 0, bottom: 0 }}>
        <div className="sheet overflow-y-auto py-3" style={{ maxHeight: "75dvh" }}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <AskButtonPrototype ai={asking} kind="suggestion" className="btn btn-quiet" reasonId={reasonId} />
            <AskButtonPrototype ai={asking} kind="review" className="btn btn-quiet" reasonId={reasonId} />
            <span className="note">
              {ai.remaining} of {DAILY_LIMIT} left today
            </span>
            {answering && (
              <button type="button" className="link ml-auto py-2" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
                {expanded ? "Hide" : `Show ${aiTitle(request.kind)}`}
              </button>
            )}
          </div>
          {ai.unavailable ? (
            <p id={reasonId} className="mt-2 text-sm">
              {ai.unavailable}
            </p>
          ) : (
            !answering && <p className="note mt-2 text-xs">Figures and Horizons go to Anthropic's Claude; a Review sends your assumptions too. Nothing about you is sent.</p>
          )}
          {request.status === "failed" && (
            <p role="alert" className="mt-2 text-sm font-medium">
              {FAILED_MESSAGE}{" "}
              <button type="button" className="link font-normal" onClick={ai.dismiss}>
                Dismiss
              </button>
            </p>
          )}

          {answering && (
            <div id={bodyId} hidden={!expanded} className="mt-3 border-t border-hairline pt-3 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <b className="text-base font-semibold">{aiTitle(request.kind)}</b>
                {request.status === "streaming" && <span className="note">writing…</span>}
                {request.status === "incomplete" && <b className="border border-ink px-1 text-xs font-medium">Incomplete</b>}
              </p>
              <StreamedProsePrototype text={request.text} streaming={request.status === "streaming"} className="mt-2 max-w-[60ch]" />

              {request.status === "incomplete" && (
                <p role="alert" className="mt-3 font-medium">
                  {INCOMPLETE_MESSAGE}
                </p>
              )}

              {proposal && (
                <>
                  <table className="statement-table mt-4" aria-label={`${aiTitle(proposal.kind)}: your figures and the AI's`}>
                    <thead>
                      <tr>
                        <th scope="col">
                          Yours, <span className="text-pencil">then the AI's</span>
                        </th>
                        {SCENARIO_NAMES.map((name) => (
                          <th key={name} scope="col">
                            {SCENARIO_TITLE[name]}
                            {proposal.scenarios[name].addition && <span className="font-normal"> · new</span>}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {GUESSES.map(({ field, short, label }) => (
                        <Fragment key={field}>
                          <tr>
                            <th scope="row" className="label">
                              <button type="button" className="link py-2 text-left" aria-expanded={why === field} aria-label={`${label}: why`} onClick={() => setWhy(why === field ? null : field)}>
                                {short}
                              </button>
                              <small aria-hidden="true">{why === field ? "hide why" : "why?"}</small>
                            </th>
                            {SCENARIO_NAMES.map((name) => {
                              const figure = proposal.scenarios[name].figures[field];
                              const mine = form.scenarios[name];
                              const changed = changes(field, figure, mine);
                              return (
                                <td key={name} className="num h-auto py-2">
                                  <span className="block text-xs text-ink-2">
                                    <span className="sr-only">Yours: </span>
                                    {printed(field, mine[field], mine.kind) || BLANK}
                                  </span>
                                  <span className={`block font-medium ${changed ? "text-pencil" : ""}`}>
                                    <span className="sr-only">AI: </span>
                                    {figure.verdict === "agrees" ? "✓ reasonable" : changed ? printed(field, figure.value, figure.kind) : "same"}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                          {why === field && (
                            <tr>
                              <td colSpan={4} className="h-auto bg-paper-2 py-3">
                                <div className="px-2">
                                  {SCENARIO_NAMES.map((name) => {
                                    const figure = proposal.scenarios[name].figures[field];
                                    return (
                                      <div key={name} className="mb-3">
                                        <p>
                                          <b className="font-semibold">{SCENARIO_TITLE[name]}</b>{" "}
                                          <span className="note">
                                            {figure.verdict === "agrees" ? "reasonable, no change" : `AI ${printed(field, figure.value, figure.kind)}`}
                                          </span>
                                        </p>
                                        <p className="max-w-[60ch]">{figure.rationale}</p>
                                        <SourcesPrototype sources={figure.sources} />
                                      </div>
                                    );
                                  })}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                      <tr>
                        <th scope="row" className="label">
                          One column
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
                    </tbody>
                  </table>
                  <p role="status" className="note mt-2">
                    {accepted.length === 0
                      ? "Nothing in the form changes until you accept."
                      : `Accepted into the form: ${scenarioTitles(SCENARIO_NAMES.filter((name) => accepted.includes(name)))}. Not saved; Save is still yours to press.`}
                  </p>
                </>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-4">
                {proposal && !ai.allAccepted && (
                  <button type="button" className="btn mt-[0]" onClick={ai.acceptAll}>
                    Accept all
                  </button>
                )}
                {request.status !== "streaming" && (
                  <button type="button" className="btn btn-quiet" onClick={ai.dismiss}>
                    {ai.allAccepted ? "Close" : "Dismiss"}
                  </button>
                )}
              </div>
              <AiDisclaimerPrototype className="text-xs" />
            </div>
          )}
        </div>
      </section>
    </>
  );
}
