// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createInterface, type Interface } from "node:readline";
import { z } from "zod";
import { isAuthErrorCode, type AuthErrorCode, type ReturnWay } from "@omnesis/core";
import { catchSignIn, type SignInCatcher } from "@omnesis/core/sign-in-catcher";
import { catchPlan, DEFAULT_SIGN_IN_PAGE, signInPageStart } from "@omnesis/core/sign-in-return";
import { CliError, EXIT_USER_ERROR } from "@omnesis/cli-shared";
import { parseAuthCodeInput } from "./auth-code-input.js";
import { fetchCredentialsStatus, isSameHostAsCollector } from "./credentials-wizard.js";
import {
  c,
  gatewayFetch,
  gatewayJson,
  buildCliFx,
  GATEWAY_URL,
  linkify,
  withSpinner,
} from "./utils.js";

/**
 * Outcome of a runAuthFlowDetailed call. On success `accountIds` lists every account
 * the sign-in resolved (one sign-in can cover several, such as several Slack
 * workspaces).
 * `missingCredentials` carries the provider's fileKey/name when the auth
 * subprocess refused for lack of user-supplied OAuth credentials — callers
 * can then run the credentials wizard and retry without polluting the CLI
 * with raw error text.
 * `credentialRejected` marks a credential the provider refused, which a caller
 * can ask for again.
 */
export interface AuthFlowOutcome {
  accountIds?: string[];
  missingCredentials?: { fileKey: string; providerName: string };
  credentialRejected?: boolean;
  errorMessage?: string;
}

/** Why a flow resolved no account. */
type AuthFlowFailure = Omit<AuthFlowOutcome, "accountIds">;

/**
 * Optional knobs for a flow run, derived from the source's serialized
 * descriptor and the calling command's context.
 */
export interface AuthFlowOptions {
  /**
   * The descriptor's `acceptsAuthCode` capability: the provider's
   * authFlow consumes externally delivered codes via `receiveCode`. The
   * manual paste prompt is only armed when true — for any other flow a
   * pasted code would be buffered unread and strand it in `completing`.
   */
  acceptsAuthCode?: boolean;
  /**
   * Set when re-authenticating an existing account (`cli reauth`).
   * Forwarded on `POST /admin/auth-flows` so the provider's authFlow
   * receives it as `callbacks.accountId` and can reuse stored
   * per-account parameters.
   */
  accountId?: string;
  /**
   * Fields the user pasted for a `perAccount` credentials spec. Forwarded on
   * `POST /admin/auth-flows` so the provider probes with them and stores them
   * under the account it resolves — nothing is written before that succeeds.
   */
  credentials?: Record<string, string>;
  /**
   * Whether there is a terminal to type an answer on. Defaults to whether
   * stdin and stdout are both terminals. Without one, a step that asks for a
   * typed answer ends the flow with a refusal instead of a prompt nobody sees.
   */
  interactive?: boolean;
}

/**
 * Wait on this computer for the browser to come back from the sign-in at
 * `url`. Null when its redirect does not land on this computer, or when
 * something here already listens there: usually the collector itself.
 */
async function listenForReturn(url: string): Promise<SignInCatcher | null> {
  const plan = catchPlan(url);
  if (!plan) return null;
  return catchSignIn(plan, {
    done: { title: "Signed in", text: "You can close this tab and go back to the terminal." },
    refused: { title: "Nothing was connected", text: "Go back to the terminal to try again." },
  });
}

/**
 * Whether a redirect to `localhost` cannot be caught here because another
 * program holds its address. The collector itself holds it on its own computer,
 * and then the sign-in ends there without any help.
 */
async function returnIsBlocked(
  deviceId: string,
  challenge: Record<string, unknown>,
  listen: (url: string) => Promise<boolean>,
): Promise<boolean> {
  if (challenge.kind !== "redirect" || challenge.via !== "loopback") return false;
  if (browserIsElsewhere() || (await listen(String(challenge.url ?? "")))) return false;
  try {
    return !isSameHostAsCollector((await fetchCredentialsStatus(deviceId)).hostname);
  } catch {
    return false;
  }
}

/** Long enough for a gateway to restart; the provider gives the code only once. */
const RETURN_POST_ATTEMPTS = 60;
const RETURN_POST_DELAY_MS = 1_000;

/**
 * The refusal for a sign-in step that needs a typed answer, in a run with no
 * terminal. The step's own title says what it asks for.
 */
export function typedAnswerRefusal(title: string): string {
  const what = title ? `"${title}"` : "an answer typed during sign-in";
  return (
    `${c.red}This sign-in asks for ${what}, and this run has no terminal to type it on.${c.reset}\n` +
    "Run the command on a terminal, or add the source from the portal."
  );
}

function assertNever(x: never): never {
  throw new Error(`Unhandled auth error code: ${String(x)}`);
}

/**
 * Decode an `AuthErrorCode` payload into the shape the caller cares about.
 * Adding a new code in `@omnesis/core/auth-error-codes.ts` will force this
 * `switch` to either handle the new case or call `assertNever` and refuse to
 * compile — that's the point. The previous string-compare on
 * `payload.code === "missing-credentials"` silently dropped any new codes
 * the producer side started emitting.
 */
function handleAuthErrorCode(
  code: AuthErrorCode,
  payload: Record<string, unknown>,
): { fileKey: string; providerName: string } | undefined {
  switch (code) {
    case "missing-credentials":
      if (typeof payload.fileKey === "string" && typeof payload.providerName === "string") {
        return { fileKey: payload.fileKey, providerName: payload.providerName };
      }
      return undefined;
    case "credential-persist-failed":
    case "user-cancelled":
    case "timeout":
    case "denied":
    case "challenge-expired":
    case "identity-mismatch":
    case "unsupported":
    case "unavailable":
    case "credential-rejected":
    case "insecure-connection":
    case "duplicate":
    case "local-conflict":
    case "unknown":
      // Terminal failures with nothing for a wizard to recover: the
      // message and remedy are all the operator gets, so `reportFailure`
      // prints them.
      return undefined;
    default:
      return assertNever(code);
  }
}

const NOTHING_CONNECTED = "Nothing was connected.";

/**
 * Say why a flow failed. The one failure that is not printed is a missing
 * application credential the flow can name: the setup wizard that follows
 * is the answer to it. A sign-in the user declined is their own doing and is
 * said as such, with the provider's words where it gave any: a source also
 * reports `denied` when a platform turns the account down. Every other code —
 * a rejected password, an unreachable server — has only its message and remedy
 * to explain it.
 */
function reportFailure(payload: Record<string, unknown>, errorMessage: string): AuthFlowFailure {
  if (payload.code === "denied") {
    const said = errorMessage.trim();
    if (!said || said === NOTHING_CONNECTED) {
      console.error(`\nSign-in cancelled. ${NOTHING_CONNECTED}`);
    } else {
      console.error(`\n${NOTHING_CONNECTED} ${said}`);
    }
    printRemedy(payload);
    return { errorMessage };
  }
  const missingCredentials = isAuthErrorCode(payload.code)
    ? handleAuthErrorCode(payload.code, payload)
    : undefined;
  if (!missingCredentials) console.error(`${c.red}Auth error: ${errorMessage}${c.reset}`);
  printRemedy(payload);
  return {
    errorMessage,
    ...(missingCredentials ? { missingCredentials } : {}),
    ...(payload.code === "credential-rejected" ? { credentialRejected: true } : {}),
  };
}

/**
 * Report what went wrong without stopping the connection.
 *
 * A flow returns or it throws, and one step in one source can only be taken
 * once, in a window minutes wide. Reporting only the success leaves the
 * operator no reason to look again.
 */
function printNotices(payload: Record<string, unknown>): void {
  const notices = Array.isArray(payload.notices) ? payload.notices : [];
  for (const raw of notices) {
    const notice = raw as { title?: unknown; detail?: unknown };
    if (typeof notice.title !== "string") continue;
    console.error(`${c.yellow}${notice.title}${c.reset}`);
    if (typeof notice.detail === "string" && notice.detail.trim()) {
      console.error(`${c.dim}${notice.detail}${c.reset}`);
    }
  }
}

/**
 * Every challenge kind a terminal can draw.
 *
 * `widget` is absent, and its absence is the point: a hosted widget is a page
 * a client loads and renders, and there is no terminal equivalent. Before the
 * flow could be asked, a provider needing one detected the missing callback
 * and failed immediately with a sentence naming the portal. A session always
 * offers `ask`, so that guard had nothing to detect — and the failure it
 * prevented came back as a thirty-minute wait ending in "timed out".
 */
const CLI_RENDERS = ["redirect", "code", "qr", "fields", "wait"];

/**
 * Say what the operator can do about it, when the source said.
 *
 * A code says which class of thing went wrong and is what a client switches
 * on; the remedy is the sentence only the source can write. For a platform
 * with no account chooser, "sign out in your browser first" is not a nicety —
 * it is the whole recovery, and no code can carry it.
 */
function printRemedy(payload: Record<string, unknown>): void {
  if (typeof payload.remedy === "string" && payload.remedy.trim()) {
    console.error(`${c.dim}${payload.remedy}${c.reset}`);
  }
  if (typeof payload.retryAfterMs === "number" && payload.retryAfterMs > 0) {
    console.error(`${c.dim}Try again in ${describeWait(payload.retryAfterMs)}.${c.reset}`);
  }
}

/**
 * A wait an operator can act on.
 *
 * Rounded on purpose. What they need to decide is whether to sit here or come
 * back later, and a figure to the second invites them to believe it is exact
 * when it is the platform's own estimate.
 */
export function describeWait(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return "a minute";
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "about an hour" : `about ${hours} hours`;
}

/**
 * Put one typed challenge to the operator, and send back what they say.
 *
 * Every branch renders a *kind*. The title and the instructions come from the
 * provider, which is the only party that knows what an operator is meant to do
 * with a pairing code or a consent screen — and the reason this function has
 * no branch that names a platform.
 */
async function renderChallenge(
  flowId: string,
  payload: Record<string, unknown>,
  interactive: boolean,
  listen: (url: string) => Promise<boolean>,
): Promise<{ wantsPastedCode: boolean }> {
  const challenge = payload.challenge as Record<string, unknown> | undefined;
  const challengeId = typeof payload.id === "string" ? payload.id : undefined;
  // A collector that predates the field says nothing; treat that as a question,
  // which every kind this function prompts for was before the field existed.
  const expectsAnswer = payload.expectsAnswer !== false;
  if (!challenge || !challengeId) return { wantsPastedCode: false };

  const title = typeof challenge.title === "string" ? challenge.title : "";
  if (title) console.log(`\n${c.bold}${title}${c.reset}`);
  if (typeof challenge.instructions === "string") {
    console.log(`${c.dim}${challenge.instructions}${c.reset}`);
  }

  const send = async (answer: Record<string, unknown>): Promise<void> => {
    const post = await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}/answer`, {
      method: "POST",
      body: JSON.stringify({ challengeId, answer }),
    });
    if (post.ok) return;
    // 409 means the flow moved on — typically because the operator finished
    // the same step somewhere else. Not an error worth alarming them about.
    if (post.status === 409) {
      console.log(`${c.dim}Already answered elsewhere.${c.reset}`);
      return;
    }
    const body = await post.text().catch(() => "");
    console.error(`${c.red}Could not send your answer: ${post.status} ${body}${c.reset}`);
  };

  switch (challenge.kind) {
    case "redirect": {
      let url = String(challenge.url ?? "");
      const fx = await buildCliFx();
      // The gateway says so where signing in from any device is offered.
      const catchable = challenge.catchable === true;
      if (catchable && (challenge.via === "gateway" || challenge.via === "page")) {
        const origin = pageReturnOrigin();
        const page = challenge.via === "page" && typeof challenge.page === "string";
        url = (page && origin && signInPageStart(String(challenge.page), url, origin)) || url;
        console.log(
          `${c.dim}Open this link in any browser. The sign-in comes back by itself.${c.reset}`,
        );
      } else if (
        catchable &&
        challenge.via === "loopback" &&
        expectsAnswer &&
        (await listen(url))
      ) {
        console.log(
          `${c.dim}Open this link in a browser on this computer and the sign-in comes back here ` +
            `by itself. In a browser on another computer, the last page will not load. That is ` +
            `expected: paste its address here.${c.reset}`,
        );
      } else if (challenge.via === "loopback") {
        // Host knowledge, not the source's: where the redirect lands is a fact
        // about the machine running the flow, and this CLI may be on another
        // one. The provider's own words are already printed above.
        console.log(
          `${c.dim}Open this link in a browser on the computer running the collector, and the ` +
            `sign-in finishes by itself.${
              expectsAnswer
                ? " In a browser anywhere else, the last page will not load. That is expected: " +
                  "paste its address here."
                : ""
            }${c.reset}`,
        );
      }
      console.log(`\n  ${c.cyan}${linkify(url, url, fx)}${c.reset}\n`);
      return { wantsPastedCode: expectsAnswer };
    }
    case "qr": {
      const data = String(challenge.data ?? "");
      try {
        const qrTerminal = await import("qrcode-terminal");
        qrTerminal.default.generate(data, { small: true });
      } catch {
        /* rendering failed — the raw payload below is the fallback */
      }
      console.log(
        `\n${c.dim}Paste this into the app instead of scanning, if needed:${c.reset}\n${data}\n`,
      );
      return { wantsPastedCode: false };
    }
    case "code": {
      if (!expectsAnswer) return { wantsPastedCode: false };
      if (!interactive) await refuseTypedAnswer(flowId, title);
      const prompts = await import("@clack/prompts");
      const answer = await prompts.text({ message: title || "Code" });
      if (prompts.isCancel(answer)) return { wantsPastedCode: false };
      await send({ code: String(answer).trim() });
      return { wantsPastedCode: false };
    }
    case "fields": {
      if (!expectsAnswer) return { wantsPastedCode: false };
      const fields = Array.isArray(challenge.fields) ? challenge.fields : [];
      const prefill = (challenge.prefill ?? {}) as Record<string, unknown>;
      const prefilled = (name: unknown): string | undefined => {
        const value = prefill[String(name)];
        return typeof value === "string" && value ? value : undefined;
      };
      if (!interactive) {
        // A form that arrives with every field filled in is a question with a
        // default answer, which needs no terminal to accept.
        const names = fields.map((f) => (f as Record<string, unknown>).name);
        if (names.length === 0 || names.some((name) => prefilled(name) === undefined)) {
          await refuseTypedAnswer(flowId, title);
        }
        const defaults = Object.fromEntries(names.map((name) => [String(name), prefilled(name)]));
        for (const raw of fields) {
          const f = raw as Record<string, unknown>;
          console.log(`${String(f.label ?? f.name)}: ${String(defaults[String(f.name)])}`);
        }
        await send(defaults);
        return { wantsPastedCode: false };
      }
      const prompts = await import("@clack/prompts");
      const answer: Record<string, unknown> = {};
      for (const raw of fields) {
        const f = raw as Record<string, unknown>;
        const label = String(f.label ?? f.name);
        // A field carrying options is a choice, and typing one of them back by
        // hand is not answering a choice — it is guessing at the spelling of an
        // answer that was on the screen a moment ago.
        const options = Array.isArray(f.options)
          ? (f.options as Array<Record<string, unknown>>)
          : [];
        const value =
          options.length > 0
            ? await prompts.select({
                message: label,
                initialValue: prefilled(f.name),
                options: options.map((o) => ({
                  value: String(o.value),
                  label: String(o.label ?? o.value),
                })),
              })
            : f.type === "secret"
              ? await prompts.password({ message: label })
              : await prompts.text({
                  message: label,
                  initialValue: prefilled(f.name),
                  placeholder: typeof f.placeholder === "string" ? f.placeholder : undefined,
                });
        if (prompts.isCancel(value)) return { wantsPastedCode: false };
        answer[String(f.name)] = value;
      }
      await send(answer);
      return { wantsPastedCode: false };
    }
    default:
      // A `wait` notice, or a kind this build does not render. The title and
      // instructions above are all there is to show, and there is nothing to
      // answer, so silence here is correct rather than a gap.
      return { wantsPastedCode: false };
  }
}

/**
 * End a flow whose step nobody can answer here, and fail the command. The
 * cancel is best-effort: a flow left behind times out on the collector.
 */
async function refuseTypedAnswer(flowId: string, title: string): Promise<never> {
  try {
    await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}/cancel`, {
      method: "POST",
    });
  } catch {
    // Unreachable gateway: the refusal below is still the answer.
  }
  throw new CliError(typedAnswerRefusal(title), EXIT_USER_ERROR);
}

/**
 * Every account a completed flow resolved. `accountIds` is the full list; a
 * flow record or event without it (or with an empty one) falls back to the
 * single `accountId`. `undefined` when neither names an account.
 */
export function completedAccountIds(payload: {
  accountId?: unknown;
  accountIds?: unknown;
}): string[] | undefined {
  const listed = Array.isArray(payload.accountIds)
    ? payload.accountIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  if (listed.length > 0) return [...new Set(listed)];
  return typeof payload.accountId === "string" && payload.accountId.length > 0
    ? [payload.accountId]
    : undefined;
}

/** How long, and how often, to read a flow's record once its stream is gone. */
const RECORD_POLL_DEADLINE_MS = 120_000;
const RECORD_POLL_INTERVAL_MS = 2_000;

/** The fields of `GET /admin/auth-flows/:id` this reads; the rest are ignored. */
const flowRecordSchema = z.object({
  state: z.string(),
  resolvedAccountId: z.string().optional(),
  resolvedAccountIds: z.array(z.string()).optional(),
  resolvedNotices: z
    .array(z.object({ title: z.string(), detail: z.string().optional() }))
    .optional(),
  errorMessage: z.string().optional(),
  errorDetail: z.record(z.string(), z.unknown()).optional(),
});
type FlowRecord = z.infer<typeof flowRecordSchema>;

/**
 * Read how a flow ended from the gateway's record of it, for when its event
 * stream is gone before the terminal event arrived.
 *
 * Polls until the record is `completed` or `error`, riding out a gateway that
 * is briefly unreachable or failing, and reports the result the way the live
 * event would have. Gives up quietly at the deadline, or at once when the
 * gateway no longer knows the flow, serves a record this cannot read, or
 * reads it completed without an account (it will not gain one later),
 * leaving the caller's own "finished without an account" outcome.
 */
async function settleFromFlowRecord(flowId: string): Promise<AuthFlowOutcome | undefined> {
  const deadline = Date.now() + RECORD_POLL_DEADLINE_MS;
  while (true) {
    let record: FlowRecord | undefined;
    let res: Response | undefined;
    try {
      res = await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}`);
    } catch {
      res = undefined; // unreachable for now: a stalled or restarting gateway
    }
    // A flow the gateway no longer knows, or will not show, will not settle.
    if (res && res.status >= 400 && res.status < 500) return undefined;
    if (res?.ok) {
      const parsed = flowRecordSchema.safeParse(await res.json().catch(() => undefined));
      if (!parsed.success) return undefined;
      record = parsed.data;
    }
    if (record?.state === "completed") {
      const accountIds = completedAccountIds({
        accountId: record.resolvedAccountId,
        accountIds: record.resolvedAccountIds,
      });
      if (!accountIds) return undefined;
      printNotices({ notices: record.resolvedNotices ?? [] });
      return { accountIds };
    }
    if (record?.state === "error") {
      const errorMessage = record.errorMessage ?? "Unknown";
      return reportFailure({ ...(record.errorDetail ?? {}), error: errorMessage }, errorMessage);
    }
    if (Date.now() + RECORD_POLL_INTERVAL_MS > deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, RECORD_POLL_INTERVAL_MS));
  }
}

/** Another way for the sign-in to come back was taken; `skip` names the ones left behind. */
interface OtherWay {
  skip: string[];
}

/**
 * The origin the sign-in page can send this browser on to, or null when it has
 * none. Over SSH the browser is on another computer, which a loopback gateway
 * address does not reach.
 */
function pageReturnOrigin(): string | null {
  const { origin, hostname } = new URL(GATEWAY_URL);
  if (browserIsElsewhere() && ["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return null;
  return signInPageStart(DEFAULT_SIGN_IN_PAGE, "https://provider.example/", origin) ? origin : null;
}

const browserIsElsewhere = (): boolean => Boolean(process.env.SSH_CONNECTION);

const WAY_NAMES: Record<ReturnWay["via"], () => string> = {
  gateway: () => "Your gateway",
  page: () => "Omnesis sign-in page",
  loopback: () => (browserIsElsewhere() ? "The collector's computer" : "This computer"),
};

/** The ways a step offers; one this build cannot name is left out. */
function readWays(offered: unknown): ReturnWay[] {
  if (!Array.isArray(offered)) return [];
  return (offered as ReturnWay[]).filter(
    (way) =>
      Object.hasOwn(WAY_NAMES, way?.via) &&
      typeof way.address === "string" &&
      Array.isArray(way.skip),
  );
}

/** The ways a sign-in can come back, numbered as the prompt takes them. */
function describeWays(ways: ReturnWay[]): string {
  const names = ways.map((way) => WAY_NAMES[way.via]());
  const width = Math.max(...names.map((name) => name.length));
  const lines = ways.map((way, i) => {
    const mark = way.current ? "  (using this one)" : way.passedOver ? "  (skipped last time)" : "";
    return `  ${i + 1}  ${names[i]!.padEnd(width)}  ${c.dim}${way.address}${mark}${c.reset}`;
  });
  return ["Choose another way for the sign-in to come back.", ...lines].join("\n");
}

/**
 * Drive an auth flow via the gateway, over again each time the sign-in has to
 * come back another way than the last. Starts the flow, then consumes the SSE
 * event stream until the terminal `complete` event arrives. Renders the
 * provider's URL / QR / device-code prompts to the user as they come in.
 *
 * Shared between `cli add <source>` (first-time pairing) and
 * `cli reauth <provider>` (token rotation only). The outcome lists every
 * account the sign-in resolved, or says why it resolved none (including the
 * missing-credentials routing the add command recovers from).
 */
export async function runAuthFlowDetailed(
  ctx: { deviceId: string },
  sourceType: string,
  params: Record<string, string>,
  options: AuthFlowOptions = {},
): Promise<AuthFlowOutcome> {
  let skip: string[] = [];
  while (true) {
    const outcome = await runAuthAttempt(ctx, sourceType, params, options, skip);
    if (!("skip" in outcome)) return outcome;
    skip = outcome.skip;
  }
}

async function runAuthAttempt(
  ctx: { deviceId: string },
  sourceType: string,
  params: Record<string, string>,
  options: AuthFlowOptions,
  skip: string[],
): Promise<AuthFlowOutcome | OtherWay> {
  let started: { flowId?: string };
  try {
    started = await withSpinner("Starting auth flow", () =>
      gatewayJson<{ flowId: string }>(`/admin/auth-flows`, {
        method: "POST",
        body: JSON.stringify({
          deviceId: ctx.deviceId,
          sourceType,
          params: Object.keys(params).length > 0 ? params : undefined,
          accountId: options.accountId,
          credentials: options.credentials,
          renders: CLI_RENDERS,
          returns: {
            localhost: browserIsElsewhere() ? "paste" : "caught",
            page: pageReturnOrigin() !== null,
            skip,
          },
        }),
      }),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${c.red}Auth flow failed to start: ${msg}${c.reset}`);
    return { errorMessage: msg };
  }

  const flowId = started.flowId;
  if (!flowId) {
    console.error(`${c.red}Auth flow start did not return a flowId${c.reset}`);
    return { errorMessage: "missing flowId" };
  }

  // Subscribe to the SSE event stream.
  const res = await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}/events`, {
    headers: { Accept: "text/event-stream" },
  });
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    console.error(`${c.red}Auth event stream failed: ${res.status} ${body}${c.reset}`);
    return { errorMessage: `event stream ${res.status}` };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let resolvedAccountIds: string[] | undefined;
  let failure: AuthFlowFailure | undefined;

  // ── Manual code paste, racing the SSE stream ──
  //
  // For URL-based flows whose provider consumes externally delivered
  // codes (descriptor `acceptsAuthCode`), the redirect may land somewhere
  // this CLI can't see (gateway on another host, provider that refuses
  // localhost). So alongside the SSE listener we offer a paste prompt:
  // the user drops in the full redirect URL (or just the code) and we
  // POST it to the gateway, which forwards it to the collector. Whichever
  // side finishes first wins — an external completion tears the prompt
  // down, and a paste that loses the race gets a wrong-state response the
  // gateway answers with 409, which we surface as info, not an error.
  // Flows without the capability never get the prompt: their subprocess
  // would buffer the code unread and the flow would hang in `completing`.
  let rl: Interface | null = null;
  let terminalSeen = false;
  // A typed challenge carries its own words and its own answer path, so the
  // legacy `url` / `qr` echo that follows it — sent for the benefit of a
  // gateway one version behind — is a duplicate here and is dropped.
  let typedChallengeSeen = false;
  let challengeWantsPastedCode = false;
  let promptGeneration = 0;
  let promptShown = false;
  let codeDelivered = false;
  /** Where the current step's `otherWay` leads, and the one that was taken. */
  let otherWay: string[] | undefined;
  let taken: string[] | undefined;
  /** Every way the current step's sign-in can come back, and whether the prompt asks for one. */
  let ways: ReturnWay[] = [];
  let choosingWay = false;

  const closePrompt = (): void => {
    if (rl) {
      rl.close();
      rl = null;
    }
  };

  let catcher: SignInCatcher | null = null;
  const stopListening = (): void => {
    catcher?.close();
    catcher = null;
  };

  /** Leave this attempt for the next way. The stream ends, and the caller starts over. */
  const takeOtherWay = async (next: string[]): Promise<void> => {
    taken = next;
    terminalSeen = true;
    stopListening();
    closePrompt();
    await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}/cancel`, {
      method: "POST",
    }).catch(() => {}); // the flow left behind times out on the collector
    await reader.cancel().catch(() => {});
  };

  /** Listen on this computer for the sign-in at `url`; false when that is not possible. */
  const listen = async (url: string): Promise<boolean> => {
    stopListening();
    const opened = await listenForReturn(url);
    if (!opened) return false;
    if (terminalSeen) {
      opened.close();
      return false;
    }
    catcher = opened;
    void opened.result.then(async (returned) => {
      if (!returned || terminalSeen || catcher !== opened) return;
      stopListening();
      const [route, body] =
        returned.kind === "code"
          ? ["code", { code: returned.code, ...(returned.scope ? { scope: returned.scope } : {}) }]
          : ["cancel", { reason: returned.denied ? "denied" : "failed" }];
      let problem = "";
      for (let attempt = 1; attempt <= RETURN_POST_ATTEMPTS && !terminalSeen; attempt++) {
        try {
          const post = await gatewayFetch(
            `/admin/auth-flows/${encodeURIComponent(flowId)}/${route}`,
            { method: "POST", body: JSON.stringify(body) },
          );
          // 409: the flow moved on by itself, and its own events say how.
          if (post.ok || post.status === 409) {
            codeDelivered = true;
            return;
          }
          problem = `${post.status} ${await post.text().catch(() => "")}`;
          if (post.status < 500) break;
        } catch (err) {
          problem = err instanceof Error ? err.message : String(err);
        }
        await new Promise((resolve) => setTimeout(resolve, RETURN_POST_DELAY_MS));
      }
      if (terminalSeen) return;
      console.error(
        `\n${c.red}The sign-in came back but did not reach the gateway: ${problem}${c.reset}\n` +
          "Paste the address of the browser's last page here to send it again.",
      );
    });
    return true;
  };

  const handlePaste = async (answer: string, generation: number): Promise<void> => {
    if (terminalSeen || generation !== promptGeneration) return;
    if (!answer.trim()) {
      choosingWay = false;
      startPastePrompt(); // bare Enter — re-arm
      return;
    }
    if (otherWay && answer.trim().toLowerCase() === "other") {
      if (ways.length === 0) {
        await takeOtherWay(otherWay);
        return;
      }
      choosingWay = true;
      console.log(`\n${describeWays(ways)}\n`);
      startPastePrompt();
      return;
    }
    const picked = choosingWay ? ways[Number(answer.trim()) - 1] : undefined;
    if (picked) {
      choosingWay = false;
      if (picked.current) startPastePrompt();
      else await takeOtherWay(picked.skip);
      return;
    }
    // A number that is not on the list is a slip, not the code of a sign-in.
    if (choosingWay && /^\d{1,2}$/u.test(answer.trim())) {
      startPastePrompt();
      return;
    }
    let code: string;
    try {
      code = parseAuthCodeInput(answer);
    } catch (err) {
      console.error(`${c.red}${err instanceof Error ? err.message : String(err)}${c.reset}`);
      startPastePrompt();
      return;
    }
    // A network-level fetch failure (gateway restart, transient blip) must
    // surface as an error line + re-armed prompt. `handlePaste` is invoked
    // fire-and-forget, so an uncaught rejection here would otherwise kill
    // the whole CLI process with a stack trace.
    let post: Awaited<ReturnType<typeof gatewayFetch>>;
    try {
      post = await gatewayFetch(`/admin/auth-flows/${encodeURIComponent(flowId)}/code`, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
    } catch (err) {
      if (terminalSeen || generation !== promptGeneration) return;
      console.error(
        `${c.red}Code delivery failed: ${err instanceof Error ? err.message : String(err)}${c.reset}`,
      );
      startPastePrompt();
      return;
    }
    if (terminalSeen || generation !== promptGeneration) return;
    if (post.ok) {
      codeDelivered = true;
      console.log(`${c.dim}Code delivered — completing…${c.reset}`);
      return; // terminal outcome arrives over the SSE stream
    }
    if (post.status === 409) {
      // Wrong state — the flow already advanced (typically: completed in
      // the browser while the paste was in flight). Informational only.
      console.log(`${c.dim}Flow already advanced — code not needed.${c.reset}`);
      return;
    }
    const bodyText = await post.text().catch(() => "");
    console.error(`${c.red}Code delivery failed: ${post.status} ${bodyText}${c.reset}`);
    startPastePrompt();
  };

  const startPastePrompt = (): void => {
    // The descriptor capability is how a provider on the older entry point
    // says it reads a pasted code. A typed challenge says so per challenge,
    // which is a better answer to the same question: the same provider may
    // ask for one on a first connect and not on a renewal.
    if (typedChallengeSeen ? !challengeWantsPastedCode : options.acceptsAuthCode !== true) return;
    if (rl || terminalSeen || !process.stdin.isTTY) return;
    promptShown = true;
    rl = createInterface({ input: process.stdin, output: process.stdout });
    const generation = promptGeneration;
    rl.question(
      choosingWay
        ? `${c.dim}Number of the way to use, or Enter to keep this one: ${c.reset}`
        : `${c.dim}If it does not come back by itself, paste the address of the browser's last page${
            otherWay ? ', or type "other" for another way' : ""
          }: ${c.reset}`,
      (answer) => {
        if (generation !== promptGeneration) return;
        closePrompt();
        void handlePaste(answer, generation);
      },
    );
  };

  // Whether the stream delivered the flow's terminal event, as opposed to
  // ending or breaking before it.
  let terminalEventSeen = false;
  const onTerminal = (): void => {
    terminalEventSeen = true;
    terminalSeen = true;
    stopListening();
    if (promptShown && !codeDelivered && resolvedAccountIds) {
      console.log(`${c.dim}Completed in browser.${c.reset}`);
    }
    closePrompt();
  };

  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      break;
    }
    const { done, value } = chunk;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // Parse SSE frames (separated by \n\n)
    let sep;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      if (!frame.trim()) continue;

      let eventName = "message";
      let dataLine = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(dataLine);
      } catch {
        continue;
      }

      if (eventName === "snapshot") continue;
      if (eventName !== "auth") continue;

      const evType = payload.type as string | undefined;
      if (evType === "url") {
        const url = typeof payload.url === "string" ? payload.url : undefined;
        if (url && !typedChallengeSeen) {
          // On supporting terminals the URL becomes an OSC 8 hyperlink — one
          // cmd-click opens the provider consent page without copy-paste.
          const fx = await buildCliFx();
          console.log(
            `Open this URL in your browser:\n\n  ${c.cyan}${linkify(url, url, fx)}${c.reset}\n`,
          );
          startPastePrompt();
        }
      } else if (evType === "qr" && typeof payload.data === "string" && !typedChallengeSeen) {
        // The shape an older collector emits, kept so a mixed-version install
        // can still pair. A source on this build sends a `challenge`, which
        // carries its own instructions.
        try {
          const qrTerminal = await import("qrcode-terminal");
          qrTerminal.default.generate(String(payload.data), { small: true });
        } catch {
          /* rendering failed — the raw payload below is the fallback */
        }
        console.log(
          `\n${c.dim}Paste this into the app instead of scanning, if needed:${c.reset}\n${payload.data}\n`,
        );
      } else if (evType === "challenge") {
        typedChallengeSeen = true;
        promptGeneration += 1;
        closePrompt();
        stopListening();
        challengeWantsPastedCode = false;
        const asked = payload.challenge as Record<string, unknown> | undefined;
        otherWay = Array.isArray(asked?.otherWay) ? asked.otherWay.map(String) : undefined;
        ways = readWays(asked?.ways);
        choosingWay = false;
        if (!otherWay?.length) otherWay = ways.find((way) => !way.current)?.skip;
        if (otherWay?.length && (await returnIsBlocked(ctx.deviceId, asked!, listen))) {
          console.log(
            `${c.dim}Another program on this computer uses the address this sign-in returns to. ` +
              `Signing in another way.${c.reset}`,
          );
          await takeOtherWay(otherWay);
          break;
        }
        const { wantsPastedCode } = await renderChallenge(
          flowId,
          payload,
          options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY),
          (url) => (catcher ? Promise.resolve(true) : listen(url)),
        );
        if (wantsPastedCode) {
          challengeWantsPastedCode = true;
          startPastePrompt();
        }
      } else if (evType === "complete") {
        // The end of an attempt left for another way, which its cancel causes.
        if (taken && payload.ok === false) break;
        if (payload.ok === false) {
          failure = reportFailure(payload, String(payload.error ?? "Unknown"));
        } else {
          resolvedAccountIds = completedAccountIds(payload);
          if (resolvedAccountIds) printNotices(payload);
        }
        onTerminal();
      } else if (evType === "error") {
        failure = reportFailure(payload, String(payload.error ?? "Unknown"));
        onTerminal();
      }
    }
    // The flow has ended. A gateway that replayed the ending of a flow that
    // finished before this stream opened may keep the stream open, so stop
    // reading here rather than wait for it to close.
    if (terminalEventSeen || taken) {
      void reader.cancel().catch(() => {});
      break;
    }
  }

  // The gateway closes the SSE stream on the terminal event; make sure the
  // prompt is gone even if the stream ended without one (gateway restart).
  terminalSeen = true;
  stopListening();
  closePrompt();
  // A sign-in that succeeded before the cancel reached it needs no other way.
  if (taken && !resolvedAccountIds) return { skip: taken };

  // The flow runs on the collector whether or not anyone is listening, so a
  // stream that broke or ended before its terminal event (a gateway stalled
  // long enough to drop the connection, or restarted) is not a failed flow:
  // the gateway's record of it says how it ended.
  if (!terminalEventSeen) {
    console.log(`${c.dim}Lost the gateway's event stream; checking the flow…${c.reset}`);
    const settled = await settleFromFlowRecord(flowId);
    if (settled?.accountIds) resolvedAccountIds = settled.accountIds;
    else if (settled) failure = settled;
  }

  if (resolvedAccountIds) {
    return { accountIds: resolvedAccountIds };
  }
  if (failure) return failure;
  console.error(`${c.red}Auth flow finished without an account ID${c.reset}`);
  return { errorMessage: "no account id" };
}
