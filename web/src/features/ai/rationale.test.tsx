import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

// A Suggestion read figure by figure and taken one Scenario at a time (ADR 0012, variant A). The
// fake's proposal for AAPL, against its seeded 4 / 8 / 12% growth on P/E 20: Bear 2% on P/E 15,
// Base the same as seeded, Bull 15% on P/E 25. Base's growth is sourced, Bull's exit multiple rests
// on general knowledge, and every other figure on the filed figures.

const field = (name: RegExp | string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

/** The mark pencilled in under a figure: the one button in that figure's cell. */
const markUnder = (name: RegExp | string) => within(field(name).closest("td")!).getByRole("button");
const markGoneUnder = (name: RegExp | string) => within(field(name).closest("td")!).queryByRole("button");

const rationale = (name: string) => screen.getByRole("region", { name: `Rationale, ${name}` });

const outputs = (row: RegExp) =>
  within(screen.getByRole("row", { name: row }))
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

const calculator = async () => {
  renderApp("/projections/AAPL");
  await screen.findByRole("table", { name: /assumptions/i });
  await screen.findByText(/left today/i);
  return userEvent.setup();
};

const suggested = async () => {
  const user = await calculator();
  await user.click(screen.getByRole("button", { name: "Suggest" }));
  await screen.findByRole("button", { name: "Accept all" });
  return user;
};

describe("a proposed figure's Rationale", () => {
  it("opens under its mark with the Basis and the source links, each link tidied", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    const mark = markUnder(/base revenue growth/i);
    expect(mark).toHaveAttribute("aria-expanded", "false");
    await user.click(mark);

    expect(mark).toHaveAttribute("aria-expanded", "true");
    const row = rationale("Base revenue growth");
    expect(row).toHaveTextContent("Why base growthRate is 0.08.");
    expect(row).toHaveTextContent(/basis: sourced/i);
    const links = within(row).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://www.sec.gov/Archives/edgar/data/320193/000032019326000005/a8-kex991.htm",
      "https://www.fool.com/earnings/call-transcripts/2026/10/30/apple-aapl-q4-2026-earnings-call-transcript/",
    ]);
    expect(links[1]).not.toHaveTextContent(/amp/);
  });

  it("gives every figure its Basis, and no links where it rests on the filed figures or general knowledge", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.click(markUnder(/bear share dilution/i));
    expect(rationale("Bear share dilution")).toHaveTextContent(/basis: the filed figures/i);
    expect(within(rationale("Bear share dilution")).queryByRole("link")).not.toBeInTheDocument();

    await user.click(markUnder(/bull exit multiple/i));
    expect(screen.queryByRole("region", { name: "Rationale, Bear share dilution" })).not.toBeInTheDocument();
    const row = rationale("Bull exit multiple");
    expect(row).toHaveTextContent(/basis: the model's general knowledge, which may be out of date/i);
    expect(row).toHaveTextContent("Yours 20 · AI 25 P/E");

    await user.click(within(row).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: /^Rationale/ })).not.toBeInTheDocument();
    expect(markUnder(/bull exit multiple/i)).toHaveFocus();
  });
});

describe("Accept for one Scenario", () => {
  it("takes that column's proposal and updates its outputs, leaving the other columns as they were", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));

    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(field(/bull exit multiple/i)).toHaveValue("25");
    expect(field(/bear revenue growth/i)).toHaveValue("4");
    expect(field(/bear exit multiple/i)).toHaveValue("20");
    expect(field(/bear revenue growth/i)).toHaveAccessibleDescription("AI proposes 2");
    // Bull as Accept all gives it; Bear and Base as seeded.
    expect(outputs(/return multiple/i)).toEqual(["1.3×", "1.5×", "2.6×"]);
    expect(screen.queryByRole("button", { name: "Accept the AI's Bull" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept the AI's Bear" })).toBeInTheDocument();
    expect(fakeApi.saves()).toHaveLength(0);
  });
});

describe("Add for a Scenario the user does not have", () => {
  it("creates it with the Horizon the server decided, and says that Horizon is Base's", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ only: ["base"], horizon: 7 });
    const user = await suggested();

    expect(screen.queryByRole("button", { name: "Accept the AI's Bull" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add the AI's Bull" }));

    expect(field(/bull horizon/i)).toHaveValue("7");
    expect(field(/bull horizon/i)).toHaveAccessibleDescription("Horizon taken from Base");
    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(outputs(/return multiple/i)[2]).not.toBe("—");
    // Bear is still not the user's.
    expect(field(/bear revenue growth/i)).toHaveValue("");
    expect(screen.getByRole("button", { name: "Add the AI's Bear" })).toBeInTheDocument();
  });

  it("writes every proposed figure into a column the user cleared after the answer arrived", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    for (const input of screen.getAllByRole("textbox", { name: /^Bull / })) await user.clear(input);
    await user.click(screen.getByRole("button", { name: "Add the AI's Bull" }));

    expect(field(/bull horizon/i)).toHaveValue("5");
    expect(field(/bull revenue growth/i)).toHaveValue("15");
    expect(field(/bull exit multiple/i)).toHaveValue("25");
    expect(field(/bull share dilution/i)).toHaveValue("(1)");
    expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("Accepted from the AI");
    expect(outputs(/return multiple/i)[2]).toBe("2.6×");
  });

  it("says the Horizon is the default when the request had none to give", async () => {
    fakeApi.seedUser();
    const user = await calculator();
    for (const name of ["Bear", "Base", "Bull"]) {
      for (const input of screen.getAllByRole("textbox", { name: new RegExp(`^${name} `) })) await user.clear(input);
    }
    await user.click(screen.getByRole("button", { name: "Suggest" }));
    await user.click(await screen.findByRole("button", { name: "Add the AI's Base" }));

    expect(field(/base horizon/i)).toHaveValue("5");
    expect(field(/base horizon/i)).toHaveAccessibleDescription("Horizon set to the default, 5 years");
  });
});

describe("the marks after Accept", () => {
  it("keeps a quiet tick on each accepted figure that still opens its Rationale", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));

    expect(field(/bull revenue growth/i)).toHaveAccessibleDescription("Accepted from the AI");
    await user.click(markUnder(/bull revenue growth/i));
    expect(rationale("Bull revenue growth")).toHaveTextContent("Why bull growthRate is 0.15.");
  });

  it("keeps the focus on the column's button as it turns to Accepted, and keeps saying so after an edit", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));

    const done = screen.getByRole("button", { name: "Bull: Accepted" });
    expect(done).toHaveFocus();
    expect(done).toHaveAttribute("aria-disabled", "true");
    for (const figure of [/bull revenue growth/i, /bull future net margin/i, /bull exit multiple/i, /bull share dilution/i]) {
      await user.type(field(figure), "0");
    }
    expect(screen.getByRole("button", { name: "Bull: Accepted" })).toBeInTheDocument();
  });

  it("drops a figure's mark once the user edits that figure, and Accept then leaves it as typed", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));
    await user.clear(field(/bull revenue growth/i));
    await user.type(field(/bull revenue growth/i), "14");

    expect(markGoneUnder(/bull revenue growth/i)).not.toBeInTheDocument();
    expect(field(/bull revenue growth/i)).not.toHaveAccessibleDescription();
    expect(field(/bull exit multiple/i)).toHaveAccessibleDescription("Accepted from the AI");

    await user.clear(field(/bear revenue growth/i));
    await user.type(field(/bear revenue growth/i), "3");
    await user.click(screen.getByRole("button", { name: "Accept the AI's Bear" }));
    expect(field(/bear revenue growth/i)).toHaveValue("3");
    expect(field(/bear exit multiple/i)).toHaveValue("15");
  });
});

describe("Accept all", () => {
  it("keeps a figure the user typed over after the answer arrived, and takes every other", async () => {
    fakeApi.seedUser();
    const user = await suggested();

    await user.clear(field(/bull revenue growth/i));
    await user.type(field(/bull revenue growth/i), "14");
    await user.click(screen.getByRole("button", { name: "Accept all" }));

    expect(field(/bull revenue growth/i)).toHaveValue("14");
    expect(field(/bull exit multiple/i)).toHaveValue("25");
    expect(field(/bear revenue growth/i)).toHaveValue("2");
  });
});

describe("a proposed net margin on a price-to-sales Scenario", () => {
  it("is marked as not used while that Scenario is on P/S, and only then", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ exitMultiple: { kind: "ps", value: 6 }, futureNetMargin: 0.2 });
    const user = await suggested();

    // The proposal puts Bull back on P/E: until it is accepted the column is on P/S.
    expect(field(/bull future net margin/i)).toHaveAccessibleDescription("AI proposes 25; not used while Bull is on P/S");
    expect(markUnder(/bull future net margin/i)).toHaveTextContent(/not used/);
    await user.click(markUnder(/bull future net margin/i));
    expect(rationale("Bull future net margin")).toHaveTextContent(/not used while this scenario is on p\/s/i);

    await user.click(screen.getByRole("button", { name: "Accept the AI's Bull" }));
    expect(field(/bull future net margin/i)).toHaveAccessibleDescription("Accepted from the AI");
    expect(markUnder(/bull future net margin/i)).not.toHaveTextContent(/not used/);
  });
});
