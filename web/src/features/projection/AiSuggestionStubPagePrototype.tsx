// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// /prototype/ai-suggestion: the real calculator form over an invented Company, so the variants can
// be seen with `npm run dev` alone. The real route needs a sign-in and the API.

import { Navigate, useSearchParams } from "react-router";
import { STUB_BASE_FACTS, STUB_COMPANY, STUB_SCENARIOS } from "./aiSuggestionCannedPrototype";
import { CalculatorForm } from "./CalculatorForm";
import { printDate } from "./dates";

export function AiSuggestionStubPagePrototype() {
  const [params] = useSearchParams();
  if (!params.get("variant")) return <Navigate to={{ search: "?variant=A" }} replace />;

  return (
    <main>
      <h1>
        {STUB_COMPANY.companyName} <span className="tag">{STUB_COMPANY.ticker}</span>
      </h1>
      <p className="provenance">
        Figures to <b>{printDate(STUB_BASE_FACTS.figuresTo, "utc")}</b> · Fundamentals <b>SEC EDGAR</b> · Quote <b>Finnhub</b>
      </p>
      <CalculatorForm company={STUB_COMPANY} baseFacts={STUB_BASE_FACTS} seeded={STUB_SCENARIOS} saved={undefined} notice={null} />
    </main>
  );
}
