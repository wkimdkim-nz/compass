// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// This file: the canned answer for an invented company. No API call, no model call.

import { parseFigure } from "./figures";
import {
  SCENARIO_NAMES,
  type BaseFactsResponse,
  type Company,
  type ExitMultipleKind,
  type ScenarioName,
  type SeededScenario,
} from "./projectionApi";
import type { ProjectionForm, ScenarioForm } from "./projectionForm";

export type GuessField = "growthRate" | "futureNetMargin" | "exitMultiple" | "dilutionRate";

export const GUESSES: { field: GuessField; label: string; short: string; unit: string }[] = [
  { field: "growthRate", label: "Revenue growth", short: "Growth", unit: "%" },
  { field: "futureNetMargin", label: "Future net margin", short: "Net margin", unit: "%" },
  { field: "exitMultiple", label: "Exit multiple", short: "Exit multiple", unit: "" },
  { field: "dilutionRate", label: "Share dilution", short: "Dilution", unit: "%" },
];

export const KIND_LABEL: Record<ExitMultipleKind, string> = { pe: "P/E", ps: "P/S" };

// ---- The stub Company the /prototype/ai-suggestion route renders the real form over ----

export const STUB_COMPANY: Company = { ticker: "HLVD", companyName: "Halvard Systems", cik: 1999999 };

export const STUB_BASE_FACTS: BaseFactsResponse = {
  currentPrice: 84.2,
  ttmRevenue: 6_480_000_000,
  dilutedShares: 412_000_000,
  currentNetMargin: 0.142,
  figuresTo: "2026-09-30",
};

/** Bear lacks an exit multiple and there is no Bull, so a Review meets a blank and an addition. */
export const STUB_SCENARIOS: SeededScenario[] = [
  { name: "bear", growthRate: 0.04, futureNetMargin: 0.11, exitMultiple: { kind: "pe", value: null }, dilutionRate: 0.01, horizon: 5 },
  { name: "base", growthRate: 0.09, futureNetMargin: 0.142, exitMultiple: { kind: "pe", value: 30 }, dilutionRate: 0.005, horizon: 5 },
];

// ---- The canned answer ----

export type Source = { label: string; url: string };

const SEC_8K: Source = {
  label: "Halvard Systems 8-K, Q3 2026 earnings release · sec.gov",
  url: "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000041/hlvd-ex991.htm",
};
const SEC_10K: Source = {
  label: "Halvard Systems 10-K, fiscal 2025 · sec.gov",
  url: "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000007/hlvd-10k.htm",
};
const REUTERS: Source = {
  label: "Halvard wins automotive sensor contract · Reuters",
  url: "https://www.reuters.com/technology/halvard-wins-automotive-sensor-contract-2026-10-14/",
};
const CNBC: Source = {
  label: "What investors are paying for industrial tech · CNBC",
  url: "https://www.cnbc.com/2026/11/02/what-investors-are-paying-for-industrial-tech.html",
};
const FOOL: Source = {
  label: "Halvard Systems Q3 2026 earnings call transcript · The Motley Fool",
  url: "https://www.fool.com/earnings/call-transcripts/2026/10/29/halvard-systems-hlvd-q3-2026-earnings-call-transcript/",
};

type Canned = {
  /** As the form's field would hold it. */
  value: string;
  kind?: ExitMultipleKind;
  rationale: string;
  sources: Source[];
  /** How far the user's figure may sit from this one and still be called reasonable by a Review. */
  tolerance: number;
};

const CANNED: Record<ScenarioName, Record<GuessField, Canned>> = {
  bear: {
    growthRate: {
      value: "3",
      tolerance: 1,
      rationale:
        "Filed revenue grew between 7% and 11% a year over the last five years. This case assumes the industrial sensor orders that management described as uneven on the Q3 call stall, leaving growth at less than half the slowest filed year.",
      sources: [FOOL, SEC_10K],
    },
    futureNetMargin: {
      value: "11.5",
      tolerance: 1,
      rationale:
        "Net margin was 14.2% over the last twelve months and 12.1% at its five-year low. This assumes price pressure takes it a little below that low, but nowhere near a loss.",
      sources: [SEC_10K],
    },
    exitMultiple: {
      value: "2.8",
      kind: "ps",
      tolerance: 0.5,
      rationale:
        "The shares trade at about 5.3 times revenue today. With growth near 3% and a thinner margin, earnings would be small and uneven, so this case values the company on revenue, at roughly half today's multiple.",
      sources: [CNBC],
    },
    dilutionRate: {
      value: "1.2",
      tolerance: 0.3,
      rationale:
        "The share count rose about 0.6% a year in the filings, after buybacks. The latest release said buybacks would pause if cash flow weakened, so this case lets stock pay dilute holders at twice the filed pace.",
      sources: [SEC_8K],
    },
  },
  base: {
    growthRate: {
      value: "9",
      tolerance: 1,
      rationale:
        "In the Q3 release management guided to revenue growth of 8% to 10% next year, in line with the 9% average of the last five filed years. This case assumes that pace holds for the whole Horizon.",
      sources: [SEC_8K, FOOL],
    },
    futureNetMargin: {
      value: "16",
      tolerance: 1,
      rationale:
        "Net margin widened from 12.1% to 14.2% in five years as software subscriptions grew to a fifth of revenue. On the call the finance chief set a mid-teens target; 16% assumes the shift continues at the filed pace.",
      sources: [FOOL, SEC_10K],
    },
    exitMultiple: {
      value: "24",
      kind: "pe",
      tolerance: 2,
      rationale:
        "The shares trade at about 38 times earnings today, which prices in faster growth than 9%. Companies growing near 9% with a 16% margin have more often held multiples in the low to mid twenties, so this case assumes the multiple comes down.",
      sources: [CNBC],
    },
    dilutionRate: {
      value: "0.5",
      tolerance: 0.3,
      rationale:
        "Close to the 0.6% a year in the filings. The buyback authorisation renewed in the latest release offsets most of the stock paid to staff.",
      sources: [SEC_8K],
    },
  },
  bull: {
    growthRate: {
      value: "15",
      tolerance: 1.5,
      rationale:
        "Above any filed year; the best was 11%. It assumes the automotive contract announced in October ramps on schedule, which Reuters reported could add about a tenth to revenue by 2028.",
      sources: [REUTERS, SEC_8K],
    },
    futureNetMargin: {
      value: "19",
      tolerance: 1.5,
      rationale:
        "About five points above today's 14.2%. It assumes subscriptions reach a third of revenue; the segment note in the 10-K shows them carrying roughly twice the margin of hardware.",
      sources: [SEC_10K],
    },
    exitMultiple: {
      value: "32",
      kind: "pe",
      tolerance: 3,
      rationale:
        "Growth of 15% with a 19% margin is the kind of record that holds a higher multiple than the Base case. It is still set below today's 38, because a multiple that high rarely lasts five years.",
      sources: [CNBC],
    },
    dilutionRate: {
      value: "0.8",
      tolerance: 0.3,
      rationale:
        "No source was found for this figure. It rests on the model's general knowledge that fast-growing companies of this size tend to pay more of their wages in shares, and that knowledge may be out of date.",
      sources: [],
    },
  },
};

// ---- The proposal a finished request carries ----

export type RequestKind = "suggestion" | "review";
export const KIND_TITLE: Record<RequestKind, string> = { suggestion: "Suggestion", review: "Review" };

/**
 * `proposed` is a Suggestion's figure (it never saw the user's). The other three are a Review's:
 * the user's figure is reasonable, it is not, or there was none.
 */
export type Verdict = "proposed" | "agrees" | "disagrees" | "blank";

export type ProposedFigure = {
  verdict: Verdict;
  /** The figure the AI would put. For `agrees` it is the user's own. */
  value: string;
  kind?: ExitMultipleKind;
  rationale: string;
  sources: Source[];
};

export type ScenarioProposal = {
  /** The user had nothing in this Scenario when they asked. */
  addition: boolean;
  figures: Record<GuessField, ProposedFigure>;
};

export type Proposal = { kind: RequestKind; scenarios: Record<ScenarioName, ScenarioProposal> };

const isBlank = (text: string) => text.trim() === "";

/** A figure as a sentence or a cell prints it: "9 %", "24 P/E". Empty when there is none. */
export function printed(field: GuessField, value: string, kind?: ExitMultipleKind): string {
  if (isBlank(value)) return "";
  return field === "exitMultiple" ? `${value.trim()} ${KIND_LABEL[kind ?? "pe"]}` : `${value.trim()} %`;
}

function reviewed(field: GuessField, canned: Canned, mine: ScenarioForm): ProposedFigure {
  const theirs = { value: canned.value, kind: canned.kind, sources: canned.sources };
  const yours = mine[field];
  if (isBlank(yours)) return { ...theirs, verdict: "blank", rationale: `You left this blank. ${canned.rationale}` };

  const said = printed(field, yours, mine.kind);
  const gap = (parseFigure(yours) ?? NaN) - Number(canned.value);
  const sameKind = field !== "exitMultiple" || mine.kind === canned.kind;
  if (sameKind && Math.abs(gap) <= canned.tolerance) {
    return {
      verdict: "agrees",
      value: yours,
      kind: field === "exitMultiple" ? mine.kind : undefined,
      sources: canned.sources,
      rationale: `Your ${said} is reasonable. ${canned.rationale}`,
    };
  }
  const why = !sameKind
    ? `Your ${said} uses a different kind of multiple from the one this case calls for.`
    : `Your ${said} looks ${gap > 0 ? "high" : "low"} against the sources.`;
  return { ...theirs, verdict: "disagrees", rationale: `${why} ${canned.rationale}` };
}

export function buildProposal(kind: RequestKind, form: ProjectionForm): Proposal {
  const scenario = (name: ScenarioName): ScenarioProposal => {
    const mine = form.scenarios[name];
    const figures = Object.fromEntries(
      GUESSES.map(({ field }) => {
        const canned = CANNED[name][field];
        const figure: ProposedFigure =
          kind === "review" ? reviewed(field, canned, mine) : { verdict: "proposed", value: canned.value, kind: canned.kind, rationale: canned.rationale, sources: canned.sources };
        return [field, figure];
      }),
    ) as Record<GuessField, ProposedFigure>;
    return { addition: GUESSES.every(({ field }) => isBlank(mine[field])), figures };
  };
  return { kind, scenarios: { bear: scenario("bear"), base: scenario("base"), bull: scenario("bull") } };
}

/** Whether accepting this figure would change what the form holds now. */
export function changes(field: GuessField, figure: ProposedFigure, mine: ScenarioForm): boolean {
  if (figure.verdict === "agrees") return false;
  return mine[field].trim() !== figure.value || (field === "exitMultiple" && mine.kind !== figure.kind);
}

/**
 * The form's Scenarios with the named ones accepted. The Horizon is never proposed (ADR 0012), so
 * an added Scenario borrows the Horizon of one the user already has.
 */
export function withAccepted(proposal: Proposal, names: ScenarioName[], form: ProjectionForm): Partial<Record<ScenarioName, ScenarioForm>> {
  const borrowed = SCENARIO_NAMES.map((name) => form.scenarios[name].horizon).find((horizon) => !isBlank(horizon)) ?? "5";
  return Object.fromEntries(
    names.map((name) => {
      const next = { ...form.scenarios[name] };
      for (const { field } of GUESSES) {
        const figure = proposal.scenarios[name].figures[field];
        if (figure.verdict === "agrees") continue;
        next[field] = figure.value;
        if (field === "exitMultiple" && figure.kind) next.kind = figure.kind;
      }
      if (isBlank(next.horizon)) next.horizon = borrowed;
      return [name, next];
    }),
  );
}

// ---- The prose that streams ----

const SUGGESTION_PROSE = `Halvard Systems has grown revenue between 7% and 11% a year in its filings, and its net margin has widened from 12.1% to 14.2%. I read the Q3 2026 earnings release, the call transcript and two recent press reports.

The three cases differ mainly on two questions: whether the automotive contract ramps, and whether subscriptions keep lifting the margin. Base follows management's own guidance. Bear assumes sensor orders stall. Bull assumes the contract lands on schedule.

In every case the exit multiple sits below today's 38 times earnings, because the current price already assumes faster growth than the filings show. One figure, the Bull share dilution, rests on general knowledge only; I found no source for it.`;

export function proseFor(proposal: Proposal): string {
  if (proposal.kind === "suggestion") return SUGGESTION_PROSE;

  const verdicts = SCENARIO_NAMES.flatMap((name) => GUESSES.map(({ field }) => proposal.scenarios[name].figures[field].verdict));
  const count = (verdict: Verdict) => verdicts.filter((v) => v === verdict).length;
  const figures = (n: number) => `${n} figure${n === 1 ? "" : "s"}`;
  const additions = SCENARIO_NAMES.filter((name) => proposal.scenarios[name].addition);

  return `I compared the assumptions you entered with the filings, the Q3 2026 earnings release and the call transcript.

Of the ${figures(count("agrees") + count("disagrees"))} you entered, I find ${count("agrees")} reasonable and would change ${count("disagrees")}. Where I disagree it is mostly about the exit multiple: today's 38 times earnings prices in faster growth than the filings show, and I would not carry it forward unchanged.

You left ${figures(count("blank"))} blank, and I have proposed one for each.${
    additions.length > 0 ? ` That includes a whole ${additions.map((name) => name[0].toUpperCase() + name.slice(1)).join(" and ")} case, which you can add to make a range.` : ""
  } One figure, the Bull share dilution, rests on general knowledge only; I found no source for it.`;
}
