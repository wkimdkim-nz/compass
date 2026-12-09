import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

// Suggest and Review on the calculator (ADR 0012), before any request is made: whether they can
// run, and if not, why. Unavailable is `aria-disabled`, so the reason stays reachable.

const calculatorFor = async (ticker: string) => {
  renderApp(`/projections/${ticker}`);
  await screen.findByRole("table", { name: /assumptions/i });
};

const suggest = () => screen.getByRole("button", { name: "Suggest" });
const review = () => screen.getByRole("button", { name: "Review" });
const count = () => screen.queryByText(/left today/i);
const sentToClaude = () => screen.queryByText(/sends this company's filed figures.*to anthropic's claude/i);

describe("Suggest and Review", () => {
  it("are offered with the count left and where the figures go, for a company the lookup found", async () => {
    fakeApi.seedUser();
    await calculatorFor("AAPL");

    expect(await screen.findByText("10 of 10 left today")).toBeInTheDocument();
    expect(suggest()).toHaveAttribute("aria-disabled", "false");
    expect(review()).toHaveAttribute("aria-disabled", "false");
    expect(sentToClaude()).toBeInTheDocument();
  });

  it("count what the user has already asked for today", async () => {
    fakeApi.seedUser();
    fakeApi.useAiRequests(3);
    await calculatorFor("AAPL");

    expect(await screen.findByText("7 of 10 left today")).toBeInTheDocument();
  });

  it("are still offered when only the share price could not be fetched", async () => {
    fakeApi.seedUser();
    fakeApi.failQuote();
    await calculatorFor("AAPL");

    await screen.findByText("10 of 10 left today");
    expect(suggest()).toHaveAttribute("aria-disabled", "false");
  });

  it("are switched off with the reason, and no count, when the feature is not set up", async () => {
    fakeApi.seedUser();
    fakeApi.aiNotConfigured();
    await calculatorFor("AAPL");

    await screen.findByText(/not set up/i);
    for (const button of [suggest(), review()]) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(/suggest and review are not set up on this server/i);
    }
    expect(count()).not.toBeInTheDocument();
  });

  it("are switched off with the reason, and no count, for a company typed in by hand", async () => {
    fakeApi.seedUser();
    await calculatorFor("NOSUCH");

    await screen.findByText(/typed in by hand/i);
    for (const button of [suggest(), review()]) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(/this one was typed in by hand/i);
    }
    expect(count()).not.toBeInTheDocument();
    // The page's own lookup already said so: there is nothing for the server to add.
    expect(fakeApi.requestCount("GET /api/ai/NOSUCH/availability")).toBe(0);
  });

  it("are switched off with a try-again reason, not a typed-by-hand one, when the lookup failed", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    fakeApi.failFundamentals();
    await calculatorFor("AAPL");

    await screen.findByText(/could not confirm them just now/i);
    for (const button of [suggest(), review()]) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(/could not confirm them just now\. reload the page to try again/i);
    }
    expect(screen.queryByText(/typed in by hand/i)).not.toBeInTheDocument();
    expect(count()).not.toBeInTheDocument();
  });

  it("say they are not set up, rather than to try again, when the lookup failed on a server without them", async () => {
    fakeApi.seedUser();
    fakeApi.aiNotConfigured();
    fakeApi.failFundamentals();
    await calculatorFor("AAPL");

    await screen.findByText(/not set up/i);
    expect(suggest()).toHaveAccessibleDescription(/suggest and review are not set up on this server/i);
  });

  it("are switched off with the reset time once today's requests are used", async () => {
    fakeApi.seedUser();
    fakeApi.useAiRequests(10);
    await calculatorFor("AAPL");

    await screen.findByText("0 of 10 left today");
    expect(suggest()).toHaveAttribute("aria-disabled", "true");
    expect(suggest()).toHaveAccessibleDescription(/you have used today's 10 requests\. they reset at midnight utc/i);
  });

  it("carry a “?” that opens their guide entry, linked in a new tab", async () => {
    fakeApi.seedUser();
    await calculatorFor("AAPL");
    const user = userEvent.setup();
    const help = screen.getByRole("button", { name: "What is Suggest and Review?" });

    await user.click(help);

    expect(help).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/ask an AI model to propose figures for your guesses/i)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /in the guide/i });
    expect(link).toHaveAttribute("href", "/guide#suggest-and-review");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("keep their “?” when they are switched off", async () => {
    fakeApi.seedUser();
    await calculatorFor("NOSUCH");

    expect(screen.getByRole("button", { name: "What is Suggest and Review?" })).toBeInTheDocument();
  });

  it("are switched off with a plain message when they could not be checked", async () => {
    fakeApi.seedUser();
    fakeApi.failAiAvailability();
    await calculatorFor("AAPL");

    await screen.findByText(/could not be checked just now/i);
    expect(suggest()).toHaveAttribute("aria-disabled", "true");
    expect(suggest()).toHaveAccessibleDescription(/suggest and review could not be checked just now/i);
    expect(count()).not.toBeInTheDocument();
  });
});
