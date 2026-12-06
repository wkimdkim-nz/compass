---
name: verify-compass
description: Launch a disposable Compass stack (React SPA, .NET API, Postgres) and drive the web UI in a real browser to prove a change works, with evidence. Use when asked to verify, demo, smoke-test or screenshot Compass behaviour end to end (register, sign in, ticker lookup, calculator, save, My projections, guide), or after changing web/ or api/ code that a user would see.
---

# Verify Compass

Compass is a stock-projection calculator. A user touches one surface: the web SPA (`web/`), which
calls the .NET API (`api/`) under `/api`, which stores accounts and projections in Postgres. This
skill starts all three from nothing, drives the SPA in headless Chrome, and keeps the evidence.

Everything goes through one helper, run from the repository root:

```bash
.claude/skills/verify-compass/verify <up|doctor|info|browser ...|db "<sql>"|down>
```

The feature files write it as `verify` for short. Before driving anything, read
[`features/README.md`](features/README.md) and the file for the feature you are proving.

## Launch

```bash
.claude/skills/verify-compass/verify up
```

Needs Docker running, the .NET 10 SDK, Node 26 and Google Chrome (or `CHROME_BIN` set to a
Chromium). It takes about 15 seconds warm and does, in order:

1. Starts a private Postgres 18 container, `compass-verify-pg-<run id>`, with no volume to reuse: the database is always empty.
2. Builds the API and applies the EF migrations to that database.
3. Starts the built API in `Development` with both market-data settings blanked, so the Fundamentals source and the Quote source are both their stubs whatever user-secrets hold.
4. Starts the Vite dev server through `vite.verify.config.ts`, which is `web/vite.config.ts` with the `/api` proxy aimed at this run's API.
5. Starts a headless Chrome for the driver.
6. Runs Doctor, and exits non-zero unless it passes.

Ready is the line `healthy` at the end. All four ports are picked free at launch, so this stack
runs beside a developer's own `5111`/`5173`/`5432` without touching it, and beside another
checkout's verification stack. One checkout holds one instance: `up` refuses while one is
recorded in `.verify/run/`.

`verify info` prints the run id, URLs, ports, evidence directory and the test account's email.

There is no seed data. Every journey starts by registering the run's test account through the
UI (see [`features/account.md`](features/account.md)); its email and a random password are
generated at launch and typed with the placeholders `@email` and `@password`.

## Doctor

```bash
.claude/skills/verify-compass/verify doctor
```

Read-only. Run it first whenever anything looks off. It checks that the Postgres container is
running and migrated, that the recorded API and SPA pids own their ports, that the API reaches
the database (a wrong login answers 401, not 500), that the API is on the stubs, that the SPA
proxies `/api` to this API, that Chrome answers, and that `api/` has not changed since the API
was built. It ends `healthy` (exit 0) or `NOT worth driving` (exit 1).

The SPA hot-reloads edits under `web/`. The API does not: after changing anything under `api/`,
doctor fails its "API binary matches" line, and the fix is `down` then `up`.

## Drive

Each `verify browser` command is one user action against the one page of the run's Chrome. The
page keeps its state between commands. A command waits up to 10 seconds for its target, prints
the outcome and the address the page is at, and exits non-zero on failure.

| Command | What it does |
|---|---|
| `verify browser goto <path>` | Opens a path of the SPA: `/`, `/login`, `/register`, `/guide`, `/projections`, `/projections/<TICKER>` |
| `verify browser click <target>` | Clicks |
| `verify browser fill <target> --value <text>` | Replaces a field's text. `@email` and `@password` type the test account's |
| `verify browser check <target>` | Selects a radio button |
| `verify browser press <key>` | Presses a key, e.g. `Escape` |
| `verify browser wait <target>` | Waits for it to be visible. Also `--text <text>`, `--gone <text>`, `--url <path>` |
| `verify browser text <target>` / `value <target>` | Prints an element's text, or a field's current value. `value` refuses password fields |
| `verify browser snapshot [--path <file>]` | Prints the page's ARIA tree under a `# <address>` line, with password values hidden |
| `verify browser screenshot --path <file.png>` | Full-page PNG. Like `snapshot --path`, it refuses a path that already exists: evidence is never overwritten |
| `verify browser cookies` | Cookie names and attributes, never values |
| `verify browser url` | The current address |

A `<target>` is `--role <role> --name <accessible name>` or `--label <label>`, matched exactly.
Add `--in <name>` to look inside one named dialog, table or list. Take names from
`verify browser snapshot`, which is also the first thing to run when a command fails. Real examples:

```bash
verify browser fill --role textbox --name Ticker --value AAPL
verify browser fill --label "Base revenue growth, percent per year" --value 10
verify browser click --in "Replace your saved projection for AAPL?" --role button --name Replace
verify browser wait --text "Saved your projection for AAPL."
```

To read what a journey stored, one SQL statement. It runs read-only by default, which guards
against an accidental write (refused, exits non-zero, and logged as `FAILED` with the
database's error); it does not stop a statement that turns read-only off:

```bash
.claude/skills/verify-compass/verify db "select ticker, company_name from projections"
```

Tables: `projections`, `scenarios` (snake_case columns) and Identity's `"AspNetUsers"` (quoted,
PascalCase columns such as `"Email"`).

### What the stubs answer

With both sources stubbed the lookup is deterministic and needs no network. Every price is 100.

| Ticker | Company | What the calculator shows |
|---|---|---|
| `AAPL` | Stub Profitable Inc. | All three scenarios pre-filled on P/E; outputs present |
| `LCID` | Stub Unprofitable Inc. | Negative margins in parentheses; outputs present |
| `MRP` | Stub Newly Listed Inc. | Base facts filled, assumptions blank, outputs `—` |
| `TSM` | none | "not a US domestic filer" note; nothing pre-filled |
| any other | none | "No SEC filings found for …"; nothing pre-filled |

## Evidence

Everything lands in `.verify/evidence/<run id>/` (git-ignored; `verify info` prints the path).
Relative `--path` values resolve there. Every `browser` and `db` command is appended to
`actions.log` in that directory with its outcome, so the log is the record of what was done and
what followed. `down` adds the API, SPA and migration logs under `logs/`.

A proof of a feature holds all of these:

- The user path. Reach the feature the way its feature file's "How to get to it" says, by clicks and typing. `goto` is a user typing an address; use it only where the feature file lists the address as an entry point.
- The action and the result. Snapshot or screenshot before the decisive action and after it, not only the final screen.
- The side effect. After anything that saves, replaces or deletes, read the rows with `verify db` and reload the page to show the UI agrees with them.
- Every entry point the feature file lists, or a plain statement of which were not driven.

What this stack does not prove: anything about SEC EDGAR or Finnhub, the real Fundamentals source and
Quote source (both stubbed at the API's own ports), the production cookie (`Secure` is off over plain HTTP), the
container image, and the deployed site (`scripts/smoke-deployed.sh` covers that). Say so rather
than implying them. It has been run on macOS only.

## Cleanup

```bash
.claude/skills/verify-compass/verify down
```

Stops the three processes this run recorded, by pid and start time, and removes this run's
Postgres container with its data, then deletes `.verify/run/`. A recorded pid that now belongs
to another process (after a reboot, say) is left alone. It never kills by name and never touches
the Compose database or dev servers. `.verify/evidence/` is left alone. Run `down` after a failed
`up` as well: it removes whatever the attempt got as far as starting.

## Helpers

| File | Invocation |
|---|---|
| `verify` | The entry point for every command above |
| `browser.mjs` | Only through `verify browser ...`; `verify browser help` prints its usage |
| `vite.verify.config.ts` | Only through `verify up`; verification scaffolding, not app configuration |
| `package.json`, `package-lock.json` | The driver's one dependency, `playwright-core`, installed by `verify up` on first use. It drives the system Chrome and downloads no browser |
