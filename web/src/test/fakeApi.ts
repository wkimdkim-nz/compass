import { HttpResponse, http, delay } from "msw";
import { setupServer } from "msw/node";
import { calculateProjection, type ProjectionOutputs } from "../projection/calculator";
import { SCENARIO_NAMES } from "../features/projection/projectionApi";
import { printAlike, type AiRequestBody, type AiStreamEvent, type ProposalEvent, type SentAssumptions } from "../features/ai/suggestion";
import type {
  Company,
  SaveProjectionRequest,
  SavedScenario,
  ScenarioName,
  TickerResponse,
} from "../features/projection/projectionApi";

/**
 * A fake of the Compass API for the rendered-app seam. It stands in for the network only: the
 * real router, store, hooks and 401 handling all run. "The browser attaches the cookie" is
 * modelled as a server-side `session` the SPA cannot see or touch — exactly like the real
 * HttpOnly cookie.
 */
type User = { id: string; email: string; password: string };

type SavedProjection = {
  userId: string;
  ticker: string;
  companyName: string;
  cik: number | null;
  createdAt: string;
  updatedAt: string;
  scenarios: SavedScenario[];
};

type State = {
  users: User[];
  session: User | null;
  requests: Record<string, number>;
  /** Milliseconds to hold every `/api/auth/me` response. */
  meDelay: number;
  /** Milliseconds to hold every save's answer. */
  saveDelay: number;
  /** Milliseconds to hold every list's answer. */
  listDelay: number;
  /** Milliseconds to hold every delete's answer. */
  deleteDelay: number;
  /** Milliseconds to hold every answer about one saved projection. */
  projectionDelay: number;
  projections: SavedProjection[];
  /** Every create and replace body, oldest first. */
  saves: SaveProjectionRequest[];
  fundamentalsDown: boolean;
  quoteDown: boolean;
  listDown: boolean;
  deleteDown: boolean;
  projectionDown: boolean;
  /** Outputs every save answers with, in place of computing them. */
  saveOutputs: ProjectionOutputs | null;
  /** Whether the API has a Claude key. */
  aiConfigured: boolean;
  /** Suggest and Review requests the signed-in user has made today. */
  aiUsed: number;
  aiAvailabilityDown: boolean;
  /** Every Suggest and Review body, oldest first. */
  aiRequests: AiRequestBody[];
  /**
   * What every request is answered with: a status refusing it, no answer at all (the network
   * failed), a script, or a stream a test drives.
   */
  aiAnswer: { refuse: number } | { unreachable: true } | { events: AiStreamEvent[] } | { held: HeldAnswer };
  /** Suggest and Review requests the page cancelled while they were answered. */
  aiAborted: number;
};

type HeldAnswer = {
  send: (event: AiStreamEvent) => void;
  end: () => void;
  /** The connection is lost: the stream errors rather than ending. */
  reset: () => void;
  attach: (controller: ReadableStreamDefaultController) => void;
};

const encoder = new TextEncoder();
const line = (event: AiStreamEvent) => encoder.encode(`${JSON.stringify(event)}\n`);

/** A stream a test writes to once the page has asked; what is sent before then waits. */
const heldAnswer = (): HeldAnswer => {
  let controller: ReadableStreamDefaultController | null = null;
  const queued: (AiStreamEvent | "end" | "reset")[] = [];
  const flush = () => {
    if (!controller) return;
    for (const item of queued.splice(0)) {
      if (item === "end") controller.close();
      else if (item === "reset") controller.error(new TypeError("network error"));
      else controller.enqueue(line(item));
    }
  };
  return {
    send: (event) => {
      queued.push(event);
      flush();
    },
    end: () => {
      queued.push("end");
      flush();
    },
    reset: () => {
      queued.push("reset");
      flush();
    },
    attach: (attached) => {
      controller = attached;
      flush();
    },
  };
};

const EARNINGS_RELEASE = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000005/a8-kex991.htm";
/** Ends in a run of empty `amp` parameters, which the page must strip before showing the link. */
const CALL_TRANSCRIPT = "https://www.fool.com/earnings/call-transcripts/2026/10/30/apple-aapl-q4-2026-earnings-call-transcript/?amp=&amp=&amp=";

/**
 * The fake's proposal for AAPL, against its seeded 4 / 8 / 12% growth, 25% margin, P/E 20 and 1%
 * of buybacks: Bear 2% on P/E 15, Base the same as seeded, Bull 15% on P/E 25. Base's growth rests
 * on an earnings release and a call transcript the search found, unless the answer had no recent
 * sources; Bull's exit multiple on general knowledge; every other figure on the filed figures.
 */
const aiProposal = (
  { horizons, horizonFrom }: Pick<ProposalEvent, "horizons" | "horizonFrom"> = resolveHorizons({ bear: 5, base: 5, bull: 5 }),
  { noRecentSources = false }: { noRecentSources?: boolean } = {},
): ProposalEvent => ({
  type: "proposal",
  horizons,
  horizonFrom,
  noRecentSources,
  figures: (
    [
      ["bear", 0.02, 15],
      ["base", 0.08, 20],
      ["bull", 0.15, 25],
    ] as const
  ).flatMap(([scenario, growth, multiple]) =>
    (
      [
        ["growthRate", growth, null],
        ["futureNetMargin", 0.25, null],
        ["exitMultiple", multiple, "pe"],
        ["dilutionRate", -0.01, null],
      ] as const
    ).map(([guess, value, multipleKind]) => {
      const sourced = !noRecentSources && scenario === "base" && guess === "growthRate";
      return {
        scenario,
        guess,
        value,
        multipleKind,
        rationale: `Why ${scenario} ${guess} is ${value}.`,
        basis: sourced
          ? ("sourced" as const)
          : scenario === "bull" && guess === "exitMultiple"
            ? ("generalKnowledge" as const)
            : ("filedFigures" as const),
        sources: sourced ? [EARNINGS_RELEASE, CALL_TRANSCRIPT] : [],
      };
    }),
  ),
});

/**
 * The proposal as a Review of these assumptions: each figure with the verdict it has on the
 * user's, as the API's check requires it, bar the calculator's bounds: a test that types a figure
 * the calculator rejects gets an `agrees` the API would not pass.
 */
function reviewed(proposal: ProposalEvent, assumptions: Record<ScenarioName, SentAssumptions>): ProposalEvent {
  return {
    ...proposal,
    figures: proposal.figures.map((figure) => {
      const yours = assumptions[figure.scenario];
      const given = figure.guess === "exitMultiple" ? yours.exitMultiple.value : yours[figure.guess];
      const sameKind = figure.guess !== "exitMultiple" || yours.exitMultiple.kind === figure.multipleKind;
      const verdict = given === null ? "fillsBlank" : printAlike(figure.guess, given, figure.value) && sameKind ? "agrees" : "disagrees";
      return { ...figure, verdict };
    }),
  };
}

/** As the API's `Horizons.Resolve`: Base's, else the first present, else 5, and where each came from. */
function resolveHorizons(sent: AiRequestBody["horizons"]): Pick<ProposalEvent, "horizons" | "horizonFrom"> {
  const donors = (["base", "bear", "bull"] as const).flatMap((name) => {
    const years = sent[name];
    return years !== null ? [{ years, from: name }] : [];
  });
  const fallback = donors[0] ?? { years: 5, from: "default" as const };
  const resolved = (name: ScenarioName) => {
    const own = sent[name];
    return own !== null ? { years: own, from: "own" as const } : fallback;
  };
  const [bear, base, bull] = [resolved("bear"), resolved("base"), resolved("bull")];
  return {
    horizons: { bear: bear.years, base: base.years, bull: bull.years },
    horizonFrom: { bear: bear.from, base: base.from, bull: bull.from },
  };
}

const freshState = (): State => ({
  users: [],
  session: null,
  requests: {},
  meDelay: 0,
  saveDelay: 0,
  listDelay: 0,
  deleteDelay: 0,
  projectionDelay: 0,
  projections: [],
  saves: [],
  fundamentalsDown: false,
  quoteDown: false,
  listDown: false,
  deleteDown: false,
  projectionDown: false,
  saveOutputs: null,
  aiConfigured: true,
  aiUsed: 0,
  aiAvailabilityDown: false,
  aiRequests: [],
  aiAnswer: { events: [] },
  aiAborted: 0,
});

const AI_DAILY_LIMIT = 10;
const AI_RESETS_AT = "2026-12-12T00:00:00.000Z";
let state = freshState();

const problem = (status: number, title: string, extra: object = {}) =>
  HttpResponse.json({ type: "about:blank", title, status, ...extra }, { status });

const unauthorized = () => problem(401, "Unauthorized");

const count = (request: Request) => {
  const key = `${request.method} ${new URL(request.url).pathname}`;
  state.requests[key] = (state.requests[key] ?? 0) + 1;
};

/** As the API's `Projection.NormaliseTicker`. */
const normalise = (ticker: string) => ticker.trim().toUpperCase().replace(/\./g, "-");

/**
 * The one company the fake's lookup knows, in round figures so a test can work the formula by
 * hand: $100, $100,000M revenue, 5,000M shares, a 25% margin. TSM is the unsupported filer and
 * every other ticker is unknown, as in the API's own stub.
 */
const aapl = (): TickerResponse => {
  const scenario = (name: ScenarioName, growthRate: number) => ({
    name,
    growthRate,
    futureNetMargin: 0.25,
    exitMultiple: { kind: "pe" as const, value: state.quoteDown ? null : 20 },
    dilutionRate: -0.01,
    horizon: 5,
  });
  return {
    ticker: "AAPL",
    companyName: "Apple Inc.",
    cik: 320193,
    baseFacts: {
      currentPrice: state.quoteDown ? null : 100,
      ttmRevenue: 100_000_000_000,
      dilutedShares: 5_000_000_000,
      currentNetMargin: 0.25,
      figuresTo: "2025-12-31",
    },
    scenarios: [scenario("bear", 0.04), scenario("base", 0.08), scenario("bull", 0.12)],
    missing: state.quoteDown ? ["currentPrice"] : [],
  };
};

type Lookup = { found: TickerResponse } | { status: number; reason: string };

const lookUp = (symbol: string): Lookup => {
  const ticker = normalise(symbol);
  if (ticker === "TSM") return { status: 422, reason: "TSM files a 20-F, which Compass cannot read. You can enter the figures yourself." };
  if (ticker !== "AAPL") return { status: 404, reason: "No company with that ticker files with the SEC." };
  if (state.fundamentalsDown) return { status: 503, reason: "The company's figures could not be fetched just now." };
  return { found: aapl() };
};

const findOwn = (ticker: string) =>
  state.projections.find((p) => p.userId === state.session?.id && p.ticker === normalise(ticker));

/** A cut-down `SaveProjection.Validate`: the required base facts, and whatever the calculator rejects. */
const validate = (body: SaveProjectionRequest): Record<string, string[]> => {
  const errors: Record<string, string[]> = {};
  if (body.baseFacts?.currentPrice == null) errors["baseFacts.currentPrice"] = ["The current price is required."];
  if (!body.scenarios?.length) errors.scenarios = ["A projection has one to three scenarios."];
  body.scenarios?.forEach((scenario, i) => {
    const result = calculateProjection(body.baseFacts ?? {}, scenario);
    if (result.status === "rejected") errors[`scenarios[${i}]`] = [`These assumptions were rejected: ${result.reason}.`];
  });
  return errors;
};

const savedResponse = (projection: SavedProjection, body: SaveProjectionRequest) => ({
  ...projection,
  userId: undefined,
  scenarios: projection.scenarios.map((scenario) => {
    const result = calculateProjection(body.baseFacts, scenario);
    return { ...scenario, outputs: state.saveOutputs ?? (result.status === "ok" ? result.outputs : undefined) };
  }),
});

const handlers = [
  http.get("/api/tickers/:symbol", ({ request, params }) => {
    count(request);
    if (!state.session) return unauthorized();
    const lookup = lookUp(String(params.symbol));
    if ("found" in lookup) return HttpResponse.json(lookup.found);
    return problem(lookup.status, "Lookup failed.", { detail: lookup.reason });
  }),

  http.get("/api/ai/:ticker/availability", ({ request, params }) => {
    count(request);
    if (!state.session) return unauthorized();
    if (state.aiAvailabilityDown) return problem(503, "Service Unavailable");
    const now = new Date();
    return HttpResponse.json({
      configured: state.aiConfigured,
      eligible: "found" in lookUp(String(params.ticker)),
      dailyLimit: AI_DAILY_LIMIT,
      remaining: Math.max(0, AI_DAILY_LIMIT - state.aiUsed),
      resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
    });
  }),

  http.post("/api/ai/:ticker/requests", async ({ request, params }) => {
    count(request);
    if (!state.session) return unauthorized();
    const body = (await request.json()) as AiRequestBody;
    state.aiRequests.push(body);
    const answer = state.aiAnswer;
    if ("unreachable" in answer) return HttpResponse.error();
    if ("refuse" in answer) {
      return answer.refuse === 429
        ? problem(429, "Too Many Requests", { resetsAt: AI_RESETS_AT })
        : problem(answer.refuse, "Refused");
    }
    if (!("found" in lookUp(String(params.ticker)))) return problem(404, "Not Found");
    state.aiUsed++;
    request.signal.addEventListener("abort", () => state.aiAborted++);
    const stream = new ReadableStream({
      start(controller) {
        if ("held" in answer) return answer.held.attach(controller);
        const events = answer.events.length
          ? answer.events
          : [
              { type: "summary" as const, text: "Apple's growth has slowed. " },
              { type: "summary" as const, text: "Services carry the margin." },
              body.kind === "review"
                ? reviewed(aiProposal(resolveHorizons(body.horizons)), body.assumptions)
                : aiProposal(resolveHorizons(body.horizons)),
            ];
        for (const event of events) controller.enqueue(line(event));
        controller.close();
      },
    });
    return new HttpResponse(stream, { headers: { "Content-Type": "application/x-ndjson" } });
  }),

  http.get("/api/projections", async ({ request }) => {
    count(request);
    if (state.listDelay) await delay(state.listDelay);
    if (!state.session) return unauthorized();
    if (state.listDown) return problem(503, "Service Unavailable");
    const own = state.projections.filter((p) => p.userId === state.session?.id);
    return HttpResponse.json(
      [...own]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(({ ticker, companyName, scenarios, updatedAt }) => ({
          ticker,
          companyName,
          scenarios: SCENARIO_NAMES.filter((name) => scenarios.some((s) => s.name === name)),
          updatedAt,
        })),
    );
  }),

  http.get("/api/projections/:ticker", async ({ request, params }) => {
    count(request);
    if (state.projectionDelay) await delay(state.projectionDelay);
    if (!state.session) return unauthorized();
    if (state.projectionDown) return problem(503, "Service Unavailable");
    const projection = findOwn(String(params.ticker));
    if (!projection) return problem(404, "Not Found", { detail: "You have no saved projection for that ticker." });
    const lookup = lookUp(projection.ticker);
    return HttpResponse.json({
      ...projection,
      userId: undefined,
      baseFacts: "found" in lookup ? lookup.found.baseFacts : null,
      missing: "found" in lookup ? lookup.found.missing : [],
      baseFactsUnavailable: "found" in lookup ? null : lookup.reason,
    });
  }),

  http.post("/api/projections", async ({ request }) => {
    count(request);
    if (!state.session) return unauthorized();
    const body = (await request.json()) as SaveProjectionRequest;
    state.saves.push(body);
    if (state.saveDelay) await delay(state.saveDelay);
    const errors = validate(body);
    if (Object.keys(errors).length > 0) return problem(400, "One or more validation errors occurred.", { errors });
    if (findOwn(body.ticker)) {
      return problem(409, "Conflict", { detail: `You already have a projection for ${normalise(body.ticker)}. Replace it instead.` });
    }
    const now = new Date().toISOString();
    const projection: SavedProjection = {
      userId: state.session.id,
      ticker: normalise(body.ticker),
      companyName: body.companyName,
      cik: body.cik,
      createdAt: now,
      updatedAt: now,
      scenarios: body.scenarios,
    };
    state.projections.push(projection);
    return HttpResponse.json(savedResponse(projection, body), { status: 201 });
  }),

  http.put("/api/projections/:ticker", async ({ request, params }) => {
    count(request);
    if (!state.session) return unauthorized();
    const body = (await request.json()) as SaveProjectionRequest;
    state.saves.push(body);
    if (state.saveDelay) await delay(state.saveDelay);
    const projection = findOwn(String(params.ticker));
    if (!projection) return problem(404, "Not Found", { detail: "You have no saved projection for that ticker." });
    const errors = validate(body);
    if (Object.keys(errors).length > 0) return problem(400, "One or more validation errors occurred.", { errors });
    Object.assign(projection, {
      companyName: body.companyName,
      cik: body.cik,
      updatedAt: new Date().toISOString(),
      scenarios: body.scenarios,
    });
    return HttpResponse.json(savedResponse(projection, body));
  }),

  http.delete("/api/projections/:ticker", async ({ request, params }) => {
    count(request);
    if (state.deleteDelay) await delay(state.deleteDelay);
    if (!state.session) return unauthorized();
    if (state.deleteDown) return problem(503, "Service Unavailable");
    const projection = findOwn(String(params.ticker));
    if (!projection) return problem(404, "Not Found", { detail: "You have no saved projection for that ticker." });
    state.projections = state.projections.filter((p) => p !== projection);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get("/api/auth/me", async ({ request }) => {
    count(request);
    if (state.meDelay) await delay(state.meDelay);
    if (!state.session) return unauthorized();
    return HttpResponse.json({ id: state.session.id, email: state.session.email });
  }),

  http.post("/api/auth/register", async ({ request }) => {
    count(request);
    const { email, password } = (await request.json()) as { email: string; password: string };
    const errors: Record<string, string[]> = {};
    if (password.length < 8) errors.password = ["Passwords must be at least 8 characters."];
    if (state.users.some((u) => u.email === email)) errors.email = [`Email '${email}' is already taken.`];
    if (Object.keys(errors).length > 0) return problem(400, "One or more validation errors occurred.", { errors });
    const user = { id: crypto.randomUUID(), email, password };
    state.users.push(user);
    state.session = user;
    return HttpResponse.json({ id: user.id, email: user.email }, { status: 201 });
  }),

  http.post("/api/auth/login", async ({ request }) => {
    count(request);
    const { email, password } = (await request.json()) as { email: string; password: string };
    const user = state.users.find((u) => u.email === email && u.password === password);
    if (!user) return problem(401, "Invalid credentials.");
    state.session = user;
    return HttpResponse.json({ id: user.id, email: user.email });
  }),

  http.post("/api/auth/logout", ({ request }) => {
    count(request);
    if (!state.session) return unauthorized();
    state.session = null;
    return new HttpResponse(null, { status: 204 });
  }),
];

export const fakeApi = {
  server: setupServer(...handlers),

  reset() {
    state = freshState();
  },

  /** Registers a user and, unless told otherwise, gives them a live session (an existing cookie). */
  seedUser({ email = "alice@example.com", password = "correct horse battery", signedIn = true } = {}) {
    const user = { id: crypto.randomUUID(), email, password };
    state.users.push(user);
    if (signedIn) state.session = user;
    return user;
  },

  /** The server forgets the session, as when the cookie expires. The SPA is not told. */
  expireSession() {
    state.session = null;
  },

  holdMeResponsesFor(ms: number) {
    state.meDelay = ms;
  },

  holdSaveResponsesFor(ms: number) {
    state.saveDelay = ms;
  },

  holdListResponsesFor(ms: number) {
    state.listDelay = ms;
  },

  holdDeleteResponsesFor(ms: number) {
    state.deleteDelay = ms;
  },

  holdProjectionResponsesFor(ms: number) {
    state.projectionDelay = ms;
  },

  /** The fundamentals source is down: every known ticker's lookup is a 503. */
  failFundamentals(down = true) {
    state.fundamentalsDown = down;
  },

  /** The quote source is down: a lookup is still a 200, with no price and no exit multiple values. */
  failQuote() {
    state.quoteDown = true;
  },

  /**
   * A projection the signed-in user saved earlier: AAPL's seeded scenarios with these changes to
   * each, under another company if given, and only those named in `only` if given.
   */
  seedProjection({
    updatedAt = "2026-09-12T10:00:00Z",
    company = {},
    only,
    ...changes
  }: Partial<SavedScenario> & { updatedAt?: string; company?: Partial<Company>; only?: ScenarioName[] } = {}) {
    if (!state.session) throw new Error("Seed a signed-in user first.");
    const { ticker, companyName, cik, scenarios } = { ...aapl(), ...company };
    state.projections.push({
      userId: state.session.id,
      ticker,
      companyName,
      cik,
      createdAt: updatedAt,
      updatedAt,
      scenarios: scenarios
        .filter((s) => !only || only.includes(s.name))
        .map((s) => ({ ...s, exitMultiple: { kind: "pe", value: 20 }, ...changes })),
    });
  },

  /** The list route answers 503, as when the database cannot be reached. */
  failProjectionList() {
    state.listDown = true;
  },

  /** The delete route answers 503, as when the database cannot be reached. */
  failProjectionDelete() {
    state.deleteDown = true;
  },

  /** The route for one saved projection answers 503, as when the database cannot be reached. */
  failProjectionFetch() {
    state.projectionDown = true;
  },

  /** The projection is gone from the server, as when another tab deleted it. The SPA is not told. */
  forgetProjection(ticker: string) {
    state.projections = state.projections.filter((p) => p.ticker !== normalise(ticker));
  },

  /** Every save answers with these outputs, so a test can tell the server's figures from the preview's. */
  answerSavesWith(outputs: ProjectionOutputs) {
    state.saveOutputs = outputs;
  },

  /** The API has no Claude key: Suggest and Review are off for everyone. */
  aiNotConfigured() {
    state.aiConfigured = false;
  },

  /** The availability read answers 503, as when the database cannot be reached. */
  failAiAvailability() {
    state.aiAvailabilityDown = true;
  },

  /** The signed-in user has already made this many Suggest and Review requests today. */
  useAiRequests(requests: number) {
    state.aiUsed = requests;
  },

  /** Every Suggest and Review request is refused before the model with this status. */
  refuseAi(status: number) {
    state.aiAnswer = { refuse: status };
  },

  /** Every Suggest and Review request fails before any answer arrives, as when the network is down. */
  failAiNetwork() {
    state.aiAnswer = { unreachable: true };
  },

  /** When a refused request's day of requests resets: the 429 says so. */
  aiResetsAt: AI_RESETS_AT,

  /** How many Suggest and Review requests the page has cancelled mid-answer. */
  aiAborted() {
    return state.aiAborted;
  },

  /** Every Suggest and Review request is answered with these events, and nothing else. */
  answerAiWith(events: AiStreamEvent[]) {
    state.aiAnswer = { events };
  },

  /** The next answer is held open: the test sends its events and ends it. */
  holdAiAnswer() {
    const held = heldAnswer();
    state.aiAnswer = { held };
    return { send: held.send, end: held.end, reset: held.reset };
  },

  aiProposal,

  /** The bodies of every Suggest and Review request, oldest first. */
  aiRequests() {
    return state.aiRequests;
  },

  /** The bodies of every create and replace so far, oldest first. */
  saves() {
    return state.saves;
  },

  /** How many times the SPA has called an endpoint, e.g. `"GET /api/auth/me"`. */
  requestCount(endpoint: string) {
    return state.requests[endpoint] ?? 0;
  },
};
