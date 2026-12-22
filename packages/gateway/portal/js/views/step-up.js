// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// /portal/step-up#<ceremony>: confirm, with your Omnesis passkey on this gateway's own page, a
// change an app on one of your devices asked for (packages/gateway/src/http/step-up-page.ts). The
// app opens this page in its sign-in browser. No portal login is needed: the passkey the owner
// confirmed on this gateway is the credential, and the gateway keeps the step-up for the app's
// device. The page then returns to the app, which collects it with its own credential.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { t, tRich } from "../lib/i18n.js";
import { confirmAppStepUp, GatewayPasskeyError, PASSKEY_HINT } from "../lib/gateway-passkey.js";

const CEREMONY = /^[A-Za-z0-9_-]{43}$/;
const CALLBACK = /^omnesis-step-up:\/\/done\?ceremony=[A-Za-z0-9_-]{43}$/;

/** The ceremony the link names, from the fragment, which never reaches a server's logs. */
export function stepUpCeremony(location = globalThis.location) {
  const id = String(location?.hash ?? "").replace(/^#/, "");
  return CEREMONY.test(id) ? id : null;
}

/** Back to the app that opened this page; only ever its own return address. */
function returnToApp(callback, location = globalThis.location) {
  if (CALLBACK.test(callback ?? "")) location?.assign?.(callback);
}

export function StepUpView({
  ceremony = stepUpCeremony(),
  confirm = confirmAppStepUp,
  leave = returnToApp,
}) {
  const [request, setRequest] = useState(null);
  const [state, setState] = useState(ceremony ? "loading" : "missing");
  const [error, setError] = useState("");
  const [callback, setCallback] = useState("");
  useEffect(() => {
    if (!ceremony) return;
    let active = true;
    fetch(`/devices/step-up/${ceremony}`, { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) return setState("missing");
        const value = await response.json();
        setRequest(value);
        setCallback(value.callback);
        setState(value.confirmed ? "confirmed" : "ready");
      })
      .catch(() => active && setState("missing"));
    return () => {
      active = false;
    };
  }, [ceremony]);
  const run = async () => {
    setState("confirming");
    setError("");
    try {
      const done = await confirm({ ceremony });
      setCallback(done);
      setState("confirmed");
      leave(done);
    } catch (failure) {
      setError(failure instanceof GatewayPasskeyError ? failure.message : t("content.stepUp.couldNotConfirm"));
      setState("ready");
    }
  };
  const back = CALLBACK.test(callback) ? callback : null;
  return html`<div class="login-container">
    <div class="login-card approve-card">
      <h1 class="login-title">${t("content.stepUp.title")}</h1>
      ${
        state === "missing"
          ? html`<p class="login-subtitle">${t("content.stepUp.missing")}</p>`
          : state === "loading"
            ? html`<${Loading} variant="detail" label=${t("content.stepUp.loading")} />`
            : state === "confirmed"
              ? html`<p class="login-subtitle" role="status">${t("content.stepUp.confirmed")}</p>
                  ${back && html`<a class="login-button" href=${back}>${t("content.stepUp.returnToApp")}</a>`}`
              : html`
                  <p class="login-subtitle">${tRich("content.stepUp.asksTo", {
                    device: html`<strong>${request.device ?? t("content.stepUp.deviceFallback")}</strong>`,
                  })}</p>
                  <p class="step-up-action">${request.action}</p>
                  <p class="login-hint">${t("content.stepUp.hint", { passkeyHint: PASSKEY_HINT })}</p>
                  <button
                    type="button"
                    class="login-button"
                    disabled=${state === "confirming"}
                    onClick=${run}
                  >
                    ${state === "confirming" ? t("content.stepUp.waitingPasskey") : t("content.stepUp.confirmWithPasskey")}
                  </button>
                `
      }
      ${error && html`<p class="login-error" role="alert">${error}</p>`}
    </div>
  </div>`;
}
