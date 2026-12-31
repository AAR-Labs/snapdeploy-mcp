// First test file of @snapdeploy/mcp (0.1.3; E3-05 and P5A DL-24 of the trial release).
// Runs on the compiled output with Node's own runner: `npm test` (= tsc && node --test dist/connector.test.js).
// Kept out of the npm package by the "!dist/*.test.js" entry in package.json "files".
// No network: every API call goes to the FakeApi below. The response bodies copy the platform's
// bodies on branch trial/int-web (file names in the comments).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "./api.js";
import { VERSION } from "./config.js";
import { apiErrorToText, endDateText, trialLine } from "./format.js";
import { registerTools } from "./tools.js";

const BASE = "https://snapdeploy.dev";

/** Words no refusal text of 0.1.3 may contain. */
const NEVER = [/fix the code/i, /deploy-limit unit/i, /5 deploys/i, /entitlement/i, /5-per-12h/i, /per rolling 12h/i];

function assertNone(text: string, patterns: RegExp[] = NEVER): void {
  for (const p of patterns) assert.doesNotMatch(text, p);
}

/** Records every call; a route maps "METHOD path" to a body, an ApiError to throw, or a function of the body. */
class FakeApi {
  calls: string[] = [];
  clientName = "test";
  constructor(private routes: Record<string, any>) {}
  get baseUrl(): string {
    return BASE;
  }
  absolute(p: string): string {
    if (!p) return BASE;
    return /^https?:/i.test(p) ? p : BASE + p;
  }
  private answer(method: string, path: string, body?: unknown): any {
    const key = `${method} ${path}`;
    this.calls.push(key);
    if (!(key in this.routes)) throw new ApiError(404, { message: "not in fake" }, path);
    const r = this.routes[key];
    if (r instanceof ApiError) throw r;
    return typeof r === "function" ? r(body) : r;
  }
  async get(path: string): Promise<any> {
    return this.answer("GET", path);
  }
  async post(path: string, body?: unknown): Promise<any> {
    return this.answer("POST", path, body);
  }
  async put(path: string, body?: unknown): Promise<any> {
    return this.answer("PUT", path, body);
  }
}

type Registered = { description: string; handler: (args: any) => Promise<{ content: Array<{ text: string }> }> };

function toolsWith(api: FakeApi): Map<string, Registered> {
  const tools = new Map<string, Registered>();
  const server = {
    registerTool(name: string, meta: { description: string }, handler: Registered["handler"]) {
      tools.set(name, { description: meta.description, handler });
    },
  };
  registerTools(server as any, api as any, { apiKey: "test", baseUrl: BASE, readOnly: false });
  return tools;
}

async function call(tools: Map<string, Registered>, name: string, args: any = {}): Promise<string> {
  const t = tools.get(name);
  assert.ok(t, `tool ${name} is registered`);
  const res = await t.handler(args);
  return res.content[0].text;
}

/** Runs a handler that sleeps between polls: the mocked setTimeout is ticked until the promise settles. */
async function drive(t: any, p: Promise<string>): Promise<string> {
  let settled = false;
  p.then(
    () => (settled = true),
    () => (settled = true)
  );
  for (let i = 0; i < 500 && !settled; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(10_000);
  }
  return p;
}

// ── Server bodies (trial/int-web) ───────────────────────────────────────────────────────────────

// TrialMessages.ownerMessage() / ownerMessageExisting()
const OWNER_NEW =
  "Your free trial has ended, so this app can no longer start, wake or deploy. Keep it running with Always-On, or run it for 24 hours with a Sprint Pack.";
const OWNER_EXISTING =
  "The free plan has ended, so this app can no longer start, wake or deploy. Keep it running with Always-On, or run it for 24 hours with a Sprint Pack.";
// DeployCapService.capBlockMessage(50, "2h 10m")
const CEILING =
  "Not started: this account has started 50 deploys in the last 12 hours, which is the most one account can start in that time. The next deploy can start in 2h 10m. Running apps are not affected.";

// GitHubRepositoryController.trialBuildRefusal (manual deploy and link, E3 PC-1)
const TRIAL_ENDED_GITHUB = {
  error: "TRIAL_ENDED",
  reason: "TRIAL_ENDED",
  message: OWNER_NEW,
  actionUrl: "/billing?ao_tier=HOBBY",
  actionText: "Get Always-On",
  title: "Trial ended",
};
// MobileContainerController.startGateError, account opened before R (no title on this route)
const TRIAL_ENDED_PHONE_EXISTING = {
  error: true,
  reason: "TRIAL_ENDED",
  message: OWNER_EXISTING,
  actionUrl: "/billing?ao_tier=HOBBY",
  actionText: "Get Always-On",
};
// GlobalExceptionHandler + SubscriptionRequiredException("DEPLOY_CAP_REACHED", …) (first start at the ceiling)
const CAP_402 = {
  error: true,
  reason: "DEPLOY_CAP_REACHED",
  message: CEILING,
  actionUrl: "/deployments",
  actionText: "View deployments",
};
// MobileContainerController restart at the ceiling (T21, DL-17: no action keys)
const CAP_429_PHONE = { error: true, reason: "DEPLOY_CAP_REACHED", message: CEILING };
// GitHubRepositoryController manual deploy at the ceiling
const CAP_429_GITHUB = {
  error: "DEPLOY_CAP_REACHED",
  message: CEILING,
  remaining: 0,
  limit: 50,
  resetAt: "2027-02-14T02:40:00Z",
  timeUntilReset: "2h 10m",
};
// GitHubRepositoryController.trialBuildRefusal, over-hours branch
const HOURS_402 = {
  error: "FREE_HOURS_EXHAUSTED",
  reason: "FREE_HOURS_EXHAUSTED",
  message: "You've used all your free hours. Keep your app running with Always-On, or get a Sprint Pack for 24 hours.",
  actionUrl: "/billing?ao_tier=HOBBY",
  actionText: "Get Always-On",
};
// GlobalExceptionHandler + SubscriptionRequiredException("SIZE_REQUIRES_ALWAYS_ON:STARTER")
const SIZE_402 = {
  error: true,
  reason: "SIZE_REQUIRES_ALWAYS_ON:STARTER",
  message:
    "Medium and Large containers run on an Always-On subscription (only Small is free with auto-sleep). Subscribe to deploy or resume this container.",
  actionUrl: "/billing?ao_tier=STARTER",
  actionText: "Get Always-On",
};
// JwtAuthenticationEntryPoint
const UNAUTHORIZED_401 = {
  status: 401,
  error: "Unauthorized",
  message: "Full authentication is required to access this resource",
  path: "/api/mobile/bootstrap",
};

const api = new FakeApi({});
const text = (status: number, body: any, path = "/api/mobile/containers/c1/start") =>
  apiErrorToText(new ApiError(status, body, path), api as any);

// ── E3-05 (1): apiErrorToText ───────────────────────────────────────────────────────────────────

test("402 TRIAL_ENDED (new account): own header, server message and link relayed, not started, no retry", () => {
  const t = text(402, TRIAL_ENDED_GITHUB, "/api/mobile/github/link/l1/deploy");
  assert.match(t, /^TRIAL ENDED \(402\), not started: this account's free trial is over/);
  assert.ok(t.includes(`SnapDeploy says: ${OWNER_NEW}`));
  assert.ok(t.includes("→ Get Always-On: https://snapdeploy.dev/billing?ao_tier=HOBBY"));
  assert.match(t, /Do NOT retry/);
  assert.doesNotMatch(t, /PAYMENT REQUIRED/);
  assertNone(t);
});

test("402 TRIAL_ENDED (account opened before R): the header follows the server's 'free plan' words", () => {
  const t = text(402, TRIAL_ENDED_PHONE_EXISTING);
  assert.match(t, /^FREE PLAN ENDED \(402\), not started: this account's free plan is over/);
  assert.doesNotMatch(t, /free trial/i);
  assert.ok(t.includes(`SnapDeploy says: ${OWNER_EXISTING}`));
  assert.ok(t.includes("→ Get Always-On: https://snapdeploy.dev/billing?ao_tier=HOBBY"));
  assertNone(t);
});

test("402 TRIAL_ENDED with a spare Always-On still offers assign_always_on", () => {
  const t = text(402, { ...TRIAL_ENDED_GITHUB, spareSubscriptionId: "sub-1" });
  assert.match(t, /assign_always_on/);
  assert.match(t, /sub-1/);
});

test("402 DEPLOY_CAP_REACHED: not a payment matter, server sentence and link relayed, no retry", () => {
  const t = text(402, CAP_402);
  assert.match(t, /^DEPLOY NOT STARTED \(402\): this account started an unusually high number of deploys in 12 hours; this is not a payment matter/);
  assert.ok(t.includes(`SnapDeploy says: ${CEILING}`));
  assert.ok(t.includes("→ View deployments: https://snapdeploy.dev/deployments"));
  assert.match(t, /Do NOT retry — tell the user and stop\./);
  assert.doesNotMatch(t, /PAYMENT REQUIRED|Sprint|until the action above/);
  assertNone(t);
});

test("429 DEPLOY_CAP_REACHED without action keys (phone restart): neutral header, no link, no '5 deploys'", () => {
  const t = text(429, CAP_429_PHONE, "/api/mobile/containers/c1/restart");
  assert.match(t, /^DEPLOY NOT STARTED \(429\) — this account started an unusually high number of deploys in 12 hours\./);
  assert.ok(t.includes(`SnapDeploy says: ${CEILING}`));
  assert.doesNotMatch(t, /→/);
  assert.doesNotMatch(t, /Sprint|Always-On|LIMIT REACHED/);
  assert.match(t, /Do NOT retry — tell the user and stop\./);
  assertNone(t);
});

test("429 DEPLOY_CAP_REACHED from the GitHub deploy route (error key only) gets the same text (DL-24)", () => {
  const t = text(429, CAP_429_GITHUB, "/api/mobile/github/link/l1/deploy");
  assert.match(t, /^DEPLOY NOT STARTED \(429\)/);
  assert.doesNotMatch(t, /\b50\b.*per|Sprint/);
  assertNone(t);
});

test("other 429s keep the rate-limit text", () => {
  assert.match(text(429, { message: "Too many requests" }), /^RATE LIMITED \(429\)/);
});

// ── D1 (30 Dec 2026): the platform's per-network budget for new unpaid accounts ─────────────────

// NetworkBudgetExceededException.message(DEPLOYS, 100, "5h 10m") — W-N-011, founder-approved 30 Dec
const NETWORK_SENTENCE =
  "Not started: new accounts on your network have started 100 deploys in the last 24 hours, which is the most new accounts on one network can start in that time. The next deploy can start in 5h 10m. Running apps are not affected, and accounts with Always-On are not counted. If you are a team or a class, email contact@snapdeploy.dev and we'll help you get started.";
// NetworkBudgetExceededException.deployBody() — the deploy_image route (ArtifactController) and the other deploy routes
const NETWORK_429 = {
  error: "NETWORK_BUDGET_REACHED",
  message: NETWORK_SENTENCE,
  remaining: 0,
  limit: 100,
  resetAt: "2027-02-14T02:40:00Z",
  timeUntilReset: "5h 10m",
  budget: "network",
};
// GlobalExceptionHandler + SubscriptionRequiredException("NETWORK_BUDGET_REACHED", …) — the first start of a never-deployed app
const NETWORK_402 = {
  error: true,
  reason: "NETWORK_BUDGET_REACHED",
  message: NETWORK_SENTENCE,
  actionUrl: "/deployments",
  actionText: "View deployments",
};
// W-N-012, exactly as approved; only the number in the brackets follows the status
const W_N_012 = (status: number) =>
  `NOT STARTED (${status}): new accounts on this network have reached their 24-hour limit for new apps or deploys. This is an automatic abuse limit, not a payment matter. Do NOT retry: tell the user the time below and stop.`;

test("429 NETWORK_BUDGET_REACHED: the W-N-012 header, then the server's sentence with the time; no rate-limit text", () => {
  const t = text(429, NETWORK_429, "/api/mobile/deploy/image");
  assert.deepEqual(t.split("\n"), [W_N_012(429), `SnapDeploy says: ${NETWORK_SENTENCE}`]);
  assert.doesNotMatch(t, /RATE LIMITED|60 seconds|12 hours|DEPLOY NOT STARTED/);
  assertNone(t);
});

test("402 NETWORK_BUDGET_REACHED: the same header with 402, the sentence and the link; never PAYMENT REQUIRED", () => {
  const t = text(402, NETWORK_402);
  assert.deepEqual(t.split("\n"), [
    W_N_012(402),
    `SnapDeploy says: ${NETWORK_SENTENCE}`,
    "→ View deployments: https://snapdeploy.dev/deployments",
  ]);
  assert.doesNotMatch(t, /PAYMENT REQUIRED|plan limit|until the action above|12 hours/);
  assertNone(t);
});

// MobileContainerController start / wake (R16 DS-1): NetworkBudgetExceededException.phoneBody(sentence)
const NETWORK_409_PHONE = { error: NETWORK_SENTENCE, reason: "NETWORK_BUDGET_REACHED", message: NETWORK_SENTENCE, budget: "network" };

test("409 NETWORK_BUDGET_REACHED (start_container / wake_container): the W-N-012 header with 409, then the sentence", () => {
  for (const path of ["/api/mobile/containers/c1/start", "/api/mobile/containers/c1/wake"]) {
    const t = text(409, NETWORK_409_PHONE, path);
    assert.deepEqual(t.split("\n"), [W_N_012(409), `SnapDeploy says: ${NETWORK_SENTENCE}`]);
    assert.doesNotMatch(t, /CONFLICT|get_status|BUSY|REFUSED/);
    assertNone(t);
  }
});

test("other 409s keep their texts", () => {
  assert.match(text(409, { error: "Container is busy", reason: "CONTAINER_CREATING" }), /^BUSY \(409, CONTAINER_CREATING\)/);
  assert.match(text(409, { error: "Name taken" }), /^CONFLICT \(409\): Name taken\. Check get_status before retrying\.$/);
});

test("the per-account ceiling keeps its own header: DEPLOY_CAP_REACHED is never read as the network budget", () => {
  assert.doesNotMatch(text(429, CAP_429_PHONE), /new accounts on this network/);
  assert.doesNotMatch(text(402, CAP_402), /new accounts on this network/);
});

test("402 FREE_HOURS_EXHAUSTED and SIZE_REQUIRES_ALWAYS_ON: server message and link relayed, no retry", () => {
  const hours = text(402, HOURS_402);
  assert.ok(hours.includes(`SnapDeploy says: ${HOURS_402.message}`));
  assert.ok(hours.includes("→ Get Always-On: https://snapdeploy.dev/billing?ao_tier=HOBBY"));
  assert.match(hours, /Do NOT retry/);
  assertNone(hours);
  const size = text(402, SIZE_402);
  assert.ok(size.includes(`SnapDeploy says: ${SIZE_402.message}`));
  assert.ok(size.includes("→ Get Always-On: https://snapdeploy.dev/billing?ao_tier=STARTER"));
  assert.match(size, /Do NOT retry/);
  assertNone(size);
});

test("401 with a server message: new text plus the message relayed", () => {
  const t = text(401, UNAUTHORIZED_401, "/api/mobile/bootstrap");
  assert.match(t, /^UNAUTHORIZED \(401\): the SNAPDEPLOY_API_KEY is missing, wrong, expired or revoked\./);
  assert.match(t, /revoked automatically after 3 days/);
  assert.ok(t.includes("https://snapdeploy.dev/api-keys"));
  assert.match(t, /Do not retry\./);
  assert.ok(t.includes(`SnapDeploy says: ${UNAUTHORIZED_401.message}`));
});

test("401 without a message (empty body): the text alone, nothing invented", () => {
  for (const body of [null, {}, { message: "" }]) {
    const t = text(401, body, "/api/mobile/bootstrap");
    assert.match(t, /^UNAUTHORIZED \(401\)/);
    assert.doesNotMatch(t, /SnapDeploy says/);
  }
});

// ── trial block (E3 A8) ─────────────────────────────────────────────────────────────────────────

test("endDateText prints the platform's form (TrialMessages.endDateText)", () => {
  assert.equal(endDateText("2027-02-14T00:30:00Z"), "14 Feb 2027 at 00:30 UTC");
  assert.equal(endDateText("2027-03-05T09:05:00.123Z"), "5 Mar 2027 at 09:05 UTC");
  assert.equal(endDateText(null), "");
  assert.equal(endDateText("not a date"), "");
});

test("trialLine: one line per state; nothing for NONE, no block, or a hidden date", () => {
  const END = "2027-02-14T00:30:00Z";
  assert.equal(
    trialLine({ state: "ACTIVE", cohort: "NEW", endsAt: END, daysLeft: 21, trialDays: 30, canExtendWithGitHub: false }),
    "Trial: ends 14 Feb 2027 at 00:30 UTC (21 days left)."
  );
  assert.equal(
    trialLine({ state: "ENDING_SOON", cohort: "NEW", endsAt: END, daysLeft: 1, trialDays: 7, canExtendWithGitHub: true }),
    "Trial: ends 14 Feb 2027 at 00:30 UTC (1 day left). Connecting a GitHub account at least 30 days old extends it to 30 days."
  );
  assert.equal(
    trialLine({ state: "NOTICE", cohort: "EXISTING", endsAt: END, daysLeft: 30 }),
    "The free plan of this account ends on 14 Feb 2027 at 00:30 UTC; from then apps without Always-On do not start, wake or deploy."
  );
  assert.equal(
    trialLine({ state: "ENDED", cohort: "NEW", endsAt: END, daysLeft: null }),
    "Trial ended on 14 Feb 2027 at 00:30 UTC: apps without Always-On answer 402 TRIAL_ENDED."
  );
  assert.equal(
    trialLine({ state: "ENDED", cohort: "EXISTING", endsAt: END, daysLeft: null }),
    "Free plan ended on 14 Feb 2027 at 00:30 UTC: apps without Always-On answer 402 TRIAL_ENDED."
  );
  // TrialBannerData.sharedKeys hides an EXISTING account's date before the cohort run (E1 PC4).
  assert.equal(trialLine({ state: "NOTICE", cohort: "EXISTING", endsAt: null, daysLeft: null }), "");
  // Before R (release date empty) the server sends state NONE.
  assert.equal(trialLine({ state: "NONE", cohort: null, endsAt: null }), "");
  assert.equal(trialLine(undefined), "");
});

// ── E3-05 (3) and DL-24: no "entitlement" or deploy-limit line from list_apps / check_quota ──────

function bootstrap(deployCap: any, extra: any = {}) {
  return {
    user: { plan: "FREE" },
    containers: [{ containerId: "c1", name: "app", status: "STOPPED", alwaysOn: false }],
    deployCap,
    usage: { hoursUsed: 12, hoursLimit: 100, remainingHours: 88, message: "12 of 100 free hours used this month" },
    ...extra,
  };
}

// {capped:false, remaining:-1, dailyLimit:0} = P5A's "not limited" constants (M13);
// {capped:true, remaining:48, dailyLimit:50} = trial/int-web's bootstrap today (the hidden ceiling).
const CAPS = [
  { capped: false, remaining: -1, dailyLimit: 0 },
  { capped: true, remaining: 48, dailyLimit: 50 },
];

for (const cap of CAPS) {
  test(`list_apps and check_quota show no deploy limit and no entitlement (deployCap ${JSON.stringify(cap)})`, async () => {
    const fake = new FakeApi({
      "GET /api/mobile/bootstrap": bootstrap(cap),
      "GET /api/mobile/deploy-cap": { ...cap, timeUntilReset: "" },
      "GET /api/mobile/services/always-on/unassigned": { subscriptions: [] },
    });
    const tools = toolsWith(fake);
    const list = await call(tools, "list_apps");
    const quota = await call(tools, "check_quota");
    for (const out of [list, quota]) {
      assertNone(out);
      assert.doesNotMatch(out, /deploy limit|deployLimit|of 50 left|Sprint/i);
    }
    assert.match(quota, /^Plan: FREE plan$/m);
    assert.ok(!fake.calls.includes("GET /api/mobile/deploy-cap"), "check_quota no longer reads /deploy-cap");
  });
}

test("check_quota and list_apps print the trial line from the bootstrap's trial block", async () => {
  const fake = new FakeApi({
    "GET /api/mobile/bootstrap": bootstrap(CAPS[0], {
      trial: { state: "ACTIVE", cohort: "NEW", endsAt: "2027-02-14T00:30:00Z", daysLeft: 21, trialDays: 30, canExtendWithGitHub: false },
    }),
    "GET /api/mobile/services/always-on/unassigned": { subscriptions: [] },
  });
  const tools = toolsWith(fake);
  assert.match(await call(tools, "check_quota"), /^Trial: ends 14 Feb 2027 at 00:30 UTC \(21 days left\)\.$/m);
  const list = JSON.parse(await call(tools, "list_apps"));
  assert.equal(list.trial, "Trial: ends 14 Feb 2027 at 00:30 UTC (21 days left).");
});

test("check_quota: no trial block, or state NONE, adds no trial line; hoursLimit -1 claims nothing paid", async () => {
  const fake = new FakeApi({
    "GET /api/mobile/bootstrap": bootstrap(CAPS[0], {
      trial: { state: "NONE" },
      usage: { hoursUsed: 0, hoursLimit: -1, remainingHours: -1, message: "" },
    }),
    "GET /api/mobile/services/always-on/unassigned": { subscriptions: [] },
  });
  const tools = toolsWith(fake);
  const quota = await call(tools, "check_quota");
  assert.doesNotMatch(quota, /Trial|trial ended|ends on/);
  assert.match(quota, /^Free-hours cap: none for this account\.$/m);
  assertNone(quota);
  const list = JSON.parse(await call(tools, "list_apps"));
  assert.equal("trial" in list, false);
});

test("no tool description names a deploy limit, a deploy unit or an entitlement", () => {
  const tools = toolsWith(new FakeApi({}));
  assert.ok(tools.size >= 16);
  for (const [name, t] of tools) {
    assert.doesNotMatch(t.description, /deploy limit|deploy-limit|5 deploys|per rolling|12h|entitlement|lifts the|free-plan/i, name);
  }
});

// ── E3-05 (2): the deploy tool's FAILED branch ──────────────────────────────────────────────────

function deployRoutes(deployment: any, cap: any = CAPS[0]) {
  return {
    "GET /api/mobile/bootstrap": bootstrap(cap),
    "GET /api/mobile/github/status": { connected: true },
    "GET /api/mobile/github/link/container/c1": { repoLinkId: "l1" },
    "POST /api/mobile/github/link/l1/deploy": { status: "triggered", deploymentId: "d1" },
    "GET /api/mobile/deployments/d1": deployment,
    "GET /api/mobile/containers/c1": { url: "https://app.example.test" },
  };
}

// The row texts: GitHubBuildService (trialPushRefused, saveSizeLockRefusal, the WebSocket block, the cap rows).
const REFUSAL_ROWS: Array<[string, string]> = [
  ["TRIAL_ENDED", OWNER_NEW],
  ["FREE_HOURS_EXHAUSTED", HOURS_402.message],
  ["SIZE_REQUIRES_ALWAYS_ON", SIZE_402.message],
  [
    "WEBSOCKET_REQUIRES_ALWAYS_ON",
    "This app uses WebSockets (real-time). WebSocket connections only stay up on an Always-On container, so it cannot run on the free tier. Set up Always-On for this container and deploy again.",
  ],
  ["DEPLOY_CAP_REACHED", CEILING],
  // GitHubBuildService.networkBudgetRefused (D1): the push and manual-build row
  ["NETWORK_BUDGET_REACHED", NETWORK_SENTENCE],
];

for (const [code, message] of REFUSAL_ROWS) {
  test(`deploy: a FAILED row with errorCode ${code} says not started, relay, do not retry`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = new FakeApi(deployRoutes({ deploymentId: "d1", status: "FAILED", errorCode: code, errorMessage: message, buildLogsTail: "" }));
    const out = await drive(t, call(toolsWith(fake), "deploy", { repo: "owner/app" }));
    assert.ok(out.includes(`Error code: ${code}`));
    assert.ok(out.includes(`This build was not started: ${message}. Relay this to the user; do not retry.`));
    assert.doesNotMatch(out, /You can fix the code|deploy again; read the build log/);
    assertNone(out.replace(message, ""));
    assert.ok(!fake.calls.includes("GET /api/mobile/deploy-cap"));
  });
}

test("deploy: an ordinary failed build points at the code and the log, with no deploy-limit unit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = new FakeApi(
    deployRoutes({ deploymentId: "d1", status: "FAILED", errorCode: "BUILD_FAILED", errorMessage: "npm ERR! missing script: build", buildLogsTail: "line 1\nline 2" })
  );
  const out = await drive(t, call(toolsWith(fake), "deploy", { repo: "owner/app" }));
  assert.match(out, /You can fix the code and deploy again; read the build log tail first\./);
  assert.match(out, /Build log tail:\nline 1\nline 2/);
  assert.doesNotMatch(out, /deploy-limit|Deploy limit|not started/i);
});

test("deploy: a completed build has no deploy-limit line and a cohort-neutral sleep note", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = new FakeApi(deployRoutes({ deploymentId: "d1", status: "COMPLETED" }, CAPS[1]));
  const out = await drive(t, call(toolsWith(fake), "deploy", { repo: "owner/app" }));
  assert.match(out, /^Deployed\. Live at: https:\/\/app\.example\.test$/m);
  assert.match(out, /^Note: without Always-On the container sleeps after ~15 minutes idle/m);
  assert.doesNotMatch(out, /Deploy limit|Free plan note|of 50 left/);
  assertNone(out);
});

test("deploy at the hidden ceiling (bootstrap capped, 0 left): neutral refusal, no number, no offer, no call made", async () => {
  const fake = new FakeApi(deployRoutes({}, { capped: true, remaining: 0, dailyLimit: 50 }));
  const out = await call(toolsWith(fake), "deploy", { repo: "owner/app" });
  assert.equal(
    out,
    "Not deploying: this account has started the most deploys one account can start in 12 hours. Running apps are not affected. Tell the user and stop; do not retry now."
  );
  assert.doesNotMatch(out, /50|Sprint|Always-On|limit/i);
  assert.deepEqual(fake.calls, ["GET /api/mobile/bootstrap"]);
});

// ── version, server instructions, README ────────────────────────────────────────────────────────

test("the version comes from package.json, and no fixed 0.1.1 is left in the entry point", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(VERSION, pkg.version);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  const index = readFileSync(new URL("./index.js", import.meta.url), "utf8");
  assert.doesNotMatch(index, /0\.1\.1/);
  assert.match(index, /version: VERSION/);
});

test("server instructions: deploy_image exists, and 402 TRIAL_ENDED is explained", () => {
  const index = readFileSync(new URL("./index.js", import.meta.url), "utf8");
  assert.doesNotMatch(index, /no prebuilt-image tool/);
  assert.match(index, /deploy_image uploads a local `docker save` file; there is no tool for a public image by name\./);
  assert.match(index, /402 TRIAL_ENDED means the account's free trial or free plan has ended\./);
});

test("README (the npm page): token sentence, TRIAL_ENDED line, no 'no image tool'", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.ok(
    readme.includes(
      "A deploy or manage token is revoked automatically after 3 days if the account has not deployed an app by then. You can create a new one at any time."
    )
  );
  assert.ok(readme.includes("apps without Always-On answer 402 `TRIAL_ENDED` to start, wake and deploy."));
  assert.doesNotMatch(readme, /there is no image tool|5 deploys|deploy limit/i);
});
