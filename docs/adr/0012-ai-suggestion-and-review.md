# ADR 0012 — An AI Suggestion and Review, on request, as a proposal with its reasons

**Status:** Accepted (amended 2026-12-12)
**Date:** 2026-12-04

## Context

Compass seeds Bear / Base / Bull from a Company's filed history (ADR 0004) and otherwise leaves the
guessing to the user. A beginner often cannot tell whether a guess is reasonable, or why a
fast-growing company might hold a higher exit multiple than a slow one. An AI model can say so, and
can read recent earnings releases the filed history does not reflect.

That help runs against two things already decided. ADR 0006 says the form does not warn on
individual inputs and that figures are never presented as predictions; the product's second
principle is "a range, never a verdict". A figure proposed by a named AI model is the kind of
authority a beginner over-trusts most.

It also spends money per request on the owner's Claude API key, in an app with open registration
and no rate limiting (ADR 0007).

Decided in the grilling of 2026-12-04.

## Decision

Compass offers a **Suggestion** and a **Review** (glossary), under these rules.

**What it may say**

- Only when the user asks. The form still never comments on an input unprompted.
- It proposes figures only for the guesses: growth rate, future net margin, exit multiple with its
  kind, and dilution rate. Never Base Facts, never the Horizon.
- A Suggestion is always the full Bear / Base / Bull range. A Review comments on what the user
  entered, treats a blank as a figure to suggest, and offers its own figure where it disagrees.
- Every proposed figure carries a **Rationale**: the reasoning, and a link to each source.
- It is a proposal set beside the user's current values. Nothing in the form changes until the user
  accepts it, per Scenario or all at once.
- AI output carries its own disclaimer wording: written by an AI model, can be wrong or out of
  date, not investment advice.
- The user cannot type instructions to the model. The prompts are fixed.

**What it works from**

- Compass's own figures for the Company (Base Facts, the figures-to date, the filed history) and
  the Horizon of each Scenario.
- For a Review only, the user's current assumptions. A Suggestion is not given them, so that it
  does not lean on the guesses it is there to supply.
- The model's general knowledge, flagged as possibly out of date.
- Web search restricted to an allow-list held as configuration: `sec.gov` (which carries the
  earnings releases, as 8-K exhibits), a short list of established financial press, and The Motley
  Fool for earnings-call transcripts where one exists. Transcripts are summarised and linked, not
  reproduced.

  > **Amended 2026-12-05 (answer-quality prototype, #124).** The list is `sec.gov`, `cnbc.com` and
  > `fool.com`. Reuters and AP cannot be on it: both block Anthropic's crawler, and the Claude API
  > refuses a request whose allow-list names either. Transcripts earned their place, cited in
  > every searched run. `fool.com` also carries opinion articles, and some were cited.
  >
  > **Decided 2026-12-05.** `fool.com` is narrowed to its transcript pages
  > (`fool.com/earnings/call-transcripts`), in the search allow-list and in Compass's own check on
  > source links: the domain was added for transcripts, and an opinion article is nearer to advice
  > than anything else on the list. The prototype did not try a path in the allow-list. If the
  > Claude API refuses one, the whole domain stays and the prompt tells the model to cite
  > transcripts only; a link the model relied on is never hidden.
  >
  > **Amended 2026-12-12 (the Claude adapter, #134).** The path stays, on the documentation and
  > not yet on a live request: the search allow-list is `fool.com/earnings/call-transcripts`, and
  > the prompt carries no transcripts-only instruction. The web search tool's documentation admits
  > an entry as a domain with an optional path, matching the pages beneath it. A refused entry
  > would be a 400 at request time, failing every request. The hand check on #134 is the first
  > live request: if it is refused, the fallback above applies and this note is corrected.
- Nothing that identifies the user is sent. The page says the figures go to Anthropic's Claude.

**What it costs and who may use it**

- Signed-in users only, 10 requests per user per day, counted whenever a request reaches the model,
  whether or not it succeeds. The count resets at UTC midnight and the remainder is shown.
- Only for a Company the Ticker lookup resolved. A company typed in by hand has no confirmed
  identity and no filed history to reason from, so the buttons are disabled there with the reason.
  A resolved Company whose quote failed is still eligible.
- A monthly spend limit on the key, set in the Anthropic console (US$20 at the time of writing), is
  the backstop. When it is spent the feature is unavailable to everyone until the next month.

  > **Amended 2026-12-05 (answer-quality prototype, #124).** A request measured US$0.18 to
  > US$0.21, so the backstop is about 100 requests a month: roughly ten days of one user at the
  > full daily limit. Both figures stand as decided, which means the backstop, not the daily
  > limit, is what a handful of active users will meet first.
  >
  > **Decided 2026-12-05.** Both stay: 10 a day and US$20 a month. The budget is a ceiling on what
  > can be lost, not a level of service, and the feature going dark for the rest of a month is
  > accepted. Input tokens, mostly the search results, are about half the cost of a request, so
  > lower effort would save little and is not measured further. A cheaper model is the next lever
  > if the backstop is ever met in practice, after its answers are checked.
- With no key configured the API still starts, in every environment, and the buttons are disabled
  with the reason. This differs on purpose from the Finnhub key (ADR 0010), whose absence fails
  startup outside Development: a lookup is the product, this is an extra, and a canned answer shown
  to a user would mislead.
- Any failure (the model unreachable, the limit spent, a declined request) is one plain message
  that leaves the form usable.

**What is kept**

- Nothing of the Suggestion, Review or Rationale is saved. An accepted figure is an ordinary
  assumption from then on, with no marker. Only a per-user usage count is stored.

The model is Claude Opus 5.5. The answer is streamed, since a searched and reasoned answer takes
longer than CloudFront's 30 seconds to first byte.

> **Amended 2026-12-05 (answer-quality prototype, #124).** Measured: an answer takes 35 to 45
> seconds, its first byte arrives within 5, and nothing readable arrives for the first 16 to 25
> while the model thinks and searches. The longest silence in the model's stream was 18 seconds, so
> Compass's own stream sends a keep-alive and does not rely on the model's pace. The answer is one
> JSON document, the prose a field within it and the figures a flat list: prose followed by a tool
> call lost the prose, and a schema nesting twelve figures was refused as too large. So the schema
> does not guarantee that every figure is present; Compass checks it. Two searches per request, on
> the basic web search tool: on the newer one, which searches through code, a cap of two was spent
> on a repeated first attempt and the answer came back unsourced.

> **Amended 2026-12-05 (decisions after both prototypes, #124).** The prototypes left eight things
> for the owner. The limits and the `fool.com` path are recorded beside the rules they belong to,
> above. The rest:
>
> - **Basis.** Every proposed figure states one **Basis** (glossary): *sourced*, *filed figures*
>   or *general knowledge*. *Filed figures* is new: the figure follows from the Base Facts or the
>   filed history Compass sent, such as a dilution rate that continues the filed share count. It
>   needs no link. A figure has one Basis, the strongest that applies, in that order; its
>   Rationale may still mention the others.
> - **No sourced figure at all.** The answer is shown, with a notice above the proposal that no
>   recent sources were found and it rests on the filed figures and the model's general knowledge,
>   which may be out of date. Refusing it would discard reasoned figures already paid for, and
>   figures from general knowledge were always allowed when flagged. It counts against the daily
>   limit.
> - **Net margin on a price-to-sales Scenario.** Still proposed, and marked on the page as not
>   used while the Scenario is on P/S. A save needs a margin for every Scenario, the figure is
>   what would apply on P/E, and an answer stays a fixed twelve figures.
> - **The Horizon of a Scenario the user does not have,** or whose Horizon is blank: the Base
>   Scenario's Horizon, otherwise that of the first Scenario that has one, otherwise 5 years, as
>   the Ticker lookup seeds. It is settled before the request, told to the model, and written
>   into the column when the Scenario is added, which says where it came from. The AI still never
>   proposes a Horizon.
> - **After Accept.** The proposal is written as a mark under each of the user's figures (the
>   layout prototype's variant A). An accepted figure keeps a mark, changed to a quiet "accepted"
>   tick that still opens the Rationale and its sources, so the rows stay in line and the reasons
>   stay readable. The marks go when the proposal is dismissed, and for one figure when the user
>   edits it. They are page state: nothing is saved, and "no marker" under *What is kept* stands.
>   Accept, for one Scenario or all, takes only the figures still marked: a figure the user typed
>   over after the answer arrived keeps the user's value (owner, 2026-12-11, #131). Add, for a
>   Scenario whose fields are all empty, takes every figure: a cleared field holds nothing to keep.
> - **While it searches.** Nothing readable arrives for 16 to 25 seconds. The page shows named
>   steps where the prose will appear (reading the filed figures, searching for recent earnings,
>   reading what it found), each replacing the last and announced once to a screen reader, with
>   a line that an answer usually takes about 40 seconds. The wording is Compass's own. Search
>   queries, page titles and the model's thinking are not shown: they are text nobody has checked.

## Consequences

- ADR 0006 is amended: "no warnings on individual inputs" now means no *unprompted* ones.
- The Rationale is the teaching content. A figure without one is a defect, not a degraded answer.
- Reasoning is lost on reload. Accepted: it goes stale as quickly as the news it rests on, and
  saving it would put old reasoning beside fresh Base Facts.
- The per-user count is the first rate limit in the API and the first table that is neither
  Identity's nor a Projection's.
- The allow-list is the only control over source quality, and investor-relations sites cannot be on
  it, since each Company has its own domain.
- An answer can be complete, in bounds and wholly unsourced: with no search result to rest on, the
  model says so and answers from general knowledge. Two prototype runs did. Compass shows such an
  answer with a notice above it, and it counts against the daily limit like any other (amended
  2026-12-05, below).
- A second external dependency with its own secret, and the first one the API runs without.
- Alternatives turned down: Review only, with no figures of its own (the user wanted to see how a
  figure was reached); Compass's figures alone with no web search (answers would stop at the
  model's training cutoff); saving the Rationale; a free-text prompt (it would make the key a
  general chatbot for anyone who registers).
