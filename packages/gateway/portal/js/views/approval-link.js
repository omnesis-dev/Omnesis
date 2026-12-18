// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// /portal/approval-link#<link>: decide an approval an agent's client sent you here for
// (packages/gateway/src/http/approval-link.ts). The link names one approval, which this page
// shows as the gateway words it, never the held answer. Deciding takes your passkey on this
// gateway's own page, or your portal session on this browser; the link alone decides nothing.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../api.js";
import { t } from "../lib/i18n.js";
import { gatewayPasskeyProof, GatewayPasskeyError, PASSKEY_HINT, PASSKEY_NOT_ACCEPTED } from "../lib/gateway-passkey.js";

/** The page's own words for each refusal the gateway names; anything else is a generic failure. */
const FAILURE_MESSAGES = {
  APPROVAL_CHANGED: "content.approvalLink.changed",
  APPROVAL_EXPIRED: "content.approvalLink.expired",
  APPROVAL_SETTLED: "content.approvalLink.settled",
  APPROVAL_LINK_UNAVAILABLE: "content.approvalLink.missing",
  PASSKEY_UNAVAILABLE: "content.approvalLink.passkeyUnavailable",
};

const LINK = /^[A-Za-z0-9_-]{22,64}$/;

/** The approval the link names, from the fragment, which never reaches a server's logs. */
export function approvalLinkId(location = globalThis.location) {
  const id = String(location?.hash ?? "").replace(/^#/, "");
  return LINK.test(id) ? id : null;
}

async function postJson(path, body) {
  return fetch(path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Decides with the owner's passkey, confirmed for exactly this decision on exactly the
 * `revision` of the request the page showed.
 */
export async function decideWithPasskey(link, decision, revision, { prove = gatewayPasskeyProof } = {}) {
  const options = await postJson(`/devices/approval-link/${link}/options`, { decision, revision });
  if (!options.ok) throw new GatewayPasskeyError(t("content.approvalLink.passkeyUnavailable"));
  const proof = await prove(await options.json(), {});
  return postJson(`/devices/approval-link/${link}`, { decision, revision, proof });
}

/** Decides with this browser's portal session. */
export function decideWithSession(link, decision, revision) {
  return apiFetch(`/admin/approval-link/${link}`, {
    method: "POST",
    body: JSON.stringify({ decision, revision }),
  });
}

async function errorBody(response) {
  try {
    const body = await response.json();
    return {
      code: typeof body?.code === "string" ? body.code : null,
      message: typeof body?.error === "string" ? body.error : null,
    };
  } catch {
    return { code: null, message: null };
  }
}

export function ApprovalLinkView({
  link = approvalLinkId(),
  withPasskey = decideWithPasskey,
  withSession = decideWithSession,
}) {
  const [state, setState] = useState(link ? "loading" : "missing");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);

  const load = () => {
    if (!link) return () => {};
    let active = true;
    fetch(`/devices/approval-link/${link}`, { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) return setState("missing");
        setData(await response.json());
        setState("ready");
      })
      .catch(() => active && setState("missing"));
    return () => {
      active = false;
    };
  };
  useEffect(load, [link]);

  const decide = async (decision) => {
    if (!data) return;
    setBusy(decision);
    setError("");
    const view = data.view;
    const sessionWillDo = data.signedIn && !(decision === "approve" && view.passkeyRequired);
    try {
      let response;
      if (sessionWillDo) response = await withSession(link, decision, view.revision);
      else if (data.passkey) response = await withPasskey(link, decision, view.revision);
      else {
        setError(t(view.passkeyRequired ? "content.approvalLink.needsPasskeyNone" : "content.approvalLink.signInFirst"));
        return;
      }
      if (response.ok) {
        const body = await response.json();
        setResult({ outcome: body.outcome, status: body.status });
        return;
      }
      const failure = await errorBody(response);
      if (failure.code === "PASSKEY_REFUSED") setError(PASSKEY_NOT_ACCEPTED);
      else if (failure.code === "PASSKEY_REQUIRED" && !data.passkey) setError(t("content.approvalLink.needsPasskeyNone"));
      else setError(t(FAILURE_MESSAGES[failure.code] ?? "content.approvalLink.couldNotDecide"));
      if (response.status === 409 || response.status === 410 || response.status === 404) load();
    } catch (failure) {
      setError(failure instanceof GatewayPasskeyError ? failure.message : t("content.approvalLink.couldNotDecide"));
    } finally {
      setBusy(null);
    }
  };

  const view = data?.view;
  const decided = result ?? (view && view.status !== "pending" ? { outcome: "already_resolved", status: view.status } : null);
  const usesPasskey = (decision) => !(data?.signedIn && !(decision === "approve" && view?.passkeyRequired)) && data?.passkey;
  return html`<div class="login-container">
    <div class="login-card approve-card approval-link-card">
      ${
        state === "missing"
          ? html`<h1 class="login-title">${t("content.approvalLink.title")}</h1>
              <p class="login-subtitle">${t("content.approvalLink.missing")}</p>`
          : state === "loading"
            ? html`<h1 class="login-title">${t("content.approvalLink.title")}</h1>
                <p class="login-subtitle" role="status">${t("content.approvalLink.loading")}</p>`
            : html`
                <h1 class="login-title">${view.title}</h1>
                <p class="login-subtitle">${t("content.approvalLink.askedBy", { requester: view.requester })}</p>
                <p class="approval-link-summary">${view.summary}</p>
                <dl class="approval-link-details">
                  ${view.details.map(
                    (detail) => html`<div class="approval-link-detail">
                      <dt>${detail.label}</dt>
                      <dd>${detail.value}</dd>
                    </div>`,
                  )}
                </dl>
                ${
                  view.reasons.length > 0 &&
                  html`<div class="approval-link-reasons">
                    <strong>${t("content.approvalLink.why")}</strong>
                    <ul>${view.reasons.map((reason) => html`<li>${reason}</li>`)}</ul>
                  </div>`
                }
                ${
                  view.answerHeldInOmnesis &&
                  html`<p class="login-hint">
                    ${t("content.approvalLink.answerInOmnesis")}
                    ${" "}<a href=${`/portal/audit/approvals/${encodeURIComponent(view.approvalId)}`}>${t("content.approvalLink.readAnswer")}</a>
                  </p>`
                }
                ${
                  decided
                    ? html`<p class=${`approval-link-outcome ${decided.status}`} role="status">
                        ${t(
                          decided.status === "approved"
                            ? decided.outcome === "resolved" ? "content.approvalLink.approved" : "content.approvalLink.alreadyApproved"
                            : decided.status === "denied"
                              ? decided.outcome === "resolved" ? "content.approvalLink.denied" : "content.approvalLink.alreadyDenied"
                              : "content.approvalLink.expired",
                        )}
                      </p>
                      ${decided.outcome === "resolved" && html`<p class="login-hint">${t("content.approvalLink.returnToConversation")}</p>`}`
                    : html`
                        ${
                          (usesPasskey("approve") || usesPasskey("deny")) &&
                          html`<p class="login-hint">${t("content.approvalLink.passkeyHint", { passkeyHint: PASSKEY_HINT })}</p>`
                        }
                        <div class="approval-link-actions">
                          <button type="button" class="login-button" disabled=${busy !== null} onClick=${() => decide("approve")}>
                            ${busy === "approve" && usesPasskey("approve") ? t("content.approvalLink.waitingPasskey") : view.approveLabel}
                          </button>
                          <button type="button" class="login-button secondary" disabled=${busy !== null} onClick=${() => decide("deny")}>
                            ${busy === "deny" && usesPasskey("deny") ? t("content.approvalLink.waitingPasskey") : view.denyLabel}
                          </button>
                        </div>
                      `
                }
              `
      }
      ${error && html`<p class="login-error" role="alert">${error}</p>`}
    </div>
  </div>`;
}
