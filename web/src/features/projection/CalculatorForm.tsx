import { Fragment, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Disclaimer } from "../../app/Disclaimer";
import { PROJECTIONS_PATH } from "../../app/paths";
import { AiAsk, type LookupOutcome } from "../ai/AiAsk";
import { RationaleRow } from "../ai/RationaleRow";
import { accept, isGuess, markFor, openIn, offerFor, proposalChangesForm, useSuggestion, type Offer } from "../ai/suggestion";
import { GuideHelp } from "../guide/GuideHelp";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { ConfirmReplaceDialog } from "./ConfirmReplaceDialog";
import { printDate } from "./dates";
import { BLANK, formatOutputs } from "./figures";
import { OutputRows } from "./OutputRows";
import {
  type BaseFactsResponse,
  type Company,
  SCENARIO_NAMES,
  toSummary,
  type ExitMultipleKind,
  type LoadedProjectionResponse,
  type ScenarioName,
  type SeededScenario,
} from "./projectionApi";
import {
  buildForm,
  currentMarginText,
  preview,
  SCENARIO_TITLE,
  type BaseFactsForm,
  type ProjectionForm,
  type ScenarioField,
} from "./projectionForm";
import { useSaveProjection } from "./useSaveProjection";

type Props = {
  company: Company;
  /** Fresh from the lookup; absent when it could not pre-fill. */
  baseFacts: BaseFactsResponse | undefined;
  lookup: LookupOutcome;
  /** The lookup's Bear / Base / Bull defaults; empty when it had none to give. */
  seeded: SeededScenario[];
  /** The user's saved projection for this company, as the page loaded it. */
  saved: LoadedProjectionResponse | undefined;
  /** The statement note printed above the base facts. */
  notice: ReactNode;
};

const FACT_ROWS: { field: keyof BaseFactsForm; guide: string; label: ReactNode; name: string; aria: string; source: string; wide?: boolean }[] = [
  { field: "price", guide: "share-price", label: "Share price", name: "Share price", aria: "Share price", source: "Finnhub, per share" },
  {
    field: "revenue",
    guide: "revenue-ttm",
    label: (
      <>
        Revenue<span className="long">, trailing twelve months</span>
        <span className="short"> TTM</span>
      </>
    ),
    name: "Revenue, trailing twelve months",
    aria: "Revenue, trailing twelve months, millions",
    source: "SEC EDGAR, TTM",
    wide: true,
  },
  {
    field: "shares",
    guide: "diluted-shares",
    label: (
      <>
        Shares <span className="long">outstanding, </span>diluted
      </>
    ),
    name: "Shares outstanding, diluted",
    aria: "Shares outstanding, diluted, millions",
    source: "SEC EDGAR, weighted average",
    wide: true,
  },
];

const ASSUMPTION_ROWS: { field: ScenarioField; guide: string; label: string; small: string; aria: string }[] = [
  { field: "horizon", guide: "horizon", label: "Horizon", small: "years", aria: "horizon, years" },
  { field: "growthRate", guide: "revenue-growth", label: "Revenue growth", small: "% per year", aria: "revenue growth, percent per year" },
  { field: "futureNetMargin", guide: "future-net-margin", label: "Future net margin", small: "%", aria: "future net margin, percent" },
  { field: "exitMultiple", guide: "exit-multiple", label: "Exit multiple", small: "P/E on earnings, or P/S on revenue", aria: "exit multiple" },
  { field: "dilutionRate", guide: "share-dilution", label: "Share dilution", small: "% per year; buybacks in parentheses", aria: "share dilution, percent per year" },
];

const OFFER_TEXT: Record<Offer, string> = { add: "Add", accept: "Accept", accepted: "Accepted", none: "No change" };

const takes = (offer: Offer) => offer === "add" || offer === "accept";

const KINDS: { kind: ExitMultipleKind; label: string }[] = [
  { kind: "pe", label: "P/E" },
  { kind: "ps", label: "P/S" },
];

/** How long the output rows hold their tint after an edit, so the chain from a guess to the total shows; the fade after it is the stylesheet's. */
const TINT_MS = 700;

/**
 * The statement: base facts, the assumptions table with its output rows, and the save. Every
 * keystroke recomputes each column with the TypeScript calculator; a save shows the .NET
 * calculator's outputs in their place until the next edit.
 */
export function CalculatorForm({ company, baseFacts, lookup, seeded, saved, notice }: Props) {
  const [baseline, setBaseline] = useState(() => buildForm(baseFacts, saved?.scenarios ?? seeded));
  const [form, setForm] = useState(baseline);
  const [restated, setRestated] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [tinted, setTinted] = useState(false);

  const { save, noteEdit, exists, lastSaved, busy, serverOutputs, problems } = useSaveProjection({
    company,
    alreadySaved: saved !== undefined,
    onSaved: (sent) => {
      setBaseline(sent);
      setRestated(false);
    },
  });

  const suggestion = useSuggestion(company.ticker);
  const answered = suggestion.state.status === "done" ? suggestion.state : null;
  const markId = useId();

  const navigate = useNavigate();
  const savedOn = saved && printDate(saved.updatedAt, "local");
  // A save's own answer, when there is one: the page's copy is re-fetched a moment after it.
  const deletable = lastSaved ?? saved;
  const results = useMemo(() => preview(form), [form]);

  useEffect(() => {
    if (!tinted) return;
    const timer = setTimeout(() => setTinted(false), TINT_MS);
    return () => clearTimeout(timer);
  }, [tinted, form]);

  const edit = (next: ProjectionForm) => {
    noteEdit();
    setForm(next);
    setTinted(true);
  };
  const editFact = (field: keyof BaseFactsForm, text: string) => edit({ ...form, facts: { ...form.facts, [field]: text } });
  const editScenario = (name: ScenarioName, field: ScenarioField | "kind", text: string) => {
    suggestion.edited(name, field);
    edit({ ...form, scenarios: { ...form.scenarios, [name]: { ...form.scenarios[name], [field]: text } } });
  };
  const acceptScenarios = (names: readonly ScenarioName[]) => {
    if (!answered) return;
    suggestion.accepted(form, names);
    edit(accept(form, answered, names));
  };

  const restate = () => {
    const defaults = buildForm(baseFacts, seeded);
    // The base facts on the page stay: only the assumptions go back to what the filings seed.
    const next = { facts: form.facts, scenarios: defaults.scenarios };
    setBaseline({ facts: baseline.facts, scenarios: defaults.scenarios });
    edit(next);
    setRestated(true);
  };

  const confirmReplace = () => {
    setConfirming(false);
    void save(form);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (exists) setConfirming(true);
    else void save(form);
  };

  const shown = (name: ScenarioName) => {
    const outputs = serverOutputs?.[name] ?? (results[name].status === "ok" ? results[name].outputs : undefined);
    return outputs && formatOutputs(outputs);
  };
  const currentMargin = currentMarginText(baseFacts);

  return (
    <form onSubmit={submit} noValidate>
      {saved && !restated && (
        <p className="saved">
          <span>
            Your assumptions, saved <b>{savedOn}</b>
            {/* Only when the lookup brought figures: a failed one leaves nothing for them to sit over. */}
            {baseFacts && ", over today's figures"}
          </span>
          {/* Offered only when there are defaults to restate to: a lookup that failed seeds none. */}
          {seeded.length > 0 && (
            <button type="button" className="link" onClick={restate}>
              Restate to defaults
            </button>
          )}
        </p>
      )}
      {notice && <div className="statement-note">{notice}</div>}

      <section aria-labelledby="facts">
        <div className="caption">
          <span id="facts">Base facts</span>
          <span className="units">USD millions, except per share</span>
        </div>
        <table className="statement-table" aria-labelledby="facts">
          <thead>
            <tr>
              <th scope="col">Figure</th>
              <th scope="col" className="src-col">
                Source
              </th>
              <th scope="col">Today</th>
            </tr>
          </thead>
          <tbody>
            {FACT_ROWS.map(({ field, guide, label, name, aria, source, wide }) => (
              <tr key={field}>
                <th scope="row" className="label">
                  <GuideHelp id={guide} name={name}>{label}</GuideHelp> <small className="src">{source}</small>
                </th>
                <td className="src-col note">{source}</td>
                <td className="num">
                  <input
                    className={`fig${wide ? " wide" : ""}${form.facts[field] !== baseline.facts[field] ? " edited" : ""}`}
                    value={form.facts[field]}
                    onChange={(e) => editFact(field, e.target.value)}
                    inputMode="decimal"
                    placeholder={BLANK}
                    autoComplete="off"
                    aria-label={aria}
                  />
                </td>
              </tr>
            ))}
            {/* Printed, not typed: no formula takes it. It is there to set the future net margin against. */}
            <tr>
              <th scope="row" className="label">
                <GuideHelp id="net-margin">Net margin</GuideHelp> <small className="src">Net income ÷ revenue</small>
              </th>
              <td className="src-col note">Net income ÷ revenue</td>
              <td className="num">
                {currentMargin ? (
                  <>
                    {currentMargin} <span className="unit">%</span>
                  </>
                ) : (
                  BLANK
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section aria-labelledby="assumptions">
        <div className="caption">
          <span id="assumptions">Assumptions</span>
          <span className="units">Your guesses; the first draft comes from filed history</span>
        </div>
        <AiAsk
          ticker={company.ticker}
          lookup={lookup}
          suggestion={suggestion}
          onSuggest={() => void suggestion.start(form)}
          onAcceptAll={() => acceptScenarios(SCENARIO_NAMES)}
          changesForm={answered !== null && proposalChangesForm(answered, form)}
        />
        <table className="statement-table" aria-labelledby="assumptions">
          <thead>
            <tr>
              <th scope="col">Input</th>
              {SCENARIO_NAMES.map((name) => (
                <th key={name} scope="col">
                  {SCENARIO_TITLE[name]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ASSUMPTION_ROWS.map(({ field, guide, label, small, aria }) => {
              const open = answered?.taken.open;
              const opened = answered && isGuess(field) ? openIn(answered, field) : null;
              return (
                <Fragment key={field}>
                  <tr>
                    <th scope="row" className="label">
                      <GuideHelp id={guide}>{label}</GuideHelp> <small>{small}</small>
                    </th>
                    {SCENARIO_NAMES.map((name) => {
                      const mark = answered && markFor(answered, name, field, form.scenarios[name]);
                      const id = `${markId}-${name}-${field}`;
                      return (
                        <td key={name} className="num">
                          <input
                            className={`fig${form.scenarios[name][field] !== baseline.scenarios[name][field] ? " edited" : ""}`}
                            value={form.scenarios[name][field]}
                            onChange={(e) => editScenario(name, field, e.target.value)}
                            inputMode="decimal"
                            placeholder={BLANK}
                            autoComplete="off"
                            aria-label={`${SCENARIO_TITLE[name]} ${aria}`}
                            aria-describedby={mark ? id : undefined}
                          />
                          {field === "exitMultiple" && (
                            <span className="basis" role="radiogroup" aria-label={`${SCENARIO_TITLE[name]} exit multiple basis`}>
                              {KINDS.map(({ kind, label: kindLabel }) => (
                                <label key={kind}>
                                  <input
                                    type="radio"
                                    name={`basis-${name}`}
                                    checked={form.scenarios[name].kind === kind}
                                    onChange={() => editScenario(name, "kind", kind)}
                                    aria-label={`${SCENARIO_TITLE[name]} exit multiple on ${kindLabel}`}
                                  />
                                  <span>{kindLabel}</span>
                                </label>
                              ))}
                            </span>
                          )}
                          {mark &&
                            (mark.figure ? (
                              <button
                                id={id}
                                type="button"
                                className={`ai-mark${mark.quiet ? " quiet" : ""}${open === mark.figure ? " open" : ""}`}
                                aria-expanded={open === mark.figure}
                                aria-controls={open === mark.figure ? `${markId}-rationale` : undefined}
                                onClick={() => suggestion.toggle(mark.figure!)}
                              >
                                <span aria-hidden="true">{mark.text}</span>
                                {mark.notUsed && (
                                  <span aria-hidden="true" className="ai-mark-note">
                                    not used
                                  </span>
                                )}
                                <span className="sr-only">{mark.spoken}</span>
                              </button>
                            ) : (
                              <span id={id} className={`ai-mark${mark.quiet ? " quiet" : ""}`}>
                                <span aria-hidden="true">{mark.text}</span>
                                <span className="sr-only">{mark.spoken}</span>
                              </span>
                            ))}
                        </td>
                      );
                    })}
                  </tr>
                  {opened && (
                    <RationaleRow
                      id={`${markId}-rationale`}
                      name={`${SCENARIO_TITLE[opened.name]} ${label.toLowerCase()}`}
                      figure={opened.figure}
                      yours={form.scenarios[opened.name][field]}
                      notUsed={field === "futureNetMargin" && form.scenarios[opened.name].kind === "ps"}
                      columns={SCENARIO_NAMES.length + 1}
                      onClose={() => {
                        suggestion.toggle(opened.key);
                        // Back to the mark that opened it, as a disclosure returns focus.
                        document.getElementById(`${markId}-${opened.name}-${field}`)?.focus();
                      }}
                    />
                  )}
                </Fragment>
              );
            })}
            {answered && (
              <tr className="ai-accept-row">
                <th scope="row" className="label">
                  AI Suggestion <small>take a column</small>
                </th>
                {SCENARIO_NAMES.map((name) => {
                  const offer = offerFor(answered, name, form.scenarios[name]);
                  return (
                    <td key={name} className="num">
                      {/* A button whatever it says: one pressed keeps the focus as it turns to "Accepted". */}
                      <button
                        type="button"
                        className="link"
                        aria-label={takes(offer) ? `${OFFER_TEXT[offer]} the AI's ${SCENARIO_TITLE[name]}` : `${SCENARIO_TITLE[name]}: ${OFFER_TEXT[offer]}`}
                        aria-disabled={!takes(offer)}
                        onClick={takes(offer) ? () => acceptScenarios([name]) : undefined}
                      >
                        {OFFER_TEXT[offer]}
                      </button>
                    </td>
                  );
                })}
              </tr>
            )}
            <OutputRows columns={{ bear: shown("bear"), base: shown("base"), bull: shown("bull") }} tinted={tinted} withGuideHelp />
          </tbody>
        </table>
        <Disclaimer as="footnote" />
      </section>

      {problems.length > 0 && (
        <ul role="alert" className="statement-note mt-6">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}

      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>
          {exists ? "Update projection" : "Save projection"}
        </button>
        {deletable && (
          <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => setConfirmingDelete(true)}>
            Delete projection
          </button>
        )}
        {serverOutputs ? (
          <span role="status" className="note">
            The outputs above are the server's own calculation.
          </span>
        ) : (
          <span className="note">Saves your assumptions only; the filed figures are fetched fresh each time.</span>
        )}
      </div>

      {confirming && (
        <ConfirmReplaceDialog
          ticker={company.ticker}
          savedOn={savedOn}
          busy={busy}
          onKeep={() => setConfirming(false)}
          onReplace={confirmReplace}
        />
      )}
      {confirmingDelete && deletable && (
        <ConfirmDeleteDialog
          projection={toSummary(deletable)}
          onKeep={() => setConfirmingDelete(false)}
          onDeleted={() => navigate(PROJECTIONS_PATH)}
        />
      )}
    </form>
  );
}
