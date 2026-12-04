// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// Variant C, "Step through the reasons": a section after the outputs and before Save. One Scenario
// at a time; each guess is its Rationale first and its figures second; accept or keep, then the next.

import { useId, useRef, useState } from "react";
import { AiDisclaimerPrototype, aiTitle, AskButtonPrototype, SourcesPrototype, StreamedProsePrototype } from "./AiPiecesPrototype";
import { changes, GUESSES, printed } from "./aiSuggestionCannedPrototype";
import { SCENARIO_NAMES } from "./projectionApi";
import { SCENARIO_TITLE, scenarioTitles } from "./projectionForm";
import { DAILY_LIMIT, FAILED_MESSAGE, INCOMPLETE_MESSAGE, SENT_LINE, type AiPrototype } from "./useAiRequestPrototype";

const LAST = SCENARIO_NAMES.length;

export function VariantCPrototype({ ai }: { ai: AiPrototype }) {
  /** 0 to 2 is a Scenario; `LAST` is the closing summary. */
  const [step, setStep] = useState(0);
  const titleId = useId();
  const reasonId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { request, proposal, accepted, form } = ai;

  // The heading is one element across every step, so it can take the focus as the step changes.
  const go = (next: number) => {
    setStep(next);
    heading.current?.focus();
  };

  const asking: AiPrototype = {
    ...ai,
    start: (kind) => {
      setStep(0);
      ai.start(kind);
    },
  };

  const name = SCENARIO_NAMES[Math.min(step, LAST - 1)];
  const kept = SCENARIO_NAMES.filter((n) => !accepted.includes(n));

  return (
    <section aria-labelledby={titleId}>
      <div className="caption">
        <span id={titleId}>A second opinion</span>
        <span className="units">
          {ai.remaining} of {DAILY_LIMIT} requests left today
        </span>
      </div>

      <ul className="text-sm">
        <li className="flex items-center gap-4 border-b border-hairline py-3">
          <AskButtonPrototype ai={asking} kind="suggestion" className="btn btn-quiet w-[6rem] shrink-0 justify-center" reasonId={reasonId} />
          <span>
            <b className="font-medium">The AI's own range.</b> A Bear, Base and Bull for this Company, with its reasons. It does not see your guesses.
          </span>
        </li>
        <li className="flex items-center gap-4 border-b border-hairline py-3">
          <AskButtonPrototype ai={asking} kind="review" className="btn btn-quiet w-[6rem] shrink-0 justify-center" reasonId={reasonId} />
          <span>
            <b className="font-medium">A check of yours.</b> Which of your guesses look reasonable, which it would change, and a figure for any blank.
          </span>
        </li>
      </ul>
      {ai.unavailable ? (
        <p id={reasonId} className="mt-3 text-sm">
          {ai.unavailable}
        </p>
      ) : (
        <p className="note mt-3 max-w-[60ch] text-xs">{SENT_LINE}</p>
      )}

      {request.status === "failed" && (
        <div role="alert" className="statement-note mt-4">
          <p>
            <b>{FAILED_MESSAGE}</b>{" "}
            <button type="button" className="link" onClick={ai.dismiss}>
              Dismiss
            </button>
          </p>
        </div>
      )}

      {(request.status === "streaming" || request.status === "done" || request.status === "incomplete") && (
        <div className="mt-6">
          <p className="flex flex-wrap items-baseline gap-x-3">
            <b className="text-lg font-semibold">{aiTitle(request.kind)}</b>
            {request.status === "streaming" && <span className="note">writing…</span>}
            {request.status === "incomplete" && <b className="border border-ink px-1 text-xs font-medium">Incomplete</b>}
          </p>
          <AiDisclaimerPrototype className="mt-[0]" />
          <StreamedProsePrototype text={request.text} streaming={request.status === "streaming"} className="mt-3 max-w-[60ch]" />

          {request.status === "incomplete" && (
            <div role="alert" className="statement-note mt-4">
              <p>
                <b>{INCOMPLETE_MESSAGE}</b>{" "}
                <button type="button" className="link" onClick={ai.dismiss}>
                  Dismiss
                </button>
              </p>
            </div>
          )}

          {proposal && (
            <div className="mt-6 border-t-2 border-rule pt-4">
              <p className="note">
                {step < LAST ? `Scenario ${step + 1} of ${LAST}` : "Finished"}
                <span className="ml-3" aria-hidden="true">
                  {SCENARIO_NAMES.map((n, at) => (
                    <span key={n} className={at === step ? "font-semibold text-ink" : accepted.includes(n) ? "text-pencil" : undefined}>
                      {at > 0 && " · "}
                      {SCENARIO_TITLE[n]}
                      {accepted.includes(n) && " ✓"}
                    </span>
                  ))}
                </span>
              </p>
              <h2 ref={heading} tabIndex={-1} className="mt-1 text-title font-semibold tracking-tight outline-none">
                {step < LAST ? SCENARIO_TITLE[name] : "What you took"}
              </h2>

              {step < LAST ? (
                <>
                  {proposal.scenarios[name].addition && (
                    <p className="mt-1 text-sm">You have no {SCENARIO_TITLE[name]} yet. Accepting adds it, with the Horizon you set elsewhere.</p>
                  )}
                  {GUESSES.map(({ field, label }) => {
                    const figure = proposal.scenarios[name].figures[field];
                    const mine = form.scenarios[name];
                    const yours = printed(field, mine[field], mine.kind);
                    return (
                      <div key={field} className="border-b border-hairline py-4">
                        <h3 className="text-sm font-medium text-ink-2">{label}</h3>
                        <p className="mt-1 max-w-[60ch]">{figure.rationale}</p>
                        <SourcesPrototype sources={figure.sources} />
                        <p className="mt-2 text-sm">
                          {figure.verdict === "agrees" ? (
                            <>
                              <span className="text-ink-2">Yours</span> {yours} · <b className="font-medium">✓ reasonable, no change</b>
                            </>
                          ) : !changes(field, figure, mine) ? (
                            <>
                              <span className="text-ink-2">Yours and the AI's</span> {yours}
                            </>
                          ) : (
                            <>
                              <span className="text-ink-2">Yours</span> {yours || "blank"} <span aria-hidden="true">→</span>{" "}
                              <span className="text-ink-2">AI</span> <b className="font-medium text-pencil">{printed(field, figure.value, figure.kind)}</b>
                            </>
                          )}
                        </p>
                      </div>
                    );
                  })}

                  <div className="mt-4 flex flex-wrap items-center gap-4">
                    {accepted.includes(name) ? (
                      <button type="button" className="btn mt-[0]" onClick={() => go(step + 1)}>
                        {SCENARIO_TITLE[name]} accepted · Next
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn mt-[0]"
                          onClick={() => {
                            ai.accept([name]);
                            go(step + 1);
                          }}
                        >
                          {proposal.scenarios[name].addition ? "Add" : "Accept"} {SCENARIO_TITLE[name]}
                        </button>
                        <button type="button" className="btn btn-quiet" onClick={() => go(step + 1)}>
                          {proposal.scenarios[name].addition ? "Leave it out" : "Keep mine"}
                        </button>
                      </>
                    )}
                    {step > 0 && (
                      <button type="button" className="link py-2 text-sm" onClick={() => go(step - 1)}>
                        Back
                      </button>
                    )}
                  </div>
                  <p className="mt-4 flex flex-wrap gap-4 text-sm">
                    <button
                      type="button"
                      className="link py-1"
                      onClick={() => {
                        ai.acceptAll();
                        go(LAST);
                      }}
                    >
                      Accept all three
                    </button>
                    <button type="button" className="link py-1" onClick={ai.dismiss}>
                      Dismiss
                    </button>
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-2 max-w-[60ch]">
                    {accepted.length > 0 ? `Accepted into the form: ${scenarioTitles(SCENARIO_NAMES.filter((n) => accepted.includes(n)))}. ` : "Nothing accepted. "}
                    {kept.length > 0 && `Left as you had it: ${scenarioTitles(kept)}. `}
                  </p>
                  <p className="note mt-2 max-w-[60ch]">
                    The outputs above follow the form as it now stands. Nothing is saved until you press Save, and the reasons are not kept once you
                    leave this page.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-4">
                    <button type="button" className="btn mt-[0]" onClick={ai.dismiss}>
                      Close
                    </button>
                    <button type="button" className="link py-2 text-sm" onClick={() => go(LAST - 1)}>
                      Back
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
