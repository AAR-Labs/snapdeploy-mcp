import { ApiError, SnapDeployApi } from "./api.js";

/** The platform's refusal code for its per-network budget of new apps and deploys for new unpaid accounts (D1). */
export const NETWORK_BUDGET_REACHED = "NETWORK_BUDGET_REACHED";

/** W-N-012 (founder-approved 30 Dec 2026); the number in the brackets is the status the platform answered with. */
export function networkBudgetHeader(status: number): string {
  return (
    `NOT STARTED (${status}): new accounts on this network have reached their 24-hour limit for new apps or deploys. ` +
    "This is an automatic abuse limit, not a payment matter. Do NOT retry: tell the user the time below and stop."
  );
}

/** Turn a platform error into text the assistant can act on. The 402/429
 *  bodies are product moments, not bugs: relay the platform's own message,
 *  action link and CTA verbatim, and tell the assistant NOT to retry. */
export function apiErrorToText(err: unknown, api: SnapDeployApi): string {
  if (!(err instanceof ApiError)) {
    return `Request failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  const b = err.body ?? {};
  const msg = b.message || b.error || "";

  if (err.status === 402) {
    // Some 402 bodies carry redirectUrl instead of actionUrl (add-on create).
    const url = b.actionUrl ?? b.redirectUrl;
    const cta = b.actionText ?? "Purchase";
    const reason = String(b.reason ?? b.error ?? "");
    // D1 (30 Dec 2026): the network budget's refusal at a first start (W-N-012), never the payment header.
    if (reason === NETWORK_BUDGET_REACHED) {
      return [networkBudgetHeader(402), msg && `SnapDeploy says: ${msg}`, url && `→ ${cta}: ${api.absolute(url)}`]
        .filter(Boolean)
        .join("\n");
    }
    // 0.1.3: the trial's end and the hidden deploy ceiling get their own header. Accounts opened
    // before the trial read "free plan" in the server's own title/message, so the header follows it.
    const freePlan = /free plan/i.test(`${b.title ?? ""} ${msg}`);
    const head =
      reason === "TRIAL_ENDED"
        ? freePlan
          ? "FREE PLAN ENDED (402), not started: this account's free plan is over, so this app does not start, wake or deploy until it has Always-On or a Sprint Pack."
          : "TRIAL ENDED (402), not started: this account's free trial is over, so this app does not start, wake or deploy until it has Always-On or a Sprint Pack."
        : reason === "DEPLOY_CAP_REACHED"
          ? "DEPLOY NOT STARTED (402): this account started an unusually high number of deploys in 12 hours; this is not a payment matter, wait and try later."
          : "PAYMENT REQUIRED (402) — this is a plan limit working as designed, not a bug.";
    const lines = [
      head,
      msg && `SnapDeploy says: ${msg}`,
      url && `→ ${cta}: ${api.absolute(url)}`,
    ];
    if (reason === "DEPLOY_CAP_REACHED") {
      lines.push("Do NOT retry — tell the user and stop.");
      return lines.filter(Boolean).join("\n");
    }
    if (b.spareSubscriptionId) {
      lines.push(
        `The account already has an UNASSIGNED Always-On subscription that fits this container ` +
          `(subscriptionId: ${b.spareSubscriptionId}). Ask the user to confirm, then call ` +
          `assign_always_on with that subscriptionId and the containerId — it attaches and starts the container.`
      );
    }
    lines.push(
      "Do NOT retry this call and do NOT try to work around it — the same block will answer until the action above is taken. Relay the message and link to the user."
    );
    return lines.filter(Boolean).join("\n");
  }

  if (err.status === 429) {
    // D1 (30 Dec 2026): the network budget's refusal (W-N-012), never the 60-second rate-limit text.
    if (b.error === NETWORK_BUDGET_REACHED || b.reason === NETWORK_BUDGET_REACHED) {
      return [
        networkBudgetHeader(429),
        msg && msg !== NETWORK_BUDGET_REACHED && `SnapDeploy says: ${msg}`,
        b.actionText && b.actionUrl && `→ ${b.actionText}: ${api.absolute(b.actionUrl)}`,
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (b.error === "DEPLOY_CAP_REACHED" || b.reason === "DEPLOY_CAP_REACHED") {
      return [
        "DEPLOY NOT STARTED (429) — this account started an unusually high number of deploys in 12 hours.",
        msg && `SnapDeploy says: ${msg}`,
        b.actionText && b.actionUrl && `→ ${b.actionText}: ${api.absolute(b.actionUrl)}`,
        "Do NOT retry — tell the user and stop.",
      ]
        .filter(Boolean)
        .join("\n");
    }
    return "RATE LIMITED (429). Wait at least 60 seconds before the next call; do not tight-loop.";
  }

  if (err.status === 403 && b.error === "INSUFFICIENT_SCOPE") {
    const need = b.requiredScope ?? "a higher";
    return (
      `REFUSED (403): this token does not have the '${need}' scope needed for that action. ` +
      `Tell the user to create a token with the '${need}' scope on the API Keys page (scopes nest: read ⊂ deploy ⊂ manage) ` +
      `and update the connector's SNAPDEPLOY_API_KEY. Do not retry with this token.`
    );
  }

  if (err.status === 403 && (b.error === "INTERACTIVE_SESSION_REQUIRED" || /interactive/i.test(msg))) {
    return (
      "REFUSED (403): this action is deliberately impossible for API keys and agents. " +
      "Deleting things, changing the password and cancelling subscriptions require a person " +
      "signed in to the SnapDeploy web or mobile app. Do not look for a workaround — tell the user to do it in the UI."
    );
  }

  if (err.status === 401) {
    return [
      "UNAUTHORIZED (401): the SNAPDEPLOY_API_KEY is missing, wrong, expired or revoked. " +
        "A deploy or manage token on an account that has not deployed an app is revoked automatically after 3 days. " +
        `The user creates a new token at ${api.absolute("/api-keys")} and restarts the assistant. Do not retry.`,
      typeof b.message === "string" && b.message && `SnapDeploy says: ${b.message}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  // 14 Oct 2026: the platform's container action guard answers 409 with a reason code.
  // Two families: a live operation (wait, then retry) and a standing state rule (never retry
  // the same call — use the right tool instead).
  if (err.status === 409) {
    const reason = String(b.reason ?? b.errorCode ?? "");
    // D1 (30 Dec 2026): the network budget's refusal on start_container / wake_container (W-N-012, status 409).
    if (reason === NETWORK_BUDGET_REACHED) {
      return [networkBudgetHeader(409), msg && `SnapDeploy says: ${msg}`].filter(Boolean).join("\n");
    }
    const stateRules: Record<string, string> = {
      CONTAINER_NOT_STOPPED:
        "Start and wake work only on a STOPPED container. Check get_status; if it is already RUNNING there is nothing to do; if it is FAILED, use deploy to rebuild it.",
      CONTAINER_NOT_RUNNING:
        "Restart works only on a RUNNING container. Check get_status; use start_container for a stopped one, or deploy to rebuild a FAILED one.",
    };
    if (stateRules[reason]) {
      return [
        `REFUSED (409, ${reason}) — a state rule, not a transient error.`,
        msg && `SnapDeploy says: ${msg}`,
        stateRules[reason],
        "Do NOT retry the same call.",
      ]
        .filter(Boolean)
        .join("\n");
    }
    const busy = ["DEPLOYMENT_IN_PROGRESS", "CONTAINER_CREATING", "CONTAINER_STARTING", "CONTAINER_STOPPING", "CONTAINER_DELETING"];
    if (busy.includes(reason)) {
      const wait = typeof b.retryAfterSeconds === "number" ? b.retryAfterSeconds : 60;
      return [
        `BUSY (409, ${reason}) — the container is mid-operation; this clears by itself.`,
        msg && `SnapDeploy says: ${msg}`,
        `Wait about ${wait} seconds, check get_status / get_deployments, then try again. Do not tight-loop; do not try another action to force it.`,
      ]
        .filter(Boolean)
        .join("\n");
    }
    return `CONFLICT (409): ${msg || "the container is not in a state that allows this action"}. Check get_status before retrying.`;
  }

  const detail = typeof b === "object" ? JSON.stringify(b).slice(0, 800) : String(b);
  return `SnapDeploy API error ${err.status} on ${err.path}: ${msg || detail}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An ISO instant printed the way the platform prints an end ("14 Feb 2027 at 00:30 UTC"); "" when unusable. */
export function endDateText(iso: unknown): string {
  if (typeof iso !== "string" || !iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${hh}:${mm} UTC`;
}

/** One line from the bootstrap's `trial` block; "" when there is nothing to say (no block, state NONE, no date). */
export function trialLine(trial: any): string {
  if (!trial || typeof trial !== "object") return "";
  const end = endDateText(trial.endsAt);
  switch (trial.state) {
    case "ACTIVE":
    case "ENDING_SOON": {
      if (!end) return "";
      const n = trial.daysLeft;
      const left = typeof n === "number" ? ` (${n} ${n === 1 ? "day" : "days"} left)` : "";
      const gitHub =
        trial.canExtendWithGitHub === true
          ? " Connecting a GitHub account at least 30 days old extends it to 30 days."
          : "";
      return `Trial: ends ${end}${left}.${gitHub}`;
    }
    case "NOTICE":
      return end
        ? `The free plan of this account ends on ${end}; from then apps without Always-On do not start, wake or deploy.`
        : "";
    case "ENDED":
      return `${trial.cohort === "EXISTING" ? "Free plan" : "Trial"} ended${end ? ` on ${end}` : ""}: apps without Always-On answer 402 TRIAL_ENDED.`;
    default:
      return "";
  }
}
