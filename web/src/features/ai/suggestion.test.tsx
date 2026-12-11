import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

// A Suggestion on the calculator (ADR 0012), layout variant A: the prose streams in under the
// buttons, and the proposal is pencilled in under the user's own figures, changing nothing until
// it is accepted. Reading it figure by figure and Accept per Scenario are in rationale.test.tsx.
// The fake's proposal for AAPL, against its seeded 4 / 8 / 12% growth on P/E 20: Bear 2% on P/E
// 15, Base the same as seeded, Bull 15% on P/E 25.

const field = (name: RegExp | string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

const outputs = (row: RegExp) =>
  within(screen.getByRole("row", { name: row }))
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

const calculatorFor = async (ticker: string) => {
  renderApp(`/projections/${ticker}`);
  await screen.findByRole("table", { name: /assumptions/i });
  await screen.findByText(/left today/i);
  return userEvent.setup();
};

const suggest = () => screen.getByRole("button", { name: "Suggest" });
const answer = () => screen.queryByRole("region", { name: "AI Suggestion" });
const SUMMARY = "Apple's growth has slowed. Services carry the margin.";

describe("a Suggestion", () => {
  it("streams its prose in while the buttons wait, then pencils the proposal in without changing the form", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "summary", text: "Apple's growth has slowed. " });

    expect(await within(answer()!).findByText(/apple's growth has slowed\./i)).toBeInTheDocument();
    // Read as it lands: a busy log may be held back by a screen reader until the answer ends.
    expect(within(answer()!).getByRole("log")).not.toHaveAttribute("aria-busy", "true");
    expect(suggest()).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Review" })).toHaveAttribute("aria-disabled", "true");
    expect(field(/bear revenue growth/i)).not.toHaveAccessibleDescription();
    // The form stays the user's to edit while the answer arrives.
    await user.clear(field(/base share dilution/i));
    await user.type(field(/base share dilution/i), "(2)");

    held.send({ type: "summary", text: "Services carry the margin." });
    held.send(fakeApi.aiProposal());
    held.end();

    await waitFor(() => expect(field(/bear revenue growth/i)).toHaveAccessibleDescription("AI proposes 2"));
    expect(within(answer()!).getByText(SUMMARY)).toBeInTheDocument();
    expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("AI proposes 15");
    expect(field(/bull exit multiple/i)).toHaveAccessibleDescription("AI proposes 25 P/E");
    expect(field(/base share dilution/i)).toHaveAccessibleDescription("AI proposes (1)");
    // Where the proposal is the user's own figure, the mark says so, and still opens its Rationale.
    expect(field(/base revenue growth/i)).toHaveAccessibleDescription("AI proposes 8, the same as yours");
    expect(field(/bear revenue growth/i)).toHaveValue("4");
    expect(field(/bull exit multiple/i)).toHaveValue("20");
    expect(field(/base share dilution/i)).toHaveValue("(2)");
    expect(outputs(/return multiple/i)).toEqual(["1.3×", "1.6×", "1.9×"]);
    expect(within(answer()!).getByRole("note")).toHaveTextContent(/written by an ai model.*not investment advice/i);
    expect(suggest()).toHaveAttribute("aria-disabled", "false");
  });

  it("is taken into the form by Accept all, which updates the outputs and does not save", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));

    expect(field(/bear revenue growth/i)).toHaveValue("2");
    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(field(/bull exit multiple/i)).toHaveValue("25");
    expect(outputs(/return multiple/i)).toEqual(["0.9×", "1.5×", "2.6×"]);
    expect(outputs(/cagr/i)).toEqual(["(2.7) %", "9.1 %", "21.5 %"]);
    expect(outputs(/future share price/i)).toEqual(["87.07", "155", "264"]);
    expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("Accepted from the AI");
    expect(fakeApi.saves()).toHaveLength(0);
  });

  it("says above the proposal that no recent sources were found, when no figure is sourced", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([{ type: "summary", text: SUMMARY }, fakeApi.aiProposal(undefined, { noRecentSources: true })]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    const notice = await within(answer()!).findByText(/no recent sources were found/i);
    expect(notice).toHaveTextContent(/filed figures and the model's general knowledge, which may be out of date/i);
    // Above the proposal: before Accept all, and before the table it is pencilled into.
    const acceptAllButton = screen.getByRole("button", { name: "Accept all" });
    expect(notice.compareDocumentPosition(acceptAllButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const table = screen.getByRole("table", { name: /assumptions/i });
    expect(notice.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("gives no such notice when a figure is sourced", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    await screen.findByRole("button", { name: "Accept all" });
    expect(within(answer()!).queryByText(/no recent sources/i)).not.toBeInTheDocument();
  });

  it("gives no such notice while the answer is still being written", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "summary", text: SUMMARY });

    await within(answer()!).findByText(SUMMARY);
    expect(within(answer()!).queryByText(/no recent sources/i)).not.toBeInTheDocument();
  });

  it("goes, marks and prose, when dismissed, leaving the form as it was", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await waitFor(() => expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("AI proposes 15"));
    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(answer()).not.toBeInTheDocument();
    expect(field(/bull revenue growth/i)).not.toHaveAccessibleDescription();
    expect(field(/bull revenue growth/i)).toHaveValue("12");
  });

  it("sends the Horizons on the page, and fills a blank column's Horizon with the one the server decided", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ only: ["base"], horizon: 7 });
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));

    expect(fakeApi.aiRequests()).toEqual([{ kind: "suggestion", horizons: { bear: null, base: 7, bull: null } }]);
    expect(field(/bull horizon/i)).toHaveValue("7");
    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(outputs(/return multiple/i)[2]).not.toBe("—");
  });

  it("writes the server's Horizon over one the request could not send, so the column holds the Horizon it was proposed for", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.clear(field(/bull horizon/i));
    await user.type(field(/bull horizon/i), "2.5");
    await user.click(suggest());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));

    expect(fakeApi.aiRequests()[0].horizons).toEqual({ bear: 5, base: 5, bull: null });
    expect(field(/bull horizon/i)).toHaveValue("5");
  });

  it("writes the Horizon it was proposed for over one changed while the answer was written, and marks it first", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await user.clear(field(/bull horizon/i));
    await user.type(field(/bull horizon/i), "8");
    held.send(fakeApi.aiProposal());
    held.end();

    await waitFor(() => expect(field(/bull horizon/i)).toHaveAccessibleDescription("Proposed for 5 years"));
    expect(field(/base horizon/i)).not.toHaveAccessibleDescription();
    await user.click(screen.getByRole("button", { name: "Accept all" }));

    expect(fakeApi.aiRequests()[0].horizons).toEqual({ bear: 5, base: 5, bull: 5 });
    expect(field(/bull horizon/i)).toHaveValue("5");
  });

  it("offers Accept all when only a Horizon differs from the one the figures were proposed for", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));
    await user.clear(field(/bear horizon/i));

    expect(field(/bear horizon/i)).toHaveAccessibleDescription("Proposed for 5 years");
    await user.click(screen.getByRole("button", { name: "Accept all" }));
    expect(field(/bear horizon/i)).toHaveValue("5");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("can be edited, saved, and restated to the seeded defaults once accepted, like typed figures", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await user.click(await screen.findByRole("button", { name: "Accept all" }));
    await user.clear(field(/bull revenue growth/i));
    await user.type(field(/bull revenue growth/i), "14");
    await user.click(screen.getByRole("button", { name: "Update projection" }));
    await user.click(await screen.findByRole("button", { name: /replace/i }));

    await waitFor(() => expect(fakeApi.saves()).toHaveLength(1));
    const bull = fakeApi.saves()[0].scenarios.find((s) => s.name === "bull")!;
    expect(bull).toMatchObject({ growthRate: 0.14, exitMultiple: { kind: "pe", value: 25 } });

    await user.click(screen.getByRole("button", { name: /restate to defaults/i }));
    expect(field(/bull revenue growth/i)).toHaveValue("12");
    expect(field(/bull exit multiple/i)).toHaveValue("20");
  });

  it("fails with a plain message, no proposal and the form untouched, when the answer fails", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([{ type: "summary", text: "Apple's growth " }, { type: "failed", reason: "error" }]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(/the answer stopped partway/i);
    expect(screen.queryByRole("button", { name: "Accept all" })).not.toBeInTheDocument();
    expect(field(/bull revenue growth/i)).not.toHaveAccessibleDescription();
    expect(field(/bull revenue growth/i)).toHaveValue("12");
  });

  it("fails with a plain message when it is refused before the model", async () => {
    fakeApi.seedUser();
    fakeApi.refuseAi(500);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(/the suggestion could not be completed/i);
    expect(field(/bull revenue growth/i)).not.toHaveAccessibleDescription();
  });

  it("takes one from the count left today", async () => {
    fakeApi.seedUser();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByText("9 of 10 left today")).toBeInTheDocument();
  });

  it("still takes one from the count when the page is left while the answer is written", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "summary", text: "Apple's growth " });
    await within(answer()!).findByText(/apple's growth/i);
    await user.click(screen.getByRole("link", { name: "My projections" }));
    await screen.findByRole("heading", { level: 1, name: /my projections/i });
    await user.click(await screen.findByRole("link", { name: "Open AAPL" }));

    expect(await screen.findByText("9 of 10 left today")).toBeInTheDocument();
  });
});
