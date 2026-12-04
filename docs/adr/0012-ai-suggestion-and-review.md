# ADR 0012 — An AI Suggestion and Review, on request, as a proposal with its reasons

**Status:** Accepted (amended 2026-12-05)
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
  > every searched run. `fool.com` also carries opinion articles, and some were cited; whether to
  > narrow it to the transcript pages is open.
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
  > limit, is what a handful of active users will meet first. Whether to lower the daily limit is
  > open.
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
  model says so and answers from general knowledge. Two prototype runs did. Whether Compass shows
  such an answer, flags it or refuses it is open (amended 2026-12-05).
- A second external dependency with its own secret, and the first one the API runs without.
- Alternatives turned down: Review only, with no figures of its own (the user wanted to see how a
  figure was reached); Compass's figures alone with no web search (answers would stop at the
  model's training cutoff); saving the Rationale; a free-text prompt (it would make the key a
  general chatbot for anyone who registers).
