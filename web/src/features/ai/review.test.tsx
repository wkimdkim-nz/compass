import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

// A Review on the calculator (ADR 0012): the Suggestion's engine and answer, given the user's own
// assumptions, with a verdict on each figure. The fake reviews against the same proposal as its
// Suggestion for AAPL: Bear 2% on P/E 15, Base the same as seeded, Bull 15% on P/E 25, every
// margin 25% and every dilution (1)%. Against the seeded 4 / 8 / 12% growth on P/E 20, it agrees
// with all of Base and with every margin and dilution, and disagrees with Bear's and Bull's growth
// and exit multiple; a field the user cleared, it fills.

const field = (name: RegExp | string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

/** The mark pencilled in under a figure: the one button in that figure's cell. */
const markUnder = (name: RegExp | string) => within(field(name).closest("td")!).getByRole("button");

const calculator = async () => {
  renderApp("/projections/AAPL");
  await screen.findByRole("table", { name: /assumptions/i });
  await screen.findByText(/left today/i);
  return userEvent.setup();
};

const review = () => screen.getByRole("button", { name: "Review" });
const answer = () => screen.queryByRole("region", { name: "AI Review" });

describe("a Review", () => {
  it("sends the user's assumptions, blanks included, with the Horizons", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    await user.clear(field(/bull share dilution/i));
    await user.clear(field(/bear exit multiple/i));
    await user.type(field(/bear exit multiple/i), "abc");
    await user.click(review());
    await screen.findByRole("button", { name: "Accept all" });

    const seeded = (growthRate: number) => ({
      growthRate,
      futureNetMargin: 0.25,
      exitMultiple: { kind: "pe", value: 20 },
      dilutionRate: -0.01,
    });
    expect(fakeApi.aiRequests()).toEqual([
      {
        kind: "review",
        horizons: { bear: 5, base: 5, bull: 5 },
        assumptions: {
          // A figure the field cannot read is as good as blank: the Review proposes one.
          bear: { ...seeded(0.04), exitMultiple: { kind: "pe", value: null } },
          base: seeded(0.08),
          bull: { ...seeded(0.12), dilutionRate: null },
        },
      },
    ]);
  });

  it("marks an agreed figure with a tick and 'reasonable', a disagreed one with its own figure, and a blank with a plus", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    await user.clear(field(/bull share dilution/i));
    await user.click(review());

    await waitFor(() => expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("AI proposes 15"));
    expect(markUnder(/bull revenue growth/i)).toHaveTextContent("→ 15");
    expect(markUnder(/base revenue growth/i)).toHaveTextContent("✓ reasonable");
    expect(field(/base revenue growth/i)).toHaveAccessibleDescription("AI Review: reasonable");
    expect(markUnder(/bull share dilution/i)).toHaveTextContent("+ (1)");
    expect(field(/bull share dilution/i)).toHaveAccessibleDescription("AI proposes (1) for the blank field");
    expect(field(/bull share dilution/i)).toHaveValue("");
    expect(within(answer()!).getByText(/the review is pencilled in under your own figures/i)).toBeInTheDocument();
  });

  it("ticks an agreed figure finer than the page prints it, and marks a blank filled since with an arrow", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculator();

    await user.clear(field(/bull revenue growth/i));
    await user.type(field(/bull revenue growth/i), "12.34");
    await user.clear(field(/bull share dilution/i));
    await user.click(review());
    // Filled in while the answer is written: no longer the blank the Review filled.
    await user.type(field(/bull share dilution/i), "2");
    const proposal = fakeApi.aiProposal();
    held.send({
      ...proposal,
      figures: proposal.figures.map((figure) =>
        figure.scenario === "bull" && figure.guess === "growthRate"
          ? { ...figure, value: 0.1234, verdict: "agrees" as const }
          : figure.scenario === "bull" && figure.guess === "dilutionRate"
            ? { ...figure, verdict: "fillsBlank" as const }
            : { ...figure, verdict: "disagrees" as const },
      ),
    });
    held.end();

    await waitFor(() => expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("AI Review: reasonable"));
    expect(markUnder(/bull share dilution/i)).toHaveTextContent("→ (1)");
  });

  it("agrees with a figure the page prints the same as the Review's, and leaves it as typed", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    // 8.04 prints as 8.0, the Review's 8: the API holds that to `agrees`, never to a hidden `disagrees`.
    await user.clear(field(/base revenue growth/i));
    await user.type(field(/base revenue growth/i), "8.04");
    await user.click(review());
    await screen.findByRole("button", { name: "Accept all" });

    expect(markUnder(/base revenue growth/i)).toHaveTextContent("✓ reasonable");
    expect(screen.getByRole("button", { name: "Base: No change" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Accept all" }));
    expect(field(/base revenue growth/i)).toHaveValue("8.04");
  });

  it("opens an agreed figure's Rationale from its mark", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    await user.click(review());
    await screen.findByRole("button", { name: "Accept all" });
    await user.click(markUnder(/base revenue growth/i));

    expect(screen.getByRole("region", { name: "Rationale, Base revenue growth" })).toHaveTextContent("Why base growthRate is 0.08.");
  });

  it("leaves agreed figures as the user wrote them on Accept all, and writes the others", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    // Agreed with: the Review's figure is 8, the same as the user's however it is written.
    await user.clear(field(/base revenue growth/i));
    await user.type(field(/base revenue growth/i), "8.0");
    await user.clear(field(/bull share dilution/i));
    await user.click(review());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));

    expect(field(/base revenue growth/i)).toHaveValue("8.0");
    expect(field(/base revenue growth/i)).toHaveAccessibleDescription("AI Review: reasonable");
    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("Accepted from the AI");
    expect(field(/bull share dilution/i)).toHaveValue("(1)");
    expect(field(/bull share dilution/i)).toHaveAccessibleDescription("Accepted from the AI");
    expect(field(/bear exit multiple/i)).toHaveValue("15");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("is taken one Scenario at a time, and has nothing to take in a Scenario it wholly agrees with", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    await user.click(review());
    await screen.findByRole("button", { name: "Accept all" });

    expect(screen.getByRole("button", { name: "Base: No change" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));

    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(field(/bear revenue growth/i)).toHaveValue("4");
    expect(screen.getByRole("button", { name: "Bull: Accepted" })).toBeInTheDocument();
  });

  it("says plainly when it fails, as a Review", async () => {
    fakeApi.seedUser();
    fakeApi.refuseAi(500);
    const user = await calculator();

    await user.click(review());

    expect(await screen.findByRole("alert")).toHaveTextContent(/the review could not be completed/i);
    expect(within(answer()!).getByText("AI Review")).toBeInTheDocument();
  });

  it("takes one from the same count as Suggest", async () => {
    fakeApi.seedUser();
    const user = await calculator();

    await user.click(review());
    expect(await screen.findByText("9 of 10 left today")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await user.click(screen.getByRole("button", { name: "Suggest" }));

    expect(await screen.findByText("8 of 10 left today")).toBeInTheDocument();
  });
});
