# Projection calculator

On a company's calculator a signed-in user edits Bear, Base and Bull assumptions, sees the outputs recompute as they type, saves the projection, and later replaces it after a confirmation.

## Sub-features

- `calc-live` recomputes the three output rows on every edit.
- `calc-save` stores the assumptions and shows a toast.
- `calc-save-empty` refuses to save with no scenario filled in.
- `calc-reload` shows saved assumptions over fresh figures when the page is opened again.
- `calc-replace-keep` leaves the saved projection alone when the confirmation is declined.
- `calc-replace` overwrites the saved projection when the confirmation is accepted.
- `calc-basis` switches a scenario's exit multiple between P/E and P/S.
- `calc-restate` puts the assumptions back to the filing-seeded defaults.

## How to get to it (user POV)

- Type a ticker on the landing page and choose `Project`.
- Open `/projections/<TICKER>` directly.
- Choose a saved Projection's link on `My projections` or in the landing page's `Your projections` table.

## Driving it with verify

Preconditions:

- `verify doctor` reports `healthy`.
- The test account is signed in.
- No projection is saved for `AAPL`: `verify db "select count(*) from projections where ticker = 'AAPL'"` prints `0`.
- The page is `/projections/AAPL`, reached by the ticker box as in [ticker-lookup.md](./ticker-lookup.md).

- **Before.** Run `verify browser snapshot --path calculator/before.aria.txt`. The `Future share price` row reads `129 155 185` and the buttons are `Save projection` only.
- **Edit.** Run `verify browser fill --label "Base revenue growth, percent per year" --value 10`. `verify browser text --role row --name "Future share price What is Future share price? USD 129 172 185"` succeeds: only the Base column moved, from `155` to `172`.
- **Save.** Run `verify browser click --role button --name "Save projection"` and `verify browser wait --text "Saved your projection for AAPL."`. The buttons become `Update projection` and `Delete projection`, a status reads `The outputs above are the server's own calculation.`, and the line `Your assumptions, saved <today>, over today's figures` appears.
- **Stored rows.** Run `verify db "select s.name, s.horizon, s.growth_rate, s.exit_multiple_kind from projections p join scenarios s on s.projection_id = p.id where p.ticker = 'AAPL' order by s.name"`. Three rows, with `base` at `growth_rate` `0.1`.
- **Reload.** Run `verify browser goto /projections/AAPL` and `verify browser wait --role button --name "Update projection"`. A line reads `Your assumptions, saved <today>, over today's figures` with a `Restate to defaults` button, and `verify browser value --label "Base revenue growth, percent per year"` prints `10`.
- **Decline replace.** Run `verify browser fill --label "Bull horizon, years" --value 10` and `verify browser click --role button --name "Update projection"`. A dialog named `Replace your saved projection for AAPL?` opens. Run `verify browser click --in "Replace your saved projection for AAPL?" --role button --name "Keep saved"`. The dialog closes and `verify db "select name, horizon from scenarios order by name"` still shows `bull` at `5`.
- **Replace.** Run `verify browser click --role button --name "Update projection"`, `verify browser click --in "Replace your saved projection for AAPL?" --role button --name Replace` and `verify browser wait --text "Updated your projection for AAPL."`. The same query shows `bull` at `10`.
- **Empty save.** Run `verify browser goto /projections/ZZZZ`, `verify browser wait --role button --name "Save projection"` and `verify browser click --role button --name "Save projection"`. `verify browser text --role alert` prints `Fill in at least one scenario before saving.` and no row is added.
- **Basis** (not yet driven). On `/projections/AAPL` run `verify browser check --role radio --name "Base exit multiple on P/S"`. The Base outputs change, and after a save `exit_multiple_kind` for `base` is `ps`.
- **Restate** (not yet driven). On a reloaded saved projection run `verify browser click --role button --name "Restate to defaults"`. The assumption fields return to the lookup's values (`Base revenue growth` to `7.7`) and the "Your assumptions, saved" line goes.
- **Proof.** Run `verify browser snapshot --path calculator/after.aria.txt` and `verify browser screenshot --path calculator/after.png` after the save and again after the replace, and keep the `verify db` output beside them.

## Gotchas

- The toast leaves after 5 seconds. Run the `wait --text` immediately after the click, and take the proof from the button change and the rows, not from the toast.
- The output row's accessible name contains all three figures, so asserting it by name asserts the whole row. A timeout there means a figure differs; snapshot to see which.
- `fill` replaces the field's text. Percentages are typed as the page shows them (`10`), and stored as fractions (`0.1`). Buybacks are typed and shown in parentheses, `(1.3)`, and stored negative.
- A toast or a changed button alone is insufficient proof of a save. Read the rows and reload.
- Only assumptions are stored. Base facts edited on the page are not in the database and return to the looked-up figures on reload.
- The journey leaves a saved `AAPL` projection. Delete it through the UI as in [my-projections.md](./my-projections.md) before re-running from the preconditions, or `down` and `up`.
