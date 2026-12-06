# Guide

The guide explains every figure on the calculator in three tables and a worked example, is open to signed-out visitors, and is reachable from a `?` beside each figure on the calculator.

## Sub-features

- `guide-page` shows the Base facts, Assumptions and Outputs tables and the worked example.
- `guide-public` is readable while signed out.
- `guide-anchor` opens at one figure's row when the address carries its fragment.
- `guide-help-open` discloses a figure's gist from the `?` beside its label on the calculator.
- `guide-help-close` closes that popover on Escape.
- `guide-help-link` links from the popover to the figure's row in the guide, in a new tab.

## How to get to it (user POV)

- Choose `Guide` in the site navigation, signed in or out.
- Choose `what every figure means` on the landing page.
- Open `/guide` or `/guide#<figure>` directly.
- Choose a `?` button on a calculator, then `Where to find it, in the guide ↗`.

## Driving it with verify

Preconditions:

- `verify doctor` reports `healthy`.
- For the `guide-help-*` steps, the test account is signed in.

- **Open the guide.** Run `verify browser goto /`, `verify browser click --role link --name Guide` and `verify browser wait --role heading --name Guide`. The address is `/guide`.
- **Tables.** Run `verify browser snapshot --path guide/page.aria.txt`. It holds tables named `Base facts`, `Assumptions`, `Outputs` and `Worked example`.
- **Public.** Run the two steps above while the navigation shows `Sign in`. The page is the same and the address stays `/guide`, not `/login`.
- **Anchor.** Run `verify browser goto /guide#exit-multiple`. The address keeps the fragment and the `Assumptions` table has a row whose header is `Exit multiple (P/E or P/S)`.
- **Open help.** Run `verify browser goto /projections/AAPL`, `verify browser wait --role button --name "Save projection"` and `verify browser click --role button --name "What is Exit multiple?"`. The snapshot shows that button as `[expanded]`, text beginning `The valuation multiple applied at the end of the horizon`, and a link `Where to find it, in the guide ↗` with `/url: /guide#exit-multiple`.
- **Close help.** Run `verify browser press Escape`. `verify browser wait --gone "Where to find it, in the guide"` succeeds.
- **Follow the link.** The link opens a new tab, which the driver does not follow. Confirm its `/url` in the snapshot, then run `verify browser goto /guide#exit-multiple` and check the row as in the `Anchor` step.
- **Proof.** Run `verify browser screenshot --path guide/page.png` on the guide and `verify browser screenshot --path guide/help-open.png` with the popover open.

## Gotchas

- Do not click `Where to find it, in the guide ↗`. It opens a second tab, and later commands keep acting on the first. That the click opens a new tab is unverified by this harness.
- On a calculator with a saved projection the button to wait for is `Update projection`, not `Save projection`.
- The guide's `Find it` column links to external sites. They are not followed and not verified.
- Whether the anchored row is scrolled into view is not asserted by a snapshot. Use a screenshot without relying on it as proof of scrolling; the screenshot is full-page.
- The landing page's `what every figure means` link was not driven when this map was seeded.
