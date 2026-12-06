# My projections

A signed-in user sees the projections they have saved, on their own page and in a table on the landing page, opens one to keep working on it, and deletes one for good after a confirmation.

## Sub-features

- `list-empty` shows an empty state with a link to the ticker box.
- `list-rows` lists each saved Projection with its scenarios and saved date.
- `list-landing` shows the newest five in a `Your projections` table on the landing page.
- `list-open` opens a saved projection's calculator.
- `list-delete-keep` leaves the projection alone when the confirmation is declined.
- `list-delete` removes the projection from the list and the database.
- `list-delete-from-calculator` deletes from the calculator page and returns to the list.

## How to get to it (user POV)

- Choose `My projections` in the site navigation while signed in.
- Open `/projections` directly.
- Open `/` while signed in with at least one saved projection, for the `Your projections` table.
- Choose `Delete projection` on a saved projection's calculator.

## Driving it with verify

Preconditions:

- `verify doctor` reports `healthy`.
- The test account is signed in.
- Exactly one projection is saved, for `AAPL`, by the `Save` step in [projection-calculator.md](./projection-calculator.md). For `list-empty`, none is.

- **Empty state.** With nothing saved, run `verify browser click --role link --name "My projections"` and `verify browser wait --role heading --name "My projections"`. The page reads `No saved projections yet.` with a `Type a ticker` link.
- **List.** With `AAPL` saved, run the same two commands, then `verify browser snapshot --path my-projections/list.aria.txt`. A list named `Saved projections` has one item: a link `Stub Profitable Inc. AAPL`, the text `Saved <today> Bear, Base, Bull`, a link `Open AAPL` and a button `Delete AAPL`.
- **Landing table.** Run `verify browser click --role link --name Compass`. A table named `Your projections` has a row with the link `AAPL`, `Stub Profitable Inc.`, `Bear, Base, Bull` and today's date.
- **Open** (not yet driven by this link). Run `verify browser goto /projections`, `verify browser click --role link --name "Open AAPL"` and `verify browser wait --role button --name "Update projection"`. The address is `/projections/AAPL` and the "Your assumptions, saved" line shows.
- **Decline delete.** Run `verify browser goto /projections` and `verify browser click --role button --name "Delete AAPL"`. A dialog named `Delete your projection for AAPL?` says the assumptions `will be gone for good. There is no undo.` Run `verify browser press Escape`. The dialog closes and the item is still listed.
- **Delete.** Run `verify browser click --role button --name "Delete AAPL"`, `verify browser click --in "Delete your projection for AAPL?" --role button --name Delete` and `verify browser wait --text "Deleted your projection for AAPL."`. The page shows the empty state.
- **Stored rows.** Run `verify db "select count(*) from projections"` and `verify db "select count(*) from scenarios"`. Both print `0`.
- **Delete from the calculator** (not yet driven). With `AAPL` saved, on `/projections/AAPL` run `verify browser click --role button --name "Delete projection"` and `verify browser click --in "Delete your projection for AAPL?" --role button --name Delete`. The address becomes `/projections` and the same toast shows.
- **Proof.** Save a snapshot and screenshot before the delete and after it, as `my-projections/before-delete.*` and `my-projections/after-delete.*`, with the two counts.

## Gotchas

- The list's button is `Delete AAPL` and the dialog's is `Delete`. Names match exactly, so the two cannot be confused, but keep the `--in` scope on the confirming click so a failure names the dialog as missing.
- The landing page's table is absent, not empty, when nothing is saved or the visitor is signed out. Its absence is the expected state there.
- The landing table's `All <n> →` link shows only with more than five saved projections. Reaching it needs six saves; it was not driven when this map was seeded.
- The list holds only the signed-in account's projections. Proving that one account cannot see another's needs a second account, which the harness does not generate; that isolation is unverified here.
- Deleting is permanent in this database. Re-save through the calculator to restore the precondition.
