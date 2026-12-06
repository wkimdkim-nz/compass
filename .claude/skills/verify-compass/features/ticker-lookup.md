# Ticker lookup

A user types a ticker on the landing page and gets that company's calculator, pre-filled from its filings where Compass can read them and explained in plain words where it cannot.

## Sub-features

- `lookup-box` takes a ticker in any case from the landing page to `/projections/<TICKER>`.
- `lookup-signed-out` carries a signed-out visitor through sign in or registration and on to the calculator.
- `lookup-profitable` pre-fills base facts and all three scenarios.
- `lookup-unprofitable` pre-fills negative margins, printed in parentheses.
- `lookup-short-history` pre-fills base facts and leaves the assumptions blank.
- `lookup-unsupported` explains a company that files no 10-K or 10-Q, and pre-fills nothing.
- `lookup-unknown` explains a ticker with no SEC filings, and pre-fills nothing.

## How to get to it (user POV)

- Type a ticker in the `Ticker` box on the landing page and choose `Project`.
- Open `/projections/<TICKER>` directly.
- Choose `Type a ticker` on an empty `My projections` page, which focuses the box.

## Driving it with verify

Preconditions:

- `verify doctor` reports `healthy`, including "API runs on the market-data stubs".
- The test account exists and is signed in, except for `lookup-signed-out`.

- **Ticker box.** Run `verify browser goto /`, `verify browser fill --role textbox --name Ticker --value aapl` and `verify browser click --role button --name Project`, then `verify browser wait --role button --name "Save projection"`. The address is `/projections/AAPL`, upper-cased.
- **Signed out.** With no account yet, the same `Project` click lands on `/login`. Run `verify browser click --role link --name "Create an account"`, fill `Email` and `Password` with `@email` and `@password`, and `verify browser click --role button --name Register`. `verify browser wait --role button --name "Save projection"` ends at `/projections/AAPL`.
- **Profitable.** On `/projections/AAPL` run `verify browser snapshot --path ticker-lookup/aapl.aria.txt`. The heading is `Stub Profitable Inc. AAPL`, the line under it reads `Figures to 31 Dec 2025 · Fundamentals SEC EDGAR · Quote Finnhub`, `Share price` is `100`, `Revenue, trailing twelve months, millions` is `100,000`, `Shares outstanding, diluted, millions` is `5,000`, `Net margin` is `25 %`, and the `Future share price` row reads `129 155 185`.
- **Unprofitable.** Run `verify browser goto /projections/LCID` and `verify browser wait --role button --name "Save projection"`. The heading is `Stub Unprofitable Inc. LCID`, `Net margin` is `(192.3) %`, and the `Return multiple` row reads `1× 2.3× 4.9×`.
- **Short history.** Run `verify browser goto /projections/MRP` and the same wait. The heading is `Stub Newly Listed Inc. MRP`, `Net margin` is `66.7 %`, every assumption field is empty, and the three output rows read `— — —`.
- **Unsupported.** Run `verify browser goto /projections/TSM` and the same wait. The heading is `TSM`, the line under it reads `No filed figures loaded`, and a note begins `This company is not a US domestic filer`.
- **Unknown.** Run `verify browser goto /projections/ZZZZ` and the same wait. The heading is `ZZZZ` and a note reads `No SEC filings found for ZZZZ.` followed by `Enter the figures yourself; the projection works the same way.`
- **From the empty list** (not yet driven). Run `verify browser goto /projections` and `verify browser click --role link --name "Type a ticker"`. The address is `/#ticker` and the `Ticker` box has focus.
- **Proof.** Save a snapshot and a screenshot per ticker driven, as `ticker-lookup/<ticker>.aria.txt` and `.png`.

## Gotchas

- These figures come from the stub Fundamentals source and Quote source and are fixed. A different figure means the API is not on the stubs or the calculator changed; run `verify doctor` before concluding which.
- A lookup stores nothing. `verify db "select count(*) from projections"` is unchanged by opening a calculator.
- `Save projection` is on the page for every ticker, pre-filled or not, so waiting for it proves the page loaded, not that the lookup found anything. Assert the heading and the note.
- The "share price could not be fetched" and "SEC EDGAR could not be reached" notes cannot be reached on the stubs. They are unverified by this stack.
