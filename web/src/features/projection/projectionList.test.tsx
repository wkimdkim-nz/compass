import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeApi } from "../../test/fakeApi";
import { renderApp } from "../../test/renderApp";

const heading = () => screen.findByRole("heading", { level: 1, name: /my projections/i });

const entries = async () => {
  await heading();
  return within(await screen.findByRole("list", { name: /saved projections/i })).getAllByRole("listitem");
};

describe("the My projections page", () => {
  it("is reached from the masthead when signed in and lists what the user saved", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ updatedAt: "2026-11-21T09:00:00Z" });
    renderApp("/");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "My projections" }));

    const [entry] = await entries();
    expect(within(entry).getByRole("link", { name: /apple inc\. AAPL/i })).toHaveAttribute("href", "/projections/AAPL");
    expect(entry).toHaveTextContent("Saved 21 Nov 2026");
    expect(entry).toHaveTextContent("Bear, Base, Bull");
    expect(within(entry).getByRole("link", { name: /open/i })).toHaveAttribute("href", "/projections/AAPL");
  });

  it("lists every projection newest save first, each opening its calculator from the name or Open", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ updatedAt: "2026-09-02T09:00:00Z" });
    fakeApi.seedProjection({
      updatedAt: "2026-11-02T09:00:00Z",
      company: { ticker: "COST", companyName: "Costco Wholesale Corp" },
      only: ["base"],
    });
    fakeApi.seedProjection({
      updatedAt: "2026-10-14T09:00:00Z",
      company: { ticker: "BRK-B", companyName: "Berkshire Hathaway Inc." },
      only: ["bear", "base"],
    });
    renderApp("/projections");

    const list = await entries();

    expect(list.map((entry) => within(entry).getAllByRole("link")[0].textContent)).toEqual([
      "Costco Wholesale Corp COST",
      "Berkshire Hathaway Inc. BRK-B",
      "Apple Inc. AAPL",
    ]);
    expect(list[0]).toHaveTextContent("Saved 2 Nov 2026");
    expect(list[0]).toHaveTextContent(/Base(?!,)/);
    expect(list[0]).not.toHaveTextContent(/Bear|Bull/);
    expect(list[1]).toHaveTextContent("Bear, Base");
    expect(screen.getByText(/opening one fetches today's filed figures; only your assumptions are stored/i)).toBeInTheDocument();
    for (const ticker of ["AAPL", "COST", "BRK-B"]) expect(fakeApi.requestCount(`GET /api/tickers/${ticker}`)).toBe(0);

    const user = userEvent.setup();
    await user.click(within(list[1]).getByRole("link", { name: /open/i }));
    expect(await screen.findByRole("heading", { name: /BRK-B/ })).toBeInTheDocument();
  });

  it("opens a projection on its calculator, with the saved assumptions, from the company name", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ growthRate: 0.2 });
    renderApp("/projections");
    const user = userEvent.setup();

    const [entry] = await entries();
    await user.click(within(entry).getByRole("link", { name: /apple inc\./i }));

    expect(await screen.findByRole("heading", { name: /apple inc\..*AAPL/i })).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: /base revenue growth/i })).toHaveValue("20");
  });

  it("lists a projection typed in by hand like any other", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ company: { ticker: "SHOP", companyName: "Shopify Inc.", cik: null } });
    renderApp("/projections");

    const [entry] = await entries();

    expect(within(entry).getByRole("link", { name: /shopify inc\. SHOP/i })).toHaveAttribute("href", "/projections/SHOP");
  });

  it("says when there is nothing saved and points at the landing page's ticker box", async () => {
    fakeApi.seedUser();
    renderApp("/projections");
    const user = userEvent.setup();

    await heading();
    expect(await screen.findByText(/no saved projections yet\./i)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: /saved projections/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: /type a ticker/i }));

    expect(await screen.findByRole("textbox", { name: /ticker/i })).toHaveFocus();
  });

  it("says so in place, with a way to try again, when the list cannot be loaded", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    fakeApi.failProjectionList();
    renderApp("/projections");

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be loaded/i);
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByText(/no saved projections yet/i)).not.toBeInTheDocument();
  });

  it("asks before deleting, opening on Keep it, and Keep it, Escape or the dimmed page each leave the entry", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection({ updatedAt: "2026-11-21T09:00:00Z", only: ["bear", "bull"] });
    renderApp("/projections");
    const user = userEvent.setup();
    const [entry] = await entries();
    const deleteButton = within(entry).getByRole("button", { name: /delete/i });

    await user.click(deleteButton);
    const dialog = await screen.findByRole("dialog", { name: "Delete your projection for AAPL?" });
    expect(dialog).toHaveTextContent(/Apple Inc\./);
    expect(dialog).toHaveTextContent("Bear, Bull");
    expect(dialog).toHaveTextContent("21 Nov 2026");
    expect(dialog).toHaveTextContent(/no undo/i);
    expect(within(dialog).getByRole("button", { name: "Keep it" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteButton).toHaveFocus();

    await user.click(deleteButton);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(deleteButton);
    await user.click((await screen.findByRole("dialog")).parentElement!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(await entries()).toHaveLength(1);
    expect(fakeApi.requestCount("DELETE /api/projections/AAPL")).toBe(0);
  });

  it("deletes on confirming, says so in the toast, and leaves no copy of it on the calculator or the landing page", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    fakeApi.seedProjection({ company: { ticker: "COST", companyName: "Costco Wholesale Corp" } });
    renderApp("/projections/AAPL");
    const user = userEvent.setup();
    expect(await screen.findByRole("button", { name: /update projection/i })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "My projections" }));

    const [aapl] = (await entries()).filter((entry) => entry.textContent?.includes("AAPL"));
    await user.click(within(aapl).getByRole("button", { name: /delete/i }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("status", { name: /notifications/i })).toHaveTextContent("Deleted your projection for AAPL.");
    await waitFor(async () => expect(await entries()).toHaveLength(1));
    expect(screen.queryByText(/apple inc\./i)).not.toBeInTheDocument();
    expect(fakeApi.requestCount("DELETE /api/projections/AAPL")).toBe(1);

    await user.click(screen.getByRole("link", { name: /compass/i }));
    const yours = await screen.findByRole("table", { name: /your projections/i });
    expect(yours).not.toHaveTextContent("AAPL");
    await user.type(screen.getByRole("textbox", { name: /ticker/i }), "AAPL");
    await user.click(screen.getByRole("button", { name: /project/i }));
    expect(await screen.findByRole("button", { name: /save projection/i })).toBeInTheDocument();
  });

  it("cannot be dismissed while the delete is under way, so its answer is never shown on a closed dialog", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    fakeApi.holdDeleteResponsesFor(200);
    renderApp("/projections");
    const user = userEvent.setup();
    const [entry] = await entries();

    await user.click(within(entry).getByRole("button", { name: /delete/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await user.keyboard("{Escape}");
    await user.click(dialog.parentElement!);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Keep it" })).toBeDisabled();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("status", { name: /notifications/i })).toHaveTextContent("Deleted your projection for AAPL.");
  });

  it("says in the dialog, and not in a toast, when the delete fails", async () => {
    fakeApi.seedUser();
    fakeApi.seedProjection();
    fakeApi.failProjectionDelete();
    renderApp("/projections");
    const user = userEvent.setup();
    const [entry] = await entries();

    await user.click(within(entry).getByRole("button", { name: /delete/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/could not be deleted/i);
    expect(within(dialog).getByRole("button", { name: "Keep it" })).toHaveFocus();
    expect(screen.getByRole("status", { name: /notifications/i })).toBeEmptyDOMElement();
    expect(await entries()).toHaveLength(1);
  });

  it("sends a signed-out visitor through sign in and back to the list", async () => {
    fakeApi.seedUser({ email: "alice@example.com", password: "correct horse battery", signedIn: false });
    renderApp("/projections");
    const user = userEvent.setup();

    expect(screen.queryByRole("link", { name: "My projections" })).not.toBeInTheDocument();
    await screen.findByRole("heading", { name: /sign in/i });
    expect(screen.queryByRole("link", { name: "My projections" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/email/i), "alice@example.com");
    await user.type(screen.getByLabelText(/password/i), "correct horse battery");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await heading()).toBeInTheDocument();
  });
});
