# Roadmap — Compass

Ordered build plan. The guiding principle (grilling round 4): **prove the seams end-to-end before
adding features.** Four technologies are stacked here (React, .NET, Postgres/AWS, market data) — the risk is
building each in isolation and discovering the joints (auth, same-site delivery, deploy) break late. Auth is
.NET-native (ASP.NET Core Identity, ADR 0007); Supabase has been dropped.

## Phase 0 — Walking skeleton (de-risk the seams)

The thinnest possible slice that touches every layer. **No calculator, no market data.**

- [x] React app: register + log in against ASP.NET Core Identity; receive an `HttpOnly` session
      cookie (ADR 0007). No client-side token store. **No email path at all** — no `IEmailSender` is
      registered; confirmation not required (ADR 0007, amended).
- [x] Frontend calls one authenticated endpoint on the .NET API; the browser attaches the cookie
      automatically.
- [x] `.NET`: Identity cookie auth resolves the caller; `GET /api/auth/me` returns the caller's user
      id. There is no authenticated `/ping` — `/api/auth/me` is the session check the `HttpOnly`
      cookie makes necessary (ADR 0007).
- [x] One authenticated write + read of a single row in the app Postgres, `user_id` FK'd to
      `AspNetUsers` (ADR 0008), in the *same* database as Identity's tables.
- [x] Deploy on AWS (`ap-southeast-2`): React → S3 + CloudFront; .NET → **Amazon ECS on Fargate**
      behind an internet-facing ALB (ADR 0009 — App Runner was reversed); DB → RDS Postgres, kept
      **private**. **Register a custom domain (Route 53); CloudFront serves the SPA at root and
      path-routes `/api/*` to the ALB so the cookie is same-site** (ADR 0007) — an `api.` subdomain
      would be cross-*origin* and is ruled out, see ADR 0009. Provisioned by **Terraform** as an
      **ephemeral environment** (`terraform destroy` between sessions is the cost lever); migrations
      run as a one-off ECS task in the deploy pipeline. RDS owns the master password in **Secrets
      Manager**; TLS via ACM — **two certs**, `us-east-1` for CloudFront and `ap-southeast-2` for
      the ALB.

**Done when:** a logged-in user, in the deployed app, round-trips data through .NET to RDS. Every
joint (cookie auth, same-site cookie delivery — Vite proxy in dev, CloudFront path-routing in prod,
TLS, deploy, secrets) is proven.

> ✅ **Met on 2026-09-08** ([#46](https://github.com/wkimdkim-nz/compass/issues/46)). A human ran
> the manual pass — register, log in, write a row, read it back, log out — in a real browser at
> <https://financial-compass.dev> and reported it working. It ran against an **app stack applied
> from empty** that same day, because the failure this box exists to catch (the migration task
> losing its race with the service, which presents as broken *login* rather than as a missing
> table) only exists against a fresh database, so a green run against a stack that had been up for
> hours would have proved less. `scripts/smoke-deployed.sh` passed all nine assertions against that
> same stack first.
>
> **Phase 0 is therefore complete, and the app stack it was proven on no longer exists** — it was
> destroyed the same day, which is the cost lever and not a regression. What persists is the
> foundation stack and the SPA it serves; see
> [A work session, start to finish](../infra/README.md#a-work-session-start-to-finish) to stand the
> rest back up.

## Phase 1 — The calculator (first real feature)

Decisions from the grilling of 2026-09-17: market data is **SEC EDGAR + Finnhub, US domestic
filers only** (ADR 0010, superseding 0005); one projection per user per ticker, in-memory
cache, diluted weighted-average shares, exact seeding rules (ADR 0004, amended). The earlier draft
tickets #54–#63 are closed; spec issue #65 replaces them and carries this order, broken into
build tickets #66–#77 (sub-issues of #65 with native blocked-by edges).

Ordered. Each item is one build ticket; **the design task blocks the token set, the UI and the
deploy, so the tokens are built from the chosen look.**

1. [x] **Test CI.** GitHub Actions runs `dotnet test` and Vitest on every PR. No AWS, no
       secrets. Deploy CI via OIDC is a Later item.
2. [x] **Shared projection vectors.** `spec/projection-vectors.json`: hand-computed cases from the
       glossary formula, P/E and P/S paths, edge cases (0% growth, buybacks, 1-year horizon, zero
       margin on P/S), tolerance in the header. The glossary points at it.
3. [x] **Two calculators.** Pure functions, double on both sides: .NET (authoritative on save)
       and TypeScript (live preview), each passing every vector. Invalid inputs rejected
       explicitly, never NaN.
4. [x] **Tailwind + design tokens.** Tailwind via the Vite plugin, our own token set (spacing,
       colour, numeric type), light and dark, built from the design's token values. Groundwork
       only; no page changes. **Blocked by 5.**
5. [x] **Design.** Decide the look of the landing page and the calculator page before any UI is
       built: mobile-first, phone / tablet / desktop; the calculator is a **table** (rows =
       inputs, columns = Bear / Base / Bull, base facts above, outputs as the last rows, **X** as
       the headline with CAGR and future price beneath, the disclaimer under the output row); the
       landing page is a ticker box and one line on what Compass does. Candidates are generated
       with agent skills the user adds for the purpose. **Blocks 4, 10 and 11.**
6. [x] **Configuration.** Finnhub key: `compass/finnhub-api-key` in the **foundation** stack,
       value set by hand, injected by name in the app-stack task definition; locally
       `dotnet user-secrets`. EDGAR User-Agent contact: an environment variable everywhere. With
       either absent the matching stub is registered **in Development only** (which the tests boot
       as); elsewhere
       startup fails naming the missing setting. Record the config key names.
7. [x] **EDGAR normalisation.** Ticker → CIK via the SEC ticker file; `companyfacts` →
       TTM revenue (ordered tag list per period, Q4 = FY − 9M), TTM net income, current margin,
       diluted weighted-average shares, up to five years of annual history, figures-to date. 422 reasons
       for filers it cannot normalise. Unit-tested on recorded `companyfacts` fixtures. The
       largest single item.
8. [x] **Ticker lookup.** `GET /api/tickers/{symbol}` behind two ports (fundamentals, quote) and
       one lookup service; Finnhub adapter; stubs; in-memory cache (quote 15 min, fundamentals
       and ticker map 24 h); 404 / 422 / 503 / partial-200 exactly as ADR 0010 states; seeded
       Bear/Base/Bull per ADR 0004's amended rules, returned with the lookup.
9. [x] **Projection persistence.** `projections` (unique on user + ticker; CIK, company name) →
       `scenarios` (≤3); no base facts stored. `POST` creates (409 if exists), `PUT /{ticker}`
       replaces (404 if none), both recompute in .NET and return outputs; `GET /{ticker}`
       returns saved assumptions plus live base facts, or empty base facts and the lookup's
       reason whenever the lookup cannot seed (unknown ticker, unsupported filer, provider
       down); this route's own 404 means only "no saved projection". Owner-only.
       **Retire `Note`** end to end in this ticket, smoke assertions rewritten here.
10. [x] **Landing + calculator UI.** `/` landing with the ticker box; `/projections/{ticker}` the
        calculator: pre-fill from the lookup, saved assumptions loaded over fresh facts when a
        projection exists (visibly marked, reset-to-defaults action), live X/CAGR on every
        keystroke, Save for new / Update with a confirmation modal for existing, figures-to
        date beside the base facts, percents (to one decimal, ADR 0011) and millions in the UI
        (decimals and raw values on the wire), P/E vs P/S per scenario, the disclaimer beside the
        output and in the footer (ADR 0006), 404 / 422 / 503 messages that leave the form usable.
11. [x] **Deploy + smoke.** Foundation secret applied, task definition injects it, EDGAR contact
        env var set; `scripts/smoke-deployed.sh` gains lookup → save → load against the **real**
        providers on AAPL; full work session (push, apply, migrate, smoke, browser pass, destroy).
12. [x] **Close out.** Roadmap ticked, glossary and ADRs reconciled with what was built, the
        spec issue closed with pointers to the PRs.

**Done on 2026-09-21.** The bar was: a logged-in user, in the deployed app, types a US ticker,
gets a pre-filled Bear/Base/Bull form, edits it, sees X and CAGR update live, saves, reloads and
sees the same assumptions with fresh base facts — disclaimer beside the output and in the footer —
and the smoke script proves lookup → save → load against the real providers.

> ✅ **Met on 2026-09-21** ([#76](https://github.com/wkimdkim-nz/compass/issues/76)).
> `scripts/smoke-deployed.sh` passed all eleven assertions against an app stack running image `21e84e9` on the real providers: AAPL looked up from SEC EDGAR and Finnhub
> (assertion 9), saved with a 201 (7), and loaded back as the saved assumptions over a live price,
> a 404 to a second user (10). A human then ran the browser pass at phone and desktop widths:
> pre-fill, live X and CAGR, save, reload, *Update* through the confirmation, both disclaimers.
> One deviation from the plan: only the lookup can tell a stub from a real provider, so it alone
> was seen failing locally first; save and load never reach a provider. The app stack was
> destroyed the same day, as after Phase 0; the Finnhub secret lives in the foundation stack and
> survived. The record was reconciled with the code in #77, and spec issue
> [#65](https://github.com/wkimdkim-nz/compass/issues/65) lists the pull request for each ticket.

## Phase 2 — Make it usable for beginners

Decisions from the grilling of 2026-11-22: spec issue #98, broken into build tickets #99–#108
(sub-issues of #98).

- [x] Education / help page: each input, what it means, where to find it. Built as the public
      **Guide** at `/guide`, with a "?" popover beside every calculator label that reads from the
      same content module (`web/src/features/guide/guideEntries.ts`), and one shared Apple example
      behind both the guide's worked example and the landing specimen.
- [x] Projection list; edit; delete. Built as `GET /api/projections` and
      `DELETE /api/projections/{ticker}` (ADR 0004, amended), the **My projections** page at
      `/projections`, the five newest on the landing page, and delete from the list or the
      calculator behind a confirmation. Editing is opening a Projection in the calculator, as in
      Phase 1. Save, Update and Delete each confirm with a toast.

> ✅ **Met on 2026-12-04** ([#106](https://github.com/wkimdkim-nz/compass/issues/106)).
> `scripts/smoke-deployed.sh` passed all fifteen assertions against an app stack running image
> `ef8ef66` on the real providers. The four new ones prove the list and the delete: the saved AAPL
> listed to its owner and not to a second user (assertion 11), `DELETE` a 404 to the second user
> and a 204 to the owner (12), the owner's list empty afterwards (13), and
> `GET /api/projections/AAPL` a 404 (14). A human then ran the browser pass at phone and desktop
> widths: the guide and its anchors, the popovers and their new-tab links, the landing list, My
> projections, deleting from both places with each toast, and the Save and Update toasts.
> Everything worked. One caveat: assertions 11 and 13 were tightened after that run, from an empty
> list by length to an exact `[]`, and the tighter form has not been run against a deployed stack.
> The pass found two things about the toast, that it did not stand out and that
> it overlapped the footer; both were fixed the same day in
> [#120](https://github.com/wkimdkim-nz/compass/issues/120), after the deployed session. The app
> stack was destroyed the same day. The record was reconciled with the code in #107, and spec
> issue [#98](https://github.com/wkimdkim-nz/compass/issues/98) lists the pull request for each
> ticket.

## Phase 3 — AI Suggestion and Review

Decisions from the grillings of 2026-12-04 and 2026-12-05 and two throwaway prototypes: ADR 0012
(amending ADR 0006) and spec issue #124, broken into build tickets #127–#134 (sub-issues of #124).
An AI model (Claude Opus 5.5, called from the API, never the browser) proposes the four guesses
for Bear, Base and Bull, each with a **Rationale**, its **Basis** and its sources, only when the
user asks, only for a Company the Ticker lookup resolved, and never the Horizon or the Base Facts.
Nothing changes until the user accepts, and nothing of it is saved. 10 requests per user per UTC
day; a US$20 monthly spend limit on the key, set in the Anthropic console.

- [x] **Availability** (#127). The Suggest and Review buttons, the count left today, and each
      reason they are switched off, with no call to the model.
- [x] **Guide and product docs** (#128). The Guide's Suggest and Review entry, read by the page
      and the "?" beside the buttons; `PRODUCT.md`'s per-input-warnings constraint narrowed to
      unprompted ones.
- [ ] **Suggest tracer bullet** (#129). A streamed Suggestion, written as marks under the user's
      figures, and Accept all.
- [ ] **Full answer check** (#130). Every figure present, in bounds, with a Rationale and one Basis;
      source links on the allow-list; the no-recent-sources notice.
- [ ] **Rationale and per-Scenario Accept** (#131). Each mark opens its Rationale; Accept or Add per
      Scenario.
- [ ] **Waiting and failures** (#132). Named progress steps, the keep-alive inside CloudFront's 30
      seconds, one plain message for every failure.
- [ ] **Review** (#133). Commentary on the user's own Assumption Set.
- [ ] **Claude adapter and deploy** (#134). The adapter, its secret in the foundation stack, and the
      smoke script's availability check.

## Later

- [ ] Compare Bear/Base/Bull (and multiple projections) side by side.
- [ ] Wire real email: **introduce** `IEmailSender` (Phase 0 registers none) with an AWS SES
      implementation, verify the domain (Route 53 DKIM), require confirmed email + enable password
      reset (ADR 0007).
- [ ] Abuse controls on open registration: rate limiting / CAPTCHA (ADR 0007).
- [ ] Swap Identity → AWS Cognito as a deliberate AWS-auth exercise. Note: with cookie sessions +
      the user FK this is a *moderate migration*, not config-only — flip cookie→bearer on both ends,
      add a Cognito migration Lambda, and re-map `user_id` to the Cognito `sub` (ADR 0007/0008).
- [ ] Migrate app DB RDS → Neon when the free tier lapses (ADR 0008).
- [ ] NZX / ASX ticker lookup — no free source found (research notes, 2026-09-13/14); needs a
      research spike and probably a paid provider before it is a ticket.
- [ ] Deploy CI: build and push the image from GitHub Actions via OIDC role assumption.
- [ ] Postgres-backed market-data cache, if the in-memory one ever proves insufficient.
- [ ] Choose a component library, if the Phase 2 pages outgrow Tailwind + tokens.

## Reference — calculator inputs & sources

See [`glossary.md`](glossary.md) for the formula, and its *Input guide* section for where the
input→source guide now lives.
