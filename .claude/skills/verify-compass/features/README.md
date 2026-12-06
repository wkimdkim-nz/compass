# Compass verification map

This directory is the maintained source for verifying the user-facing behaviour of Compass. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- `verify` below is `.claude/skills/verify-compass/verify`, run from the repository root.
- `verify up` has ended with `healthy`, or `verify doctor` does now.
- The database starts empty. There is no seed data and no account.
- Every feature except the guide and signed-out landing page needs the run's test account. Register it once per run with the `Register` steps in [account.md](./account.md).
- The API runs on the stub Fundamentals source and Quote source. The tickers they answer are listed in `SKILL.md` under "What the stubs answer".
- Never drive an instance that `verify doctor` does not report as this checkout's own.

## Driving conventions

- Treat every command as literal. Keep quoted names and flags unchanged.
- Targets are ARIA roles with exact accessible names, or exact label text. Take them from `verify browser snapshot`, never from CSS or position.
- `@email` and `@password` are the test account. Do not invent other accounts unless a step says to.
- The driver follows one browser tab. A link that opens a new tab is checked by its `/url` in the snapshot, then opened with `goto`.
- Success messages are toasts that leave after 5 seconds. Wait for one with `verify browser wait --text` immediately after the action.
- Dates print in the browser's local zone as `6 Dec 2026`. Assert today's date, not a fixed one.
- A step marked `(not yet driven)` was written from the source and has never been run. Expect to correct it, and remove the mark once it has passed.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof is an ARIA snapshot saved with `--path <feature>/<step>.aria.txt` and a screenshot beside it.
- Mutation proof adds the stored rows from `verify db` and a reload that shows the UI agrees.
- `actions.log` in the evidence directory already records every command. Name the feature and sub-feature IDs in your report.
- Report an unreachable path with the command attempted and the unmet precondition.
- Do not report a skipped entry point as verified through a different one.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behaviour. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behaviour.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify` starts with `Preconditions:` and uses labelled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands and observable proof.

## Features

- [Account](./account.md) covers registering, signing in and out, the session cookie and the return to a guarded page.
- [Ticker lookup](./ticker-lookup.md) covers the landing page's ticker box and what the calculator shows for each kind of company.
- [Projection calculator](./projection-calculator.md) covers editing assumptions, live outputs, saving, replacing and restating to defaults.
- [My projections](./my-projections.md) covers the saved list, the landing page's table, opening and deleting.
- [Guide](./guide.md) covers the guide page and the `?` help beside each calculator figure.
