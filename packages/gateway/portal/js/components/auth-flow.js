// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Reusable OAuth/QR/device-code auth flow primitives — shared by
// the Add a source page (initial connect) and ReauthBanner (provider-level
// re-authentication when a refresh token expires).
//
// `useAuthFlow` owns the SSE subscription lifecycle; the caller plugs in
// onAccount / onError / onMissingCredentials callbacks for the parts that
// differ per surface. `AuthStep` renders whatever the flow currently
// surfaces (URL / device code / QR / spinner); for URL flows whose
// descriptor declares `acceptsAuthCode` it also offers a paste input that
// delivers a manually copied redirect URL / code to
// `POST /admin/auth-flows/:id/code` (completion still arrives over SSE).
//
// The SSE event → state transition is `reduceAuthEvent`, kept pure so it
// can be unit-tested without spinning up a fake EventSource.

import { html } from "htm/preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import QRCode from "qrcode";
import {
  DEFAULT_SIGN_IN_PAGE,
  catchPlan,
  readReturnAddress,
  signInPageStart,
} from "@omnesis/core/sign-in-return";
import { SetupMarkdown } from "./setup-markdown.js";
import {
  answerAuthChallenge,
  cancelAuthFlow,
  startAuthFlow,
  submitAuthFlowCode,
  submitAuthFlowWidgetResult,
} from "../api.js";
import { t } from "../lib/i18n.js";
import { watchSignIn } from "../lib/sign-in-bridge.js";
import { getWidgetRenderer } from "./widget-renderers.js";

/**
 * Every account a completed flow resolved. `accountIds` is the full list (one
 * sign-in can cover several, such as several Slack workspaces); an event
 * without it, or with an empty one, falls back to the single `accountId`.
 * `null` when neither names an account.
 */
export function completedAccountIds(payload) {
  const listed = Array.isArray(payload?.accountIds)
    ? payload.accountIds.filter((id) => typeof id === "string" && id.length > 0)
    : [];
  if (listed.length > 0) return [...new Set(listed)];
  return typeof payload?.accountId === "string" && payload.accountId.length > 0
    ? [payload.accountId]
    : null;
}

/**
 * Pure reducer for SSE `auth` events. Splits the state update from the
 * side effect so the hook can run setState immediately and the caller
 * can act on the side effect after closing the stream. Exported for
 * tests.
 *
 * Returns `{ next, sideEffect }` where `sideEffect` is one of:
 *   - `null`                                        — non-terminal event
 *   - `{ kind: "account", accountId, accountIds }`  — flow completed OK;
 *                                                      `accountIds` lists
 *                                                      every account,
 *                                                      `accountId` the first
 *   - `{ kind: "missingCredentials", fileKey, providerName }`
 *                                                    — auth subprocess
 *                                                      needs creds wizard
 *   - `{ kind: "error", message }`                  — flow failed
 */
export function reduceAuthEvent(prev, payload, flowId) {
  const isMissingCreds =
    (payload?.type === "complete" || payload?.type === "error") &&
    payload?.code === "missing-credentials" &&
    typeof payload?.fileKey === "string" &&
    typeof payload?.providerName === "string";

  const next = { ...(prev || {}), flowId };
  let sideEffect = null;

  if (payload?.type === "url") {
    if (payload.url) next.url = payload.url;
  } else if (payload?.type === "qr") {
    next.qr = typeof payload.data === "string" ? payload.data : "";
  } else if (payload?.type === "challenge") {
    // A typed challenge from a source that declares `authenticate`. Carried
    // whole and rendered from its own `kind` and its own words: this surface
    // never learns which platform produced it, which is what keeps a
    // provider's instructions out of shared code.
    if (payload.challenge && typeof payload.challenge === "object" && payload.id) {
      // A notice is not a question. It says what is happening while something
      // else is asked, so it updates the status line and leaves whatever the
      // operator is answering exactly where it is — erasing that would take
      // the form off screen and make the answer they then cannot send arrive
      // for a question the flow is no longer on.
      if (payload.challenge.kind === "wait") {
        next.status = payload.challenge.title;
        // A code asks for a scan, not an answer. Progress reported over one
        // means it was scanned, so it leaves the screen.
        if (next.challenge?.kind === "qr") {
          next.challenge = null;
          next.qr = null;
        }
      } else {
        // A fresh code asks for a new scan; progress on the last one is over.
        if (payload.challenge.kind === "qr") next.status = null;
        // A collector that predates the field says nothing; treat that as a
        // question, which is what every challenge kind this client renders an
        // input for was before the field existed.
        next.challenge = {
          id: payload.id,
          expectsAnswer: payload.expectsAnswer !== false,
          ...payload.challenge,
        };
      }
    }
  } else if (payload?.type === "widget") {
    // Hosted-widget config (`link-widget` AuthType). Carry the opaque
    // source-declared `kind` + its string-keyed payload so the surface can
    // render it generically via the widget-renderer registry — never
    // branching on a source name (source-encapsulation).
    if (typeof payload.kind === "string" && payload.payload && typeof payload.payload === "object") {
      next.widget = { kind: payload.kind, payload: payload.payload };
    }
  } else if (payload?.type === "complete") {
    next.done = true;
    if (payload.ok === false) {
      next.error = isMissingCreds ? null : String(payload.error || "Authentication failed");
    } else if (completedAccountIds(payload)) {
      const accountIds = completedAccountIds(payload);
      next.accountId = accountIds[0];
      next.accountIds = accountIds;
      // Some platforms say how long the grant lasts once, while it is being
      // established, and never again. Showing it here is the only moment the
      // operator learns it from the act that produced it.
      const state = payload.accountStates?.[next.accountId];
      if (typeof state?.expiresAt === "string") next.accountExpiresAt = state.expiresAt;
      // Things that went wrong without stopping it. Shown beside the success:
      // an operator told only "connected" has no reason to look again, and one
      // of these can only be retried by authorising all over again.
      if (Array.isArray(payload.notices) && payload.notices.length > 0) {
        next.notices = payload.notices;
      }
    }
  } else if (payload?.type === "error") {
    next.done = true;
    next.error = isMissingCreds ? null : String(payload.error || "Authentication error");
  }

  // What the operator can do about it. The code says which class of thing went
  // wrong; this is the sentence only the source can write, and for a platform
  // with no account chooser it is the whole recovery.
  if (payload?.type === "complete" || payload?.type === "error") {
    if (next.error && typeof payload.code === "string") next.code = payload.code;
    if (typeof payload.remedy === "string" && payload.remedy.trim()) next.remedy = payload.remedy;
    if (typeof payload.retryAfterMs === "number" && payload.retryAfterMs > 0) {
      next.retryAfterMs = payload.retryAfterMs;
    }
  }

  if (payload?.type === "complete" || payload?.type === "error") {
    if (isMissingCreds) {
      sideEffect = {
        kind: "missingCredentials",
        fileKey: payload.fileKey,
        providerName: payload.providerName,
      };
    } else if (
      payload.type === "complete" &&
      payload.ok !== false &&
      completedAccountIds(payload)
    ) {
      const accountIds = completedAccountIds(payload);
      sideEffect = { kind: "account", accountId: accountIds[0], accountIds };
    } else {
      const message =
        payload.type === "error"
          ? String(payload.error || "Authentication error")
          : String(payload.error || "Authentication failed");
      sideEffect = { kind: "error", message };
    }
  }

  return { next, sideEffect };
}

/**
 * Whether a sign-in page could send this browser back to the portal's own
 * address: https, or http on this computer.
 */
export function canUseSignInPage(origin) {
  return signInPageStart(DEFAULT_SIGN_IN_PAGE, "https://provider.example/", origin) !== null;
}

/** The sign-in of a challenge the browser extension can bring back, or null. */
export function extensionSignIn(challenge) {
  if (challenge?.catchable !== true) return null;
  if (challenge.kind !== "redirect" || challenge.via !== "loopback") return null;
  if (challenge.expectsAnswer !== true) return null;
  const plan = catchPlan(challenge.url);
  return plan ? { plan, url: challenge.url } : null;
}

/**
 * Drive a single auth flow against `POST /admin/auth-flows` and the SSE
 * stream at `/admin/auth-flows/:id/events`. The hook owns the EventSource;
 * cleanup runs on unmount and on cancel.
 *
 * Callbacks:
 *   - onAccount(accountId, accountIds)
 *                           → flow completed; `accountIds` lists every
 *                              account it resolved, `accountId` the first
 *   - onError(message)      → flow failed (non-missing-creds)
 *   - onMissingCredentials({ fileKey, providerName })
 *                           → auth subprocess refused for missing
 *                              provider credentials. The caller typically
 *                              opens a credentials wizard.
 */
export function useAuthFlow({ deviceId, onAccount, onError, onMissingCredentials }) {
  // null      → idle (no flow started)
  // { starting: true } → POST in flight
  // { flowId, url?, qr?, done?, error?, accountId? }
  const [authState, setAuthState] = useState(null);
  const esRef = useRef(null);
  // The flowId most recently surfaced by the gateway. Used by `start()`
  // to cancel any previous flow before kicking off a new one, even if
  // the stale `authState` closure isn't visible to the new call.
  const flowIdRef = useRef(null);
  // Bumped by every start, cancel and reset. A start whose flow id arrives
  // after a later cancel or reset cancels that flow on the gateway instead of
  // adopting it — the caller already walked away from it.
  const runRef = useRef(0);
  // What the running flow was started with, to start it again another way.
  const startedWithRef = useRef(null);
  // The browser extension's watch over the running sign-in, when it keeps one.
  const watchRef = useRef(null);

  // Hold the latest callbacks in a ref so the long-lived SSE event handler
  // always invokes the freshest version. Without this, the handler would
  // capture the callbacks from the render that called `start()` and miss
  // any subsequent props update.
  const cbRef = useRef({ onAccount, onError, onMissingCredentials });
  cbRef.current = { onAccount, onError, onMissingCredentials };

  useLayoutEffect(() => () => {
    if (esRef.current) {
      try { esRef.current.close(); } catch { /* ignore */ }
      esRef.current = null;
    }
  }, []);

  function endWatch(outcome) {
    const watch = watchRef.current;
    watchRef.current = null;
    if (outcome) watch?.finish(outcome);
    else watch?.cancel();
  }

  // Let the browser extension bring a `localhost` sign-in back, when there is
  // one. `authState.watched` names the challenge once it is really watching.
  const challenge = authState?.challenge;
  useEffect(() => {
    const signIn = extensionSignIn(challenge);
    if (!signIn) return undefined;
    let over = false;
    let kept = null;
    const flowId = flowIdRef.current;
    watchSignIn(signIn.url, (address) => {
      if (!over) deliverReturn(flowId, readReturnAddress(signIn.plan, address));
    }).then((watch) => {
      if (over || !watch) {
        watch?.cancel();
        return;
      }
      kept = watch;
      watchRef.current = watch;
      setAuthState((prev) =>
        prev?.flowId === flowId ? { ...prev, watched: challenge.id } : prev,
      );
    });
    return () => {
      over = true;
      kept?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenge?.id]);

  /** Pass what the extension brought back to the gateway. The code is kept until it arrived. */
  async function deliverReturn(flowId, answer) {
    if (answer.kind === "ignored" || flowIdRef.current !== flowId) return;
    const show = (returned) =>
      setAuthState((prev) => (prev?.flowId === flowId && !prev.done ? { ...prev, returned } : prev));
    show({ sending: true });
    try {
      if (answer.kind === "code") await submitAuthFlowCode(flowId, answer.code, answer.scope);
      else await cancelAuthFlow(flowId, answer.denied ? "denied" : "failed");
    } catch (err) {
      // The flow moved on by itself; its own events say how it ended.
      if (err?.status === 409) return;
      show({ error: String(err?.message || err), retry: () => deliverReturn(flowId, answer) });
    }
  }

  function closeStream() {
    if (esRef.current) {
      try { esRef.current.close(); } catch { /* ignore */ }
      esRef.current = null;
    }
  }

  async function start(options) {
    const {
      sourceType,
      params,
      accountId,
      credentials,
      deviceId: callTimeDeviceId,
      skip,
    } = options;
    const resolvedDeviceId = callTimeDeviceId ?? deviceId;
    const run = ++runRef.current;
    startedWithRef.current = options;
    // Before the cancel below, whose own event would read as this flow failing.
    closeStream();
    endWatch();
    // If a previous flow is still live on the gateway (user re-clicked
    // "Reauthenticate" before the first attempt resolved), tear it down
    // before starting a new one — otherwise the orphan flow keeps
    // running and could even complete in the background.
    const prevFlowId = flowIdRef.current;
    if (prevFlowId) {
      try { await cancelAuthFlow(prevFlowId); } catch { /* ignore */ }
      flowIdRef.current = null;
    }
    if (run !== runRef.current) return;
    setAuthState({ starting: true });

    let flowId;
    try {
      const res = await startAuthFlow({
        deviceId: resolvedDeviceId,
        sourceType,
        params: params && Object.keys(params).length ? params : undefined,
        accountId,
        credentials,
        returns: {
          localhost: isBrowserProbablyOnCollectorHost() ? "here" : "paste",
          page: canUseSignInPage(window.location.origin),
          skip,
        },
      });
      flowId = res.flowId;
      if (run !== runRef.current) {
        try { await cancelAuthFlow(flowId); } catch { /* ignore */ }
        return;
      }
      flowIdRef.current = flowId;
      setAuthState({ flowId });
    } catch (e) {
      if (run !== runRef.current) return;
      const message = String(e?.message || e);
      setAuthState({ error: message, done: true });
      cbRef.current.onError?.(message);
      return;
    }

    // EventSource forwards our cookie automatically (same-origin).
    const es = new EventSource(`/admin/auth-flows/${encodeURIComponent(flowId)}/events`);
    esRef.current = es;
    // Track whether any auth payload has arrived; without this the
    // onerror branch below can't tell "stream broken before anything
    // happened" from "stream closed cleanly after the complete event".
    let receivedAuthEvent = false;

    es.addEventListener("auth", (ev) => {
      let payload;
      try { payload = JSON.parse(ev.data); } catch { return; }
      receivedAuthEvent = true;

      const { sideEffect } = (() => {
        let captured;
        setAuthState((prev) => {
          const result = reduceAuthEvent(prev, payload, flowId);
          captured = result;
          return result.next;
        });
        return captured;
      })();

      if (sideEffect) {
        closeStream();
        flowIdRef.current = null;
        endWatch(
          sideEffect.kind === "account" ? "done" : payload.code === "denied" ? "refused" : "failed",
        );
        if (sideEffect.kind === "missingCredentials") {
          cbRef.current.onMissingCredentials?.({
            fileKey: sideEffect.fileKey,
            providerName: sideEffect.providerName,
          });
        } else if (sideEffect.kind === "account") {
          cbRef.current.onAccount?.(sideEffect.accountId, sideEffect.accountIds);
        } else if (sideEffect.kind === "error") {
          cbRef.current.onError?.(sideEffect.message);
        }
      }
    });

    es.onerror = () => {
      // Browsers fire `error` on transient hiccups too (auto-reconnect
      // attempts). Only treat the stream as broken when it's
      // permanently CLOSED AND no auth event landed — otherwise the
      // `auth` handler is the source of truth for terminal state.
      if (es.readyState !== EventSource.CLOSED) return;
      if (receivedAuthEvent) return;
      const message = t("access.authFlow.lostConnection");
      setAuthState((prev) =>
        prev?.done ? prev : { ...(prev || {}), flowId, error: message, done: true },
      );
      flowIdRef.current = null;
      cbRef.current.onError?.(message);
    };
  }

  async function cancel() {
    runRef.current += 1;
    // Read the in-flight flowId from the ref (the state closure can be
    // stale if start() was called multiple times in quick succession).
    const flowId = flowIdRef.current;
    if (flowId) {
      try { await cancelAuthFlow(flowId); } catch { /* ignore */ }
    }
    flowIdRef.current = null;
    startedWithRef.current = null;
    closeStream();
    endWatch();
    setAuthState(null);
  }

  function reset() {
    runRef.current += 1;
    flowIdRef.current = null;
    startedWithRef.current = null;
    closeStream();
    endWatch();
    setAuthState(null);
  }

  /** Start the running sign-in again on the way that `skip` leads to. */
  async function startAnotherWay(skip) {
    if (startedWithRef.current) await start({ ...startedWithRef.current, skip });
  }

  /** Start the last sign-in again, as it was started. */
  async function retry() {
    if (startedWithRef.current) await start(startedWithRef.current);
  }

  return { authState, start, startAnotherWay, retry, cancel, reset };
}

/**
 * Heuristic: is the portal being viewed on the same machine as the
 * collector? OAuth callbacks redirect to `localhost:<port>` which only
 * resolves to the collector if the user's browser is on the same host.
 * If the portal is served over a hostname or IP (e.g. `my-server.local`,
 * `192.168.x.x`) the user is almost certainly on a different device and
 * the OAuth redirect will land on a machine with nothing listening on
 * that port.
 *
 * Returns true only when the hostname is loopback.
 */
/**
 * A date the operator can read, from an instant the platform stated.
 *
 * Deliberately the day and not the minute: a consent deadline months out is
 * something to plan around, and a timestamp to the second invites the reader
 * to believe it is exact.
 */
/**
 * A wait an operator can act on.
 *
 * Rounded on purpose: what they need to decide is whether to sit here or come
 * back later, and a figure to the second invites them to believe it is exact
 * when it is the platform's own estimate.
 */
function describeWait(ms) {
  const minutes = Math.ceil(ms / 60000);
  if (minutes <= 1) return t("access.authFlow.waitMinute");
  if (minutes < 60) return t("access.authFlow.waitMinutes", { minutes });
  const hours = Math.round(minutes / 60);
  return hours === 1 ? t("access.authFlow.waitHour") : t("access.authFlow.waitHours", { hours });
}

function formatDay(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

export function isBrowserProbablyOnCollectorHost() {
  const h = (typeof window !== "undefined" && window.location?.hostname) || "";
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

/**
 * Whether an authorization URL sends the provider's redirect back to a
 * loopback address — the case where the sign-in only completes in a browser on
 * the collector's own machine. A provider that redirects to the gateway's
 * public URL, or one whose sign-in page is hosted by the provider and needs no
 * redirect at all, is fine from any browser and must not be warned about.
 */
export function redirectsToLoopback(authUrl) {
  if (!authUrl) return false;
  let redirect;
  try {
    redirect = new URL(authUrl).searchParams.get("redirect_uri");
    if (!redirect) return false;
    const host = new URL(redirect).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export function copyToClipboard(text) {
  if (!text) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
}

/**
 * Parse user-pasted input from an OAuth redirect into a decoded
 * authorization code. Mirrors the CLI's parseAuthCodeInput
 * (packages/cli/src/auth-code-input.ts) — keep the two in sync.
 *
 * Accepted shapes:
 *   - a full redirect URL — either the provider's redirect or the
 *     gateway's `/oauth/callback?state=…&code=…` shape. The code is read
 *     from the `code` query parameter; `URL.searchParams` already
 *     percent-decodes it.
 *   - a bare code — percent-decoded iff it contains `%` (a code copied
 *     out of a URL bar may still be encoded; an already-decoded code
 *     containing no `%` passes through verbatim).
 *
 * Pure — no I/O. Throws with a user-readable message on anything else.
 * Exported for tests.
 */
export function parseAuthCodeInput(input) {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error(t("access.authFlow.emptyInput"));
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(
        t("access.authFlow.invalidUrl"),
      );
    }
    const code = url.searchParams.get("code");
    if (!code) {
      throw new Error(
        t("access.authFlow.noCodeParam"),
      );
    }
    return code;
  }

  if (/\s/.test(trimmed)) {
    throw new Error(
      t("access.authFlow.invalidCode"),
    );
  }

  if (trimmed.includes("%")) {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      throw new Error(
        t("access.authFlow.decodeError"),
      );
    }
  }

  return trimmed;
}

/**
 * Whether the auth surface should offer the manual code-paste form.
 * Gated on the descriptor's `acceptsAuthCode` capability: only providers
 * whose authFlow consumes externally delivered codes via `receiveCode`
 * can complete a pasted code. Offering the form to a provider that runs
 * its own local callback listener would latch the flow to `completing`
 * while the code sits unread — the flow then hangs until its timeout.
 * Pure; exported for tests.
 */
export function offersAuthCodePaste(descriptor, state) {
  return descriptor?.acceptsAuthCode === true && !!state?.url && !!state?.flowId;
}

/**
 * Manual code delivery for OAuth flows whose redirect can't reach the
 * collector (e.g. an HTTPS redirect target with nothing listening — the
 * browser shows a dead page and the user copies the URL from the address
 * bar). Posts the parsed code to the gateway, which forwards it to the
 * collector; the flow then completes through the normal SSE `complete`
 * event, so a successful POST just keeps waiting. A 409 means the flow
 * already advanced (typically: the redirect landed after all) — shown as
 * an informational notice, not an error.
 */
function AuthCodePasteForm({ flowId }) {
  const [value, setValue] = useState("");
  const [phase, setPhase] = useState("idle"); // idle | submitting | submitted
  const [notice, setNotice] = useState(null); // { kind: "error" | "info", message } | null

  async function submit(e) {
    e.preventDefault();
    if (phase !== "idle" || !value.trim()) return;
    let code;
    try {
      code = parseAuthCodeInput(value);
    } catch (err) {
      setNotice({ kind: "error", message: String(err?.message || err) });
      return;
    }
    setPhase("submitting");
    setNotice(null);
    try {
      await submitAuthFlowCode(flowId, code);
      setPhase("submitted");
      setNotice({ kind: "info", message: t("access.authFlow.codeSubmitted") });
    } catch (err) {
      if (err?.status === 409) {
        setPhase("submitted");
        setNotice({
          kind: "info",
          message: t("access.authFlow.codeAlreadyReceived"),
        });
      } else {
        setPhase("idle");
        setNotice({ kind: "error", message: String(err?.message || err) });
      }
    }
  }

  return html`
    <label class="add-source-paste-label form-hint" for="sign-in-last-page">${t("access.authFlow.pasteLabel")}</label>
    <form class="add-source-auth-code-form" onSubmit=${submit}>
      <input
        id="sign-in-last-page"
        type="text"
        autocomplete="off"
        spellcheck="false"
        placeholder=${t("access.authFlow.pastePlaceholder")}
        value=${value}
        disabled=${phase !== "idle"}
        onInput=${(e) => {
          setValue(e.target.value);
          if (notice?.kind === "error") setNotice(null);
        }}
      />
      <button class="btn-tiny" type="submit" disabled=${phase !== "idle" || !value.trim()}>
        ${phase === "submitting" ? t("access.authFlow.submitting") : t("access.authFlow.submitCode")}
      </button>
    </form>
    ${notice && (notice.kind === "error"
      ? html`<span class="add-source-field-error">${notice.message}</span>`
      : html`<span class="add-source-auth-code-status">${notice.message}</span>`)}
  `;
}

/** The ways a redirect says its sign-in could come back, without any this client cannot name. */
export function returnWays(challenge) {
  if (!Array.isArray(challenge?.ways)) return [];
  return challenge.ways.filter(
    (way) => WAY_NAMES[way?.via] && typeof way.address === "string" && Array.isArray(way.skip),
  );
}

function hasOtherWays(challenge) {
  return returnWays(challenge).length > 0 || challenge.otherWay?.length > 0;
}

const WAY_NAMES = {
  gateway: () => t("access.authFlow.wayGateway"),
  page: () => t("access.authFlow.wayPage"),
  loopback: (machine) =>
    isBrowserProbablyOnCollectorHost() ? t("access.authFlow.wayThisComputer") : machine,
};

/**
 * The ways this sign-in could come back, the one in use marked. Picking another
 * starts the sign-in over on it. A collector that lists none still names the
 * next one to try.
 */
function ReturnWays({ challenge, machine, pasteFlowId, onOtherWay }) {
  const [pastes, setPastes] = useState(false);
  const ways = returnWays(challenge);
  const next = ways.length === 0 && challenge.otherWay?.length ? challenge.otherWay : null;
  return html`
    ${(ways.length > 0 || next) && html`<p>${t("access.authFlow.waysLead")}</p>`}
    <ul class="add-source-ways">
      ${ways.map((way) => html`
        <li key=${way.address}>
          <button
            type="button"
            class="add-source-way"
            disabled=${way.current === true}
            aria-current=${way.current === true && !pastes ? "true" : undefined}
            onClick=${() => onOtherWay(way.skip)}
          >
            <span class="add-source-way-name">${WAY_NAMES[way.via](machine)}</span>
            <span class="add-source-way-detail">${way.address}</span>
            ${(way.current ? !pastes : way.passedOver) && html`
              <span class="add-source-way-mark">
                ${way.current ? t("access.authFlow.wayCurrent") : t("access.authFlow.wayPassedOver")}
              </span>
            `}
          </button>
        </li>
      `)}
      ${next && html`
        <li>
          <button type="button" class="add-source-way" onClick=${() => onOtherWay(next)}>
            <span class="add-source-way-name">${t("access.authFlow.wayNext")}</span>
          </button>
        </li>
      `}
      ${pasteFlowId && html`
        <li>
          <button
            type="button"
            class="add-source-way"
            aria-expanded=${pastes ? "true" : "false"}
            onClick=${() => setPastes(!pastes)}
          >
            <span class="add-source-way-name">${t("access.authFlow.wayPaste")}</span>
            <span class="add-source-way-detail is-text">${t("access.authFlow.wayPasteBody")}</span>
          </button>
          ${pastes && html`<${AuthCodePasteForm} flowId=${pasteFlowId} />`}
        </li>
      `}
    </ul>
  `;
}

/**
 * A sign-in whose last page is served by the collector's own machine, shown in
 * a browser that is not on it. The listener there is already running, so the
 * link completes the flow from any browser on that machine while this surface
 * waits. Finishing in this browser works too: only the last page does not
 * load, and its address can be pasted here or, when the flow takes none,
 * opened on the machine.
 */
function LoopbackSignIn({ flowId, challenge, machine, acceptsPaste, onOtherWay }) {
  const [copied, setCopied] = useState(false);
  const { url } = challenge;
  return html`
    <section class="add-source-finish">
      <h4>${t("access.authFlow.finishThere", { machine })}</h4>
      <p>${t("access.authFlow.finishThereBody")}</p>
      <div>
        <button
          class="btn-primary"
          onClick=${() => {
            copyToClipboard(url);
            setCopied(true);
          }}
        >${t("access.authFlow.copyLink")}</button>
        <span class="add-source-auth-code-status" role="status">${copied ? t("access.authFlow.linkCopied") : ""}</span>
      </div>
    </section>
    <section class="add-source-finish">
      <h4>${t("access.authFlow.finishHere")}</h4>
      <p>
        ${acceptsPaste
          ? t("access.authFlow.finishHereBody")
          : t("access.authFlow.finishHereOpen", { machine })}
      </p>
      <a class="btn-primary add-source-sign-in" href=${url} target="_blank" rel="noreferrer">${t("access.authFlow.openSignInHere")}</a>
      ${acceptsPaste && html`<${AuthCodePasteForm} flowId=${flowId} />`}
      ${acceptsPaste && challenge.catchable === true && html`<p>${t("access.authFlow.comesBackWith")}</p>`}
    </section>
    ${hasOtherWays(challenge) && html`
      <section class="add-source-finish">
        <${ReturnWays} challenge=${challenge} machine=${machine} onOtherWay=${onOtherWay} />
      </section>
    `}
  `;
}

/**
 * A sign-in that comes back to Omnesis by itself, through the gateway's own
 * address, the sign-in page or the browser extension. Pasting the address stays
 * possible for a sign-in that was finished in another browser.
 */
function ReturningSignIn({ flowId, challenge, url, machine, returned, acceptsPaste, onOtherWay }) {
  if (returned) {
    return returned.error
      ? html`
          <div class="sources-banner-v2 error" role="alert">
            ${t("access.authFlow.returnNotSent", { error: returned.error })}
          </div>
          <button class="btn-primary" onClick=${returned.retry}>${t("access.authFlow.sendAgain")}</button>
        `
      : html`<p class="add-source-qr-note" role="status">${t("access.authFlow.returnSending")}</p>`;
  }
  return html`
    <p class="add-source-qr-note">${t("access.authFlow.returnBody")}</p>
    <a class="btn-primary add-source-sign-in" href=${url} target="_blank" rel="noreferrer">
      ${t("access.authFlow.signIn")}
    </a>
    <details class="add-source-continue-here">
      <summary>${t("access.authFlow.notBack")}</summary>
      <${ReturnWays}
        challenge=${challenge}
        machine=${machine}
        pasteFlowId=${acceptsPaste ? flowId : null}
        onOtherWay=${onOtherWay}
      />
    </details>
  `;
}

/** The page that opens a `via: "page"` sign-in and brings it back to this portal. */
export function pageSignInUrl(challenge, origin) {
  if (challenge.via !== "page" || typeof challenge.page !== "string") return null;
  return signInPageStart(challenge.page, challenge.url, origin);
}

/**
 * Hosted-widget surface for the `link-widget` AuthType. Opens the registered
 * renderer for the flow's `{ kind, payload }` and posts EACH result the widget
 * yields to `POST /admin/auth-flows/:id/widget-result` (the endpoint is not
 * single-use — a widget may yield several results in one session). Completion still
 * arrives over the flow's SSE `complete` event, so a successful POST just keeps
 * the surface waiting. Renders generically: it resolves the renderer by the
 * opaque `kind` and never names a source.
 */
export function WidgetStep({ flowId, widget, onCancel }) {
  // idle | opening | awaiting (widget open, results may stream) | error
  const [phase, setPhase] = useState("idle");
  const [error, setError] = useState(null);
  // Count of results posted so far, so the surface can show that results are
  // arriving.
  const [delivered, setDelivered] = useState(0);

  const renderer = getWidgetRenderer(widget?.kind);

  useLayoutEffect(() => {
    if (!renderer || !flowId) return undefined;
    let cleanup = () => {};
    let cancelled = false;
    setPhase("opening");
    (async () => {
      const teardown = await renderer({
        payload: widget.payload,
        onResult: (token, metadata) => {
          if (cancelled || typeof token !== "string" || !token) return;
          setPhase("awaiting");
          // Fire-and-forget per institution; a 409 (flow no longer awaiting)
          // is benign — the session resolved between results.
          submitAuthFlowWidgetResult(flowId, token, metadata)
            .then(() => setDelivered((n) => n + 1))
            .catch((e) => {
              if (e?.status !== 409) setError(String(e?.message || e));
            });
        },
        onExit: (message) => {
          if (cancelled) return;
          // A user-initiated dismiss with no error just cancels the flow.
          if (message) {
            setError(message);
            setPhase("error");
          } else {
            onCancel?.();
          }
        },
        onError: (message) => {
          if (cancelled) return;
          setError(message);
          setPhase("error");
        },
      });
      cleanup = teardown || (() => {});
      if (cancelled) {
        cleanup();
        return;
      }
      // Advance to "awaiting" only from "opening" — a synchronous onError /
      // onExit during renderer init has already moved us to a terminal phase,
      // and must not be clobbered back to the waiting surface.
      setPhase((p) => (p === "opening" ? "awaiting" : p));
    })();
    return () => {
      cancelled = true;
      try {
        cleanup();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, widget?.kind]);

  if (!renderer) {
    return html`
      <div class="add-source-form">
        <div class="sources-banner-v2 error">
          ${t("access.authFlow.unsupportedWidgetPrefix")}<code>${widget?.kind || t("access.authFlow.unsupportedWidgetUnknown")}</code>${t("access.authFlow.unsupportedWidgetSuffix")}
        </div>
        <div class="add-source-actions">
          <button class="btn-tiny" onClick=${onCancel}>${t("access.authFlow.back")}</button>
        </div>
      </div>
    `;
  }

  if (phase === "error") {
    return html`
      <div class="add-source-form">
        <div class="sources-banner-v2 error">${error || t("access.authFlow.widgetFailed")}</div>
        <div class="add-source-actions">
          <button class="btn-tiny" onClick=${onCancel}>${t("access.authFlow.back")}</button>
        </div>
      </div>
    `;
  }

  return html`
    <div class="add-source-form">
      <div class="add-source-loading">
        ${delivered > 0
          ? (delivered === 1 ? t("access.authFlow.connectedOne") : t("access.authFlow.connectedMany", { count: delivered }))
          : t("access.authFlow.completeInWidget")}
      </div>
      <div class="add-source-actions">
        <button class="btn-tiny danger" onClick=${onCancel}>${t("access.authFlow.cancel")}</button>
      </div>
    </div>
  `;
}

/**
 * Renders the live auth flow surface. `state` is whatever
 * `useAuthFlow` currently has. `descriptor` is used for the title text
 * and to decide whether to warn about the OAuth callback host. `onCancel`
 * lets the caller dismiss the flow (the hook's cancel() handles the
 * gateway-side teardown).
 */
/**
 * One typed challenge, whatever it is.
 *
 * Every branch below renders a *kind*, never a source. The title and the
 * instructions come from the provider, which is the only party that knows what
 * an operator is supposed to do with a pairing code or a consent screen.
 */
export function ChallengeStep({ flowId, challenge, status, watched, returned, collectorName, onOtherWay, onCancel }) {
  const [values, setValues] = useState(challenge.prefill ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const throughPage = challenge.kind === "redirect"
    ? pageSignInUrl(challenge, window.location.origin)
    : null;
  const comesBack = throughPage !== null || watched || (challenge.via === "gateway" && challenge.catchable === true);
  const machine = collectorName || t("access.authFlow.loopbackMachine");

  async function send(answer) {
    setBusy(true);
    setError(null);
    try {
      await answerAuthChallenge(flowId, challenge.id, answer);
    } catch (e) {
      setError(String(e?.message || e));
      setBusy(false);
    }
  }

  return html`
    <div class="add-source-form">
      <div class="add-source-auth-card">
        <div class="add-source-auth-label">${challenge.title}</div>
        ${challenge.instructions && html`<${SetupMarkdown} className="add-source-qr-note" text=${challenge.instructions} />`}

        ${challenge.kind === "redirect" && html`
          ${comesBack
            ? html`<${ReturningSignIn}
                flowId=${flowId}
                challenge=${challenge}
                url=${throughPage ?? challenge.url}
                machine=${machine}
                returned=${returned}
                acceptsPaste=${challenge.expectsAnswer === true}
                onOtherWay=${onOtherWay}
              />`
            : challenge.via === "loopback" && !isBrowserProbablyOnCollectorHost()
            ? html`<${LoopbackSignIn}
                flowId=${flowId}
                challenge=${challenge}
                machine=${machine}
                acceptsPaste=${challenge.expectsAnswer === true}
                onOtherWay=${onOtherWay}
              />`
            : html`
                <div class="add-source-auth-url-row">
                  <a href=${challenge.url} target="_blank" rel="noreferrer">${challenge.url}</a>
                  <button class="btn-tiny" onClick=${() => copyToClipboard(challenge.url)}>${t("access.authFlow.copy")}</button>
                  <button class="btn-tiny" onClick=${() => window.open(challenge.url, "_blank", "noreferrer")}>${t("access.authFlow.open")}</button>
                </div>
                ${(challenge.expectsAnswer || hasOtherWays(challenge)) && html`
                  <details class="add-source-continue-here">
                    <summary>${t("access.authFlow.notBack")}</summary>
                    <${ReturnWays}
                      challenge=${challenge}
                      machine=${machine}
                      pasteFlowId=${challenge.expectsAnswer ? flowId : null}
                      onOtherWay=${onOtherWay}
                    />
                  </details>
                `}
              `}
        `}

        ${challenge.kind === "qr" && html`
          <${QrCanvas} payload=${challenge.data} />
          <details class="add-source-qr-details">
            <summary>${t("access.authFlow.troubleScanning")}</summary>
            <pre class="add-source-qr-payload">${challenge.data}</pre>
            <button class="btn-tiny" onClick=${() => copyToClipboard(challenge.data)}>${t("access.authFlow.copyPayload")}</button>
          </details>
        `}

        ${challenge.kind === "code" && html`
          <div class="add-source-auth-url-row">
            <input
              type="text"
              value=${values.code ?? ""}
              onInput=${(e) => setValues({ code: e.target.value })}
            />
            <button
              class="btn-primary"
              disabled=${busy || !(values.code ?? "").trim()}
              onClick=${() => send({ code: (values.code ?? "").trim() })}
            >${t("access.authFlow.submit")}</button>
          </div>
        `}

        ${challenge.kind === "fields" && html`
          ${(challenge.fields ?? []).map((f) => html`
            <div class="form-group" key=${f.name}>
              <label>${f.label}${f.required ? html`<span class="add-source-req"> *</span>` : null}</label>
              ${f.options?.length
                ? html`
                    <select
                      value=${values[f.name] ?? ""}
                      onChange=${(e) => setValues({ ...values, [f.name]: e.target.value })}
                    >
                      <option value="" disabled>${f.placeholder || t("access.authFlow.chooseOne")}</option>
                      ${f.options.map(
                        (o) => html`<option key=${o.value} value=${o.value}>${o.label}</option>`,
                      )}
                    </select>
                  `
                : html`
                    <input
                      type=${f.type === "secret" ? "password" : "text"}
                      placeholder=${f.placeholder || ""}
                      value=${values[f.name] ?? ""}
                      onInput=${(e) => setValues({ ...values, [f.name]: e.target.value })}
                    />
                  `}
              ${f.help && html`<${SetupMarkdown} className="form-hint" text=${f.help} />`}
            </div>
          `)}
          <button class="btn-primary" disabled=${busy} onClick=${() => send(values)}>${t("access.authFlow.continue")}</button>
        `}

        ${status && html`<p class="add-source-qr-note">${status}</p>`}
        ${error && html`<div class="sources-banner-v2 error">${error}</div>`}
      </div>

      <div class="add-source-actions">
        <button class="btn-tiny danger" onClick=${onCancel}>${t("access.authFlow.cancel")}</button>
      </div>
    </div>
  `;
}

/**
 * What a declined sign-in says. A source also reports `denied` when a platform
 * turns the account down, so its own words are shown wherever it gave any.
 */
export function declinedText(state) {
  const nothing = t("access.authFlow.cancelledBody");
  const said = state.error?.trim();
  return said && said !== nothing
    ? { title: nothing, body: said }
    : { title: t("access.authFlow.cancelledTitle"), body: nothing };
}

/**
 * How a sign-in that connected nothing ended, and what to do next. Declining at
 * the provider is the user's own choice, so it is not shown as a failure. After
 * a refused client ID or secret the way on is `onEnterAgain`, where the source
 * has a form for them.
 */
export function SignInEnded({ state, onRetry, onEnterAgain, onCancel }) {
  const declined = state.code === "denied" ? declinedText(state) : null;
  const reenter = state.code === "credential-rejected" ? onEnterAgain : null;
  return html`
    <div class="add-source-form">
      ${declined
        ? html`<div class="sources-banner-v2 info" role="status">
            <strong>${declined.title}</strong>
            <div>${declined.body}</div>
            ${state.remedy && html`<div class="form-hint">${state.remedy}</div>`}
          </div>`
        : html`<div class="sources-banner-v2 error" role="alert">
            ${state.error}
            ${state.remedy && html`<div class="form-hint">${state.remedy}</div>`}
            ${state.retryAfterMs &&
            html`<div class="form-hint">${t("access.authFlow.tryAgainIn", { wait: describeWait(state.retryAfterMs) })}</div>`}
          </div>`}
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onCancel}>${t("access.authFlow.back")}</button>
        ${reenter
          ? html`<button class="btn-primary" onClick=${reenter}>${t("access.authFlow.enterAgain")}</button>`
          : onRetry && html`<button class="btn-primary" onClick=${onRetry}>${t("access.authFlow.tryAgain")}</button>`}
      </div>
    </div>
  `;
}

export function AuthStep({ descriptor, state, collectorName, onOtherWay, onRetry, onEnterAgain, onCancel }) {
  if (!state || state.starting) {
    return html`<div class="add-source-loading">${t("access.authFlow.starting")}</div>`;
  }
  if (state.error) {
    return html`<${SignInEnded}
      state=${state}
      onRetry=${onRetry}
      onEnterAgain=${onEnterAgain}
      onCancel=${onCancel}
    />`;
  }
  if (state.done && state.accountId) {
    return html`<div class="add-source-loading">
      ${t("access.authFlow.authenticatedAs", { accountId: state.accountId })}
      ${state.accountExpiresAt &&
      html`<div class="form-hint">${t("access.authFlow.accessLastsUntil", { day: formatDay(state.accountExpiresAt) })}</div>`}
      ${(state.notices ?? []).map(
        (n) => html`<div class="sources-banner-v2 warning" key=${n.title}>
          <strong>${n.title}</strong>${n.detail ? html` ${n.detail}` : null}
        </div>`,
      )}
    </div>`;
  }
  // A typed challenge: rendered from its own kind and its own words, with no
  // branch anywhere in this file that knows which platform is asking.
  if (state.challenge?.kind === "widget" && state.flowId) {
    // A hosted widget has a renderer registry and an answer route of its own;
    // the challenge only had to say which renderer and with what.
    return html`<${WidgetStep}
      flowId=${state.flowId}
      widget=${{ kind: state.challenge.renderer, payload: state.challenge.payload }}
      onCancel=${onCancel}
    />`;
  }
  if (state.challenge && state.flowId) {
    // Keyed on the challenge id so a new question gets a new instance. Without
    // it the same component is reused, and its `busy` flag — which a
    // successful answer never clears, because the flow moves on rather than
    // coming back — leaves the next question's submit button disabled forever.
    return html`<${ChallengeStep}
      key=${state.challenge.id}
      flowId=${state.flowId}
      challenge=${state.challenge}
      status=${state.status}
      watched=${state.watched === state.challenge.id}
      returned=${state.returned}
      collectorName=${collectorName}
      onOtherWay=${onOtherWay}
      onCancel=${onCancel}
    />`;
  }
  // Hosted-widget flow (`link-widget`): render generically from the
  // source-declared `{ kind, payload }` via the widget-renderer registry.
  if (state.widget && state.flowId) {
    return html`<${WidgetStep} flowId=${state.flowId} widget=${state.widget} onCancel=${onCancel} />`;
  }
  const hasUrl = !!state.url;
  const hasQr = !!state.qr;
  if (state.status && !hasUrl && !hasQr) {
    return html`
      <div class="add-source-form">
        <div class="add-source-loading" role="status">${state.status}</div>
        <div class="add-source-actions">
          <button class="btn-tiny danger" onClick=${onCancel}>${t("access.authFlow.cancel")}</button>
        </div>
      </div>
    `;
  }
  // Only a sign-in whose redirect lands on the collector's loopback has to
  // finish on that machine. Providers that redirect to the gateway's public
  // URL, and provider-hosted sign-in pages that need no redirect, work from
  // any browser.
  const landsElsewhere = redirectsToLoopback(state.url) && !isBrowserProbablyOnCollectorHost();

  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">
        ${descriptor.authType === "qr"
          ? t("access.authFlow.pairQrHint", { name: descriptor.name })
          : t("access.authFlow.completeProviderSignIn", { provider: descriptor.provider.name })}
      </p>

      ${hasUrl && landsElsewhere && html`
        <div class="add-source-auth-card">
          <${LoopbackSignIn}
            flowId=${state.flowId}
            challenge=${{ url: state.url }}
            machine=${collectorName || t("access.authFlow.loopbackMachine")}
            acceptsPaste=${offersAuthCodePaste(descriptor, state)}
          />
        </div>
      `}

      ${hasUrl && !landsElsewhere && html`
        <div class="add-source-auth-card">
          <div class="add-source-auth-label">${t("access.authFlow.openUrlInBrowser")}</div>
          <div class="add-source-auth-url-row">
            <a href=${state.url} target="_blank" rel="noreferrer">${state.url}</a>
            <button class="btn-tiny" onClick=${() => copyToClipboard(state.url)}>${t("access.authFlow.copy")}</button>
            <button class="btn-tiny" onClick=${() => window.open(state.url, "_blank", "noreferrer")}>${t("access.authFlow.open")}</button>
          </div>
          ${offersAuthCodePaste(descriptor, state) && html`<${AuthCodePasteForm} flowId=${state.flowId} />`}
        </div>
      `}

      ${hasQr && html`
        <div class="add-source-auth-card">
          <div class="add-source-auth-label">${t("access.authFlow.scanCodeWith", { provider: descriptor.provider.name })}</div>
          <p class="add-source-qr-note">
            ${t("access.authFlow.openPhoneLinkedDevices", { provider: descriptor.provider.name })}
          </p>
          <${QrCanvas} payload=${state.qr} />
          <details class="add-source-qr-details">
            <summary>${t("access.authFlow.troubleScanning")}</summary>
            <pre class="add-source-qr-payload">${state.qr}</pre>
            <button class="btn-tiny" onClick=${() => copyToClipboard(state.qr)}>${t("access.authFlow.copyPayload")}</button>
          </details>
        </div>
      `}

      ${!hasUrl && !hasQr && html`
        <div class="add-source-loading">${t("access.authFlow.waitingForProvider")}</div>
      `}

      <div class="add-source-actions">
        <button class="btn-tiny danger" onClick=${onCancel}>${t("access.authFlow.cancel")}</button>
      </div>
    </div>
  `;
}

/**
 * Renders a pairing payload into a canvas.
 *
 * Error-correction level L, because a pairing payload can run to several
 * hundred bytes and a denser code does not scan reliably from a phone camera
 * at this size. A shorter payload loses nothing by it.
 */
export function QrCanvas({ payload }) {
  const canvasRef = useRef(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    if (!payload || !canvasRef.current) return;
    // The canvas can't read CSS variables, so the QR colours are chosen from
    // the active theme: conventional dark-modules-on-white in light mode, and
    // an inverted light-on-dark code that sits on the dark page otherwise.
    // Redraw on a theme flip so a paired-but-still-open dialog stays legible.
    const draw = () => {
      if (!canvasRef.current) return;
      setErr(null);
      const isLight = document.documentElement.dataset.theme === "light";
      QRCode.toCanvas(canvasRef.current, payload, {
        width: 260,
        margin: 2,
        errorCorrectionLevel: "L",
        color: isLight
          ? { dark: "#1a1a1a", light: "#ffffff" }
          : { dark: "#f2f2f2", light: "#1a1a1a" },
      }).catch((e) => setErr(String(e?.message || e)));
    };
    draw();
    window.addEventListener("omnesis:themechange", draw);
    return () => window.removeEventListener("omnesis:themechange", draw);
  }, [payload]);

  if (err) {
    return html`<div class="add-source-qr-error">${t("access.authFlow.qrRenderError", { error: err })}</div>`;
  }
  return html`<canvas class="add-source-qr-canvas" ref=${canvasRef}></canvas>`;
}
