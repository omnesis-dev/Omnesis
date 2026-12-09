// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The two ways in the owner runs themselves, each its own option in step 2 of
// the Connectivity setup and its own page behind the summary. Tailscale already
// on this computer: the gateway reads the local Tailscale daemon and can run
// the serve or funnel command the docs give, or names the exact command when
// it is not allowed to. Its address is a way in of its own, as the relay's and
// the Tailscale device's are, so it is never saved as the public address. The
// owner's own domain or reverse proxy: the gateway checks that the name
// resolves, that its certificate is valid and that it answers as this gateway,
// then saves it as `gateway.publicBaseUrl`, which the gateway uses as soon as
// it is saved.

import { html } from "htm/preact";
import { t, tRich } from "../../lib/i18n.js";
import { useEffect, useState } from "preact/hooks";
import { patchAdminConfig } from "../../api.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { CopyBlock } from "../../components/copy-button.js";
import {
  checkPublicAddress,
  getHostTailscale,
  getRemoteAccess,
  publishHostTailscale,
  unpublishHostTailscale,
} from "../../lib/remote-access-api.js";
import { AddressLink, MCP_PAGE, PageLink } from "./manage.js";
import { PortCaveat } from "./mcp.js";

/** A failure in the words a person can act on: a passkey step's own, the gateway's, or `fallback`. */
function problem(cause, fallback) {
  return (cause?.stepUp === true && cause.message) || cause?.serverMessage || fallback;
}

/**
 * Saves `url` as the gateway's public address, or removes it with null; either
 * applies at once. Reads the remote-access settings again so the page shows
 * it. Resolves to an error message, or "" once saved.
 */
async function savePublicAddress(url, setRemote) {
  const saved = await patchAdminConfig({ gateway: { publicBaseUrl: url } });
  if (!saved.ok)
    return typeof saved.body?.error === "string" ? saved.body.error : t("access.remote.ownSetup.saveAddrError");
  setRemote(await getRemoteAccess());
  return "";
}

/**
 * Said where `OMNESIS_PUBLIC_BASE_URL` sets the public address: one saved
 * here would change nothing, so nothing here offers to save one.
 */
function SetByEnvironment({ address }) {
  return html`<p class="remote-access-muted">
    ${tRich("access.remote.ownSetup.setByEnv", { address: html`<code>${address}</code>`, env: html`<code>OMNESIS_PUBLIC_BASE_URL</code>` })}
  </p>`;
}

/** Where Tailscale is installed from, for a computer that does not have it yet. */
export const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";

export function InstallTailscale() {
  return html`<a href=${TAILSCALE_DOWNLOAD} target="_blank" rel="noopener noreferrer">${t("access.remote.ownSetup.installTailscale")}</a>`;
}

/**
 * Tailscale already on this computer, read once: null while it is read, and
 * `{ state: "unreadable" }` when the gateway could not say. Step 2 and the
 * summary show or grey out its option from this.
 */
export function useHostTailscale() {
  const [host, setHost] = useState(null);
  useEffect(() => {
    let live = true;
    getHostTailscale().then(
      (value) => live && setHost(value),
      () => live && setHost({ state: "unreadable" }),
    );
    return () => {
      live = false;
    };
  }, []);
  return host;
}

/** The ports other apps hold, each with where Tailscale sends it, as a list. */
function TakenPorts({ host, ports }) {
  return html`<ul class="remote-access-ports">
    ${ports.map(
      ({ port, target }) => html`<li key=${port}>
        <code>https://${host.dnsName}${port === 443 ? "" : `:${port}`}</code>
        ${target ? tRich("access.remote.ownSetup.goesTo", { target: html`<code>${target}</code>` }) : t("access.remote.ownSetup.inUse")}
      </li>`,
    )}
  </ul>`;
}

/**
 * The gateway on a port other than 443: until it is served there, why (the Funnel
 * ports before it are other apps', each with where it goes), and always what that
 * means for agents.
 */
function PortNote({ host }) {
  const taken = host.servesGateway ? [] : (host.taken ?? []).filter(({ port }) => port < host.port);
  return html`<div class="remote-access-muted">
    ${taken.length > 0 &&
    html`<p>
        ${t(taken.length > 1 ? "access.remote.ownSetup.otherAppsMany" : "access.remote.ownSetup.otherAppsOne", { port: host.port })}
      </p>
      <${TakenPorts} host=${host} ports=${taken} />`}
    <p><${PortCaveat} url=${host.url} /></p>
  </div>`;
}

/**
 * Whether what Tailscale on this computer does differs from what the owner asked for:
 * served, and public or not, when `wanted`; not served otherwise. The setup cannot
 * continue while it does.
 */
function hostPending(host, wanted, wantPublic) {
  if (!wanted) return host?.state === "available" && host.servesGateway;
  if (host?.state !== "available") return true;
  return !host.servesGateway || wantPublic !== host.publicGateway;
}

/**
 * Tailscale already on this computer serving the gateway. With `wanted`, the owner sets
 * it up, on the tailnet with the portal and device connections optionally on the
 * Internet too, and changes that later; without, the owner unticked it in the setup, and
 * it offers to stop serving the gateway. `offerStop` offers that too while it is wanted,
 * on its own page. Each change runs the Tailscale command, or names it when the gateway
 * may not run it, with a check under it. Where MCP answers on this address is the MCP
 * server's own choice (mcp.js). Stopping it also removes a public address the owner once
 * saved as this very address, as the docs had them do before the gateway knew Tailscale
 * on its computer. `onState` hears what Tailscale does, whether it still differs from
 * what the owner asked for, and a failure to remove that address, which the setup keeps
 * on screen; it is a state setter, and on unmount the panel withdraws its verdict, so a
 * panel shown again counts as pending until it has read Tailscale.
 */
export function HostTailscale({ remote, setRemote, wanted = true, offerStop = false, onState }) {
  const [host, setHost] = useState(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  // Whether the owner wants the gateway on the Internet; it follows what Tailscale does
  // until the owner changes it.
  const [wantPublic, setWantPublic] = useState(false);
  // The last change that Tailscale refused: `{ reason, command }`, until a check finds it done.
  const [refused, setRefused] = useState(null);
  // What the last check found, when it was not yet what the owner asked for.
  const [notYet, setNotYet] = useState("");
  const [confirmingStop, setConfirmingStop] = useState(false);
  const configured = remote.publicBaseUrl?.configured ?? null;

  useEffect(() => {
    if (host) onState?.({ host, pending: hostPending(host, wanted, wantPublic), error });
  }, [host, wanted, wantPublic, error]);
  useEffect(() => () => onState?.((last) => last && { ...last, pending: undefined, error: "" }), []);

  /**
   * Removes the gateway's public address when it is `url`, this computer's Tailscale
   * address, saved by the owner before the gateway knew Tailscale on its computer: once
   * Tailscale stops serving it, it leads nowhere. Resolves to an error message, or "".
   */
  const forgetAddress = async (url) => {
    const now = await getRemoteAccess();
    setRemote(now);
    if (now.publicBaseUrl?.setByEnvironment || now.publicBaseUrl?.configured !== url) return "";
    return savePublicAddress(null, setRemote);
  };

  const read = async (why = "read") => {
    setWorking(why);
    setError("");
    setNotYet("");
    try {
      const before = host;
      const found = await getHostTailscale();
      if (why !== "check" || found.state !== "available" || found.blocked) {
        setHost(found);
        if (why === "read") setWantPublic(found.publicGateway === true);
        return;
      }
      const missing = !wanted
        ? found.servesGateway && t("access.remote.ownSetup.missingStillServes")
        : !found.servesGateway
          ? t("access.remote.ownSetup.missingNotServing")
          : wantPublic && !found.publicGateway
            ? t("access.remote.ownSetup.missingNotPublic")
            : !wantPublic && found.publicGateway && t("access.remote.ownSetup.missingStillPublic");
      if (missing) {
        setHost(found);
        return setNotYet(t("access.remote.ownSetup.runAndCheck", { missing }));
      }
      // Stopped by the owner's own command: a public address that was this one goes with it.
      if (!wanted && before?.servesGateway) setError(await forgetAddress(before.url));
      setRefused(null);
      setHost(found);
    } catch (cause) {
      setError(problem(cause, t("access.remote.ownSetup.lookForTsError")));
    } finally {
      setWorking("");
    }
  };
  useEffect(() => void read(), []);

  /** Run a change, then read what Tailscale does now; a refusal shows its command. */
  const change = async (why, run, fallback) => {
    setWorking(why);
    setError("");
    setNotYet("");
    setRefused(null);
    try {
      const before = host;
      const result = await run();
      const found = await getHostTailscale();
      if (result.ok) {
        // A public address that was this one goes once it is no longer served, before the
        // panel shows the result, which can close it.
        if (why === "stop" && before?.servesGateway) setError(await forgetAddress(before.url));
        setWantPublic(found.publicGateway === true);
      } else setRefused(result);
      setHost(found);
    } catch (cause) {
      setError(problem(cause, fallback));
    } finally {
      setWorking("");
    }
  };
  const publish = () =>
    change("publish", () => publishHostTailscale(wantPublic), t("access.remote.ownSetup.setupTsError"));
  const stop = () => {
    setConfirmingStop(false);
    return change("stop", () => unpublishHostTailscale(), t("access.remote.ownSetup.stopTsError"));
  };
  if (!host)
    return html`${error
      ? html`<p class="remote-access-problem" role="alert">${error}</p>
          <button type="button" class="btn-secondary" onClick=${() => read()}>${t("access.remote.tryAgain")}</button>`
      : html`<p class="remote-access-muted" role="status">${t("access.remote.ownSetup.lookingForTs")}</p>`}`;
  if (host.state !== "available")
    return html`<p class="remote-access-muted">
        ${host.reason}${host.state === "missing" && html`${" "}<${InstallTailscale} />`}
      </p>
      <div class="remote-access-buttons">
        <button type="button" class="btn-secondary" disabled=${Boolean(working)} onClick=${() => read("check")}>
          ${working === "check" ? t("access.remote.mcp.checking") : t("access.remote.ownSetup.checkAgain")}
        </button>
      </div>`;
  const busy = Boolean(working);
  // Public now, and the owner unticked it: the press takes the gateway off the Internet.
  const leaving = wanted && host.publicGateway && !wantPublic;
  const stopButton = html`<button
    type="button"
    class=${wanted ? "btn-secondary" : "btn-primary"}
    disabled=${busy}
    onClick=${() => setConfirmingStop(true)}
  >
    ${working === "stop" ? t("access.remote.ownSetup.stopping") : t("access.remote.ownSetup.stopServingBtn")}
  </button>`;
  return html`<p class="remote-access-muted">
      ${tRich("access.remote.ownSetup.foundDns", { dns: html`<code>${host.dnsName}</code>` })}
    </p>
    ${!wanted
      ? host.servesGateway
        ? html`<p class="remote-access-muted" role="status">
              ${tRich("access.remote.ownSetup.stillServes", {
                link: html`<${AddressLink} url=${host.url} />`,
                scope: host.funnel ? t("access.remote.ownSetup.scopeFunnel") : t("access.remote.ownSetup.scopeTailnet"),
              })}
            </p>
            <div class="remote-access-buttons">${stopButton}</div>`
        : null
      : html`${host.servesGateway
            ? html`<p class="remote-access-ok" role="status">
                <span aria-hidden="true">✓ </span>${tRich("access.remote.ownSetup.servingAt", {
                  link: html`<${AddressLink} url=${host.url} />`,
                  scope: host.publicGateway
                    ? t("access.remote.ownSetup.servingFunnel")
                    : host.publicMcp
                      ? t("access.remote.ownSetup.servingPublicMcp")
                      : t("access.remote.ownSetup.servingTailnetOnly"),
                })}
              </p>`
            : host.blocked
              ? html`<p class="remote-access-muted" role="status">${host.blocked}</p>`
              : html`<p class="remote-access-muted">
                  ${t("access.remote.ownSetup.setupHint")}
                </p>`}
          ${host.blocked && (host.taken ?? []).length > 0 && html`<${TakenPorts} host=${host} ports=${host.taken} />`}
          ${typeof host.port === "number" && host.port !== 443 && html`<${PortNote} host=${host} />`}
          ${!host.blocked &&
          html`<label class="remote-access-check">
            <input type="checkbox" checked=${wantPublic} disabled=${busy} onChange=${(event) => setWantPublic(event.currentTarget.checked)} />
            <span>${t("access.remote.ownSetup.funnelCheckLabel")}</span>
          </label>
          <p class="remote-access-muted">
            ${t("access.remote.ownSetup.mcpOwnChoice")}${" "}
            ${onState ? t("access.remote.ownSetup.chooseLastStep") : tRich("access.remote.ownSetup.chooseOnMcpPage", { link: html`<${PageLink} href=${MCP_PAGE}>${t("access.remote.ownSetup.mcpServerPage")}<//>` })}
          </p>`}
          ${leaving &&
          html`<p class="remote-access-muted">
            ${t("access.remote.ownSetup.leavingPublic")}
          </p>`}
          ${host.blocked
            ? html`<div class="remote-access-buttons">
                <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => read("check")}>
                  ${working === "check" ? t("access.remote.mcp.checking") : t("access.remote.ownSetup.checkAgain")}
                </button>
              </div>`
            : (!host.servesGateway || wantPublic !== host.publicGateway || (offerStop && host.servesGateway)) &&
              html`<div class="remote-access-buttons">
                ${(!host.servesGateway || wantPublic !== host.publicGateway) &&
                html`<button type="button" class="btn-primary" disabled=${busy} onClick=${publish}>
                  ${leaving
                    ? working === "publish"
                      ? t("access.remote.ownSetup.takingOff")
                      : t("access.remote.ownSetup.takeOffInternet")
                    : working === "publish"
                      ? t("access.remote.ownSetup.settingUp")
                      : t("access.remote.ownSetup.setItUpForMe")}
                </button>`}
                ${offerStop && host.servesGateway && stopButton}
              </div>`}`}
    ${refused &&
    html`<div class="remote-access-command">
      <p class="remote-access-problem" role="alert">${refused.reason}</p>
      ${refused.command &&
      html`<${CopyBlock} text=${refused.command} title=${t("access.devices.pair.copyCommand")} />
        <div class="remote-access-buttons">
          <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => read("check")}>
            ${working === "check" ? t("access.remote.mcp.checking") : t("access.remote.mcp.iveRunIt")}
          </button>
        </div>`}
    </div>`}
    ${notYet && html`<p class="remote-access-muted" role="status">${notYet}</p>`}
    ${error && html`<p class="remote-access-problem" role="alert">${error}</p>`}
    <${ConfirmModal}
      open=${confirmingStop}
      title=${t("access.remote.ownSetup.stopConfirmTitle")}
      body=${t("access.remote.ownSetup.stopConfirmBody", { url: host.url, extra: configured === host.url ? t("access.remote.ownSetup.stopConfirmPublicExtra") : "" })}
      confirmLabel=${t("access.remote.ownSetup.stopConfirmLabel")}
      destructive
      onConfirm=${stop}
      onCancel=${() => setConfirmingStop(false)}
    />`;
}

const STEP_NAMES = { get resolves() { return t("access.remote.ownSetup.stepName"); }, get certificate() { return t("access.remote.ownSetup.stepCert"); }, get answers() { return t("access.remote.ownSetup.stepAnswers"); } };

/** Whose address a public address that is not the owner's own domain is. */
const WAY_ADDRESSES = {
  get relay() { return t("access.remote.ownSetup.wayRelay"); },
  get tailnet() { return t("access.remote.ownSetup.wayTailnet"); },
  get host() { return t("access.remote.ownSetup.wayHost"); },
};

export function OwnAddress({ remote, setRemote, url, onUrl }) {
  const way = remote.publicBaseUrl?.way ?? null;
  const configured = (!way && remote.publicBaseUrl?.configured) || "";
  const value = url || configured;
  const [result, setResult] = useState(null);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const check = async (event) => {
    event.preventDefault();
    setWorking("check");
    setError("");
    setResult(null);
    try {
      setResult(await checkPublicAddress(value.trim()));
    } catch (cause) {
      setError(problem(cause, t("access.remote.ownSetup.checkAddrError")));
    } finally {
      setWorking("");
    }
  };
  const save = async () => {
    setWorking("save");
    setError("");
    try {
      const failed = await savePublicAddress(result.url, setRemote);
      if (failed) setError(failed);
    } catch (cause) {
      setError(problem(cause, t("access.remote.ownSetup.saveAddrError")));
    } finally {
      setWorking("");
    }
  };
  const busy = Boolean(working);
  if (remote.publicBaseUrl?.setByEnvironment)
    return html`<${SetByEnvironment} address=${remote.publicBaseUrl.configured} />`;
  return html`${way &&
    html`<p class="remote-access-muted">
        ${tRich("access.remote.ownSetup.publicIsOther", {
          link: html`<${AddressLink} url=${remote.publicBaseUrl.configured} />`,
          way: WAY_ADDRESSES[way] ?? t("access.remote.ownSetup.wayOther"),
        })}
      </p>`}
    <form class="remote-access-address" onSubmit=${check}>
      <label for="remote-access-own-url">${t("access.remote.ownSetup.publishLabel")}</label>
      <div class="remote-access-address-row">
        <input
          id="remote-access-own-url"
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://omnesis.example.org"
          value=${value}
          onInput=${(event) => {
            onUrl(event.currentTarget.value);
            setResult(null);
          }}
        />
        <button type="submit" class="btn-secondary" disabled=${busy || !value.trim()}>
          ${working === "check" ? t("access.remote.mcp.checking") : t("access.remote.ownSetup.checkIt")}
        </button>
      </div>
    </form>
    ${result &&
    html`<ul class="remote-access-checks" aria-label=${t("access.remote.ownSetup.checksAria")}>
      ${result.steps.map(
        (step) => html`<li key=${step.id} class=${step.ok ? "is-ok" : "is-failed"}>
          <span class="remote-access-check-mark" aria-hidden="true">${step.ok ? "✓" : "✗"}</span>
          <span><strong>${STEP_NAMES[step.id] ?? step.id}</strong> ${step.detail}</span>
        </li>`,
      )}
      <li class="is-unknown">
        <span class="remote-access-check-mark" aria-hidden="true">?</span>
        <span>
          <strong>${t("access.remote.ownSetup.fromInternet")}</strong> ${t("access.remote.ownSetup.fromInternetDetail")}
        </span>
      </li>
    </ul>`}
    ${result?.ok &&
    (result.url === configured
      ? html`<p class="remote-access-ok" role="status"><span aria-hidden="true">✓ </span>${t("access.remote.ownSetup.usesThisAddress")}</p>`
      : html`<div class="remote-access-buttons">
          <button type="button" class="btn-primary" disabled=${busy} onClick=${save}>
            ${working === "save" ? t("access.remote.ownSetup.saving") : t("access.remote.ownSetup.useThisAddress")}
          </button>
        </div>`)}
    ${error && html`<p class="remote-access-problem" role="alert">${error}</p>`}`;
}
