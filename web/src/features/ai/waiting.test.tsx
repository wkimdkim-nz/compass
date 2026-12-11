import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

// Waiting for a Suggestion, and every way one can fail (ADR 0012): the steps shown while the model
// reads and searches, an answer that stops partway marked incomplete, and one plain message for
// each failure, with the form left as it was.

const field = (name: RegExp | string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

const calculatorFor = async (ticker: string) => {
  renderApp(`/projections/${ticker}`);
  await screen.findByRole("table", { name: /assumptions/i });
  await screen.findByText(/left today/i);
  return userEvent.setup();
};

const suggest = () => screen.getByRole("button", { name: "Suggest" });
const answer = () => screen.getByRole("region", { name: "AI Suggestion" });
const progress = () => within(answer()).getByRole("status");

/** The form untouched by the request: the seeded figures, and no proposal pencilled in. */
const expectFormUntouched = () => {
  expect(field(/bull revenue growth/i)).toHaveValue("12");
  expect(field(/bull exit multiple/i)).toHaveValue("20");
  expect(field(/bull revenue growth/i)).not.toHaveAccessibleDescription();
  expect(screen.queryByRole("button", { name: "Accept all" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^(accept|add) (bear|base|bull)/i })).not.toBeInTheDocument();
};

afterEach(() => vi.restoreAllMocks());

describe("waiting for a Suggestion", () => {
  it("shows each step in turn where the prose will appear, with how long an answer usually takes, until the prose begins", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "step", step: "filedFigures" });
    await waitFor(() => expect(progress()).toHaveTextContent(/reading the company's filed figures/i));
    expect(within(answer()).getByText(/an answer usually takes about 40 seconds/i)).toBeInTheDocument();

    held.send({ type: "step", step: "searching" });
    held.send({ type: "keepAlive" });
    await waitFor(() => expect(progress()).toHaveTextContent(/searching/i));
    // Each step replaces the last: one at a time, announced once.
    expect(progress()).not.toHaveTextContent(/filed figures/i);

    held.send({ type: "step", step: "readingResults" });
    await waitFor(() => expect(progress()).toHaveTextContent(/reading what the search found/i));
    held.send({ type: "step", step: "writing" });
    await waitFor(() => expect(progress()).toHaveTextContent(/writing the answer/i));

    held.send({ type: "summary", text: "Apple's growth has slowed." });
    expect(await within(answer()).findByText("Apple's growth has slowed.")).toBeInTheDocument();
    expect(progress()).toBeEmptyDOMElement();
    expect(within(answer()).queryByText(/about 40 seconds/i)).not.toBeInTheDocument();
  });
});

describe("a failed Suggestion", () => {
  it("marks an answer that stopped partway as incomplete, and offers nothing to accept", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([
      { type: "step", step: "writing" },
      { type: "summary", text: "Apple's growth has slowed. " },
      { type: "failed", reason: "error" },
    ]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /the answer stopped partway, so it is incomplete and cannot be accepted\. nothing in your form has changed/i,
    );
    const prose = within(answer()).getByRole("log");
    expect(prose).toHaveTextContent("Apple's growth has slowed.");
    expect(prose).toHaveAccessibleDescription(/incomplete/i);
    expect(within(answer()).getByText(/^incomplete$/i)).toBeInTheDocument();
    expectFormUntouched();
  });

  it("marks an answer as incomplete when its stream ends with no last word", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "summary", text: "Apple's growth has slowed. " });
    held.end();

    expect(await screen.findByRole("alert")).toHaveTextContent(/the answer stopped partway/i);
    expect(within(answer()).getByRole("log")).toHaveAccessibleDescription(/incomplete/i);
    expectFormUntouched();
  });

  it.each([
    ["failing before any prose", [{ type: "step", step: "searching" }, { type: "failed", reason: "error" }]],
    ["ending before any prose with no last word", [{ type: "step", step: "filedFigures" }]],
  ] as const)("says plainly it could not be completed, %s", async (_, events) => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([...events]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /the suggestion could not be completed\. nothing in your form has changed/i,
    );
    expect(within(answer()).queryByText(/^incomplete$/i)).not.toBeInTheDocument();
    expectFormUntouched();
  });

  it("says plainly it could not be completed when the request gets no answer at all", async () => {
    fakeApi.seedUser();
    fakeApi.failAiNetwork();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(/the suggestion could not be completed/i);
    expectFormUntouched();
  });

  it("says the AI model declined, even partway through the prose", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([{ type: "summary", text: "Apple's " }, { type: "failed", reason: "declined" }]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /the ai model declined to answer this request\. nothing in your form has changed/i,
    );
    expect(within(answer()).getByRole("log")).toHaveAccessibleDescription(/incomplete/i);
    expectFormUntouched();
  });

  it("keeps the reason the server gave when the connection is lost after it", async () => {
    fakeApi.seedUser();
    const held = fakeApi.holdAiAnswer();
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "failed", reason: "declined" });
    held.reset();

    expect(await screen.findByRole("alert")).toHaveTextContent(/the ai model declined to answer this request/i);
    expectFormUntouched();
  });

  it("says Suggest and Review are unavailable right now when the stream fails as unavailable", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([{ type: "step", step: "filedFigures" }, { type: "failed", reason: "unavailable" }]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /suggest and review are unavailable right now\. try again later\. nothing in your form has changed/i,
    );
    expectFormUntouched();
  });

  it("says Suggest and Review are unavailable right now when the server refuses with a 503", async () => {
    fakeApi.seedUser();
    fakeApi.refuseAi(503);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /suggest and review are unavailable right now\. try again later\. nothing in your form has changed/i,
    );
    expectFormUntouched();
  });

  it("says today's requests are used, and when they reset, when the server refuses with a 429", async () => {
    fakeApi.seedUser();
    fakeApi.refuseAi(429);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());

    const resets = new Date(fakeApi.aiResetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `You have used today's requests. They reset at midnight UTC, ${resets} your time. Nothing in your form has changed.`,
    );
    expectFormUntouched();
  });

  it("can be asked again once the failure is dismissed", async () => {
    fakeApi.seedUser();
    fakeApi.answerAiWith([{ type: "failed", reason: "error" }]);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("region", { name: "AI Suggestion" })).not.toBeInTheDocument();
    expect(suggest()).toHaveAttribute("aria-disabled", "false");
  });
});

describe("leaving the page mid-answer", () => {
  it("cancels the request, with no error shown or logged", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    const held = fakeApi.holdAiAnswer();
    const logged = vi.spyOn(console, "error");
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const user = await calculatorFor("AAPL");

    await user.click(suggest());
    held.send({ type: "step", step: "searching" });
    await waitFor(() => expect(progress()).toHaveTextContent(/searching/i));
    await user.click(screen.getByRole("link", { name: "My projections" }));
    await screen.findByRole("heading", { level: 1, name: /my projections/i });

    await waitFor(() => expect(fakeApi.aiAborted()).toBe(1));
    held.send({ type: "summary", text: "Too late." });
    await new Promise((settled) => setTimeout(settled, 50));
    process.off("unhandledRejection", unhandled);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(logged).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });
});
