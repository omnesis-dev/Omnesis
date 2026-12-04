// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Where the gateway's MCP server answers, at home and away. The last step of
// the Connectivity setup, the MCP server page behind the summary, and the
// summary's own lines all read GET /admin/remote-access: `localMcp`, where the
// plain address for agents on this computer stands, and `mcpAddresses`, one
// row per address with where MCP answers there now, the choices it offers and
// whether that way in is set up.
//
// At home, agents on this computer always connect (see at-home.js), and the
// owner chooses whether agents on the home network may sign in; it starts off.
// Away from home, a Tailscale address can keep MCP to the owner's Tailscale
// network or put it on the Internet too; the relay and the owner's own domain
// are on or off. Letting MCP answer further asks for the passkey where the
// gateway requires it; narrowing it never does. Putting MCP on the Internet
// through Tailscale on this computer runs Tailscale Funnel; when the gateway
// may not, the command to run is shown with a check under it.

import { html } from "htm/preact";
import { t, tRich } from "../../lib/i18n.js";
import { useState } from "preact/hooks";
import { CopyBlock } from "../../components/copy-button.js";
import { getRemoteAccess, updateRemoteAccess } from "../../lib/remote-access-api.js";
import { PageLink, TAILSCALE_PAGE } from "./manage.js";
import { HOME_NETWORK_DOCS, HOME_NETWORK_WARNINGS, Parts, localMcpLine } from "./at-home.js";
import { BackButton, StepFrame, nextLabel } from "./step-frame.js";

/** How each address is named, in the setup's words. */
export const MCP_ADDRESS_LABELS = {
  get home() { return t("access.remote.mcp.addr.home"); },
  get relay() { return t("access.remote.mcp.addr.relay"); },
  get tailnet() { return t("access.remote.mcp.addr.tailnet"); },
  get host() { return t("access.remote.mcp.addr.host"); },
  get domain() { return t("access.remote.mcp.addr.domain"); },
};

/** How each choice is named. */
const REACH_LABELS = {
  get off() { return t("access.remote.mcp.reach.off"); },
  get private() { return t("access.remote.mcp.reach.private"); },
  get public() { return t("access.remote.mcp.reach.public"); },
  get on() { return t("access.remote.mcp.reach.on"); },
};

/** How far MCP answers on an address, as the summary says it. */
export const REACH_DETAILS = {
  get private() { return t("access.remote.mcp.detail.private"); },
  get public() { return t("access.remote.mcp.detail.public"); },
};

/** What the MCP server's page and the setup's step say under their heading. */
export const MCP_BLURB =
  "Agents like Claude Code, Codex or ChatGPT connect to an MCP address. Agents on this computer always can; choose for your home network and for each address away from home.";

/** The addresses away from home that exist right now, in the gateway's order. */
export function mcpRows(remote) {
  return (remote?.mcpAddresses ?? []).filter((row) => row.available && row.id !== "home");
}

/** The home network's row, or null where the gateway listens on this computer alone. */
export function homeRow(remote) {
  return (remote?.mcpAddresses ?? []).find((row) => row.id === "home") ?? null;
}

/** The address for agents on this computer: not a choice here, but where it stands. */
function ThisComputer({ localMcp }) {
  const line = localMcpLine(localMcp);
  return html`<div class=${`remote-access-mcp-row${line.mark === "on" ? " is-on" : ""}`}>
    <span class="remote-access-option-text"><strong>${t("access.remote.mcp.thisComputer")}</strong></span>
    <small class=${line.mark === "warn" ? "remote-access-problem" : ""} role=${line.mark === "warn" ? "alert" : null}>
      <${Parts} parts=${line.detail} />
    </small>
  </div>`;
}

/** Whether agents on the home network may sign in, with what that means before it is chosen. */
function HomeNetwork({ row, reach, disabled, onChoose }) {
  if (!row)
    return html`<div class="remote-access-mcp-row">
      <span class="remote-access-option-text"><strong>${MCP_ADDRESS_LABELS.home}</strong></span>
      <small>${t("access.remote.mcp.localhostOnly")}</small>
    </div>`;
  const addresses = row.urls ?? (row.url ? [row.url] : []);
  return html`<fieldset class=${`remote-access-mcp-row${reach === "off" ? "" : " is-on"}`}>
    <legend class="remote-access-option-text">
      <strong>${MCP_ADDRESS_LABELS.home}</strong>
      ${reach === "on" && addresses.length > 0
        ? addresses.map((url) => html`<small key=${url}><code>${endpoint(url)}</code></small>`)
        : html`<small>${t("access.remote.mcp.homePairNote")}</small>`}
    </legend>
    <div class="remote-access-choices is-compact">
      ${row.choices.map(
        (choice) => html`<label key=${choice} class=${`remote-access-choice${reach === choice ? " is-on" : ""}`}>
          <input
            type="radio"
            name="remote-access-mcp-home"
            value=${choice}
            checked=${reach === choice}
            disabled=${disabled || (choice === "on" && !row.available)}
            onChange=${() => onChoose(choice)}
          />
          <span class="remote-access-option-text"><strong>${choice === "on" ? t("access.remote.mcp.agentsMaySignIn") : t("access.remote.mcp.reach.off")}</strong></span>
        </label>`,
      )}
    </div>
    ${!row.available &&
    html`<small>${t("access.remote.mcp.noHomeAddress")}</small>`}
    ${reach === "off" &&
    row.available &&
    html`<small>${t("access.remote.mcp.beforeAllow")}</small>
      <ul class="remote-access-warnings">
        ${HOME_NETWORK_WARNINGS.map((warning) => html`<li key=${warning}>${warning}</li>`)}
      </ul>
      <small><a href=${HOME_NETWORK_DOCS} target="_blank" rel="noopener noreferrer">${t("access.remote.mcp.homeDocs")}</a></small>`}
  </fieldset>`;
}

/** The choice's name: the relay is reachable from the Internet anyway, so it is simply on. */
const choiceLabel = (row, reach) => (row.id === "relay" && reach === "public" ? t("access.remote.mcp.reach.on") : REACH_LABELS[reach]);

/** The MCP endpoint at an address's origin. */
const endpoint = (url) => (url ? `${url.replace(/\/$/u, "")}/mcp` : null);

/** Whether an address names a port, which agents that connect only on 443 cannot use. */
const hasPort = (url) => {
  try {
    return new URL(url).port !== "";
  } catch {
    return false;
  }
};

/** Said wherever an address on a port other than 443 offers MCP. */
export function PortCaveat({ url }) {
  return tRich("access.remote.mcp.portCaveat", { url: html`<code>${endpoint(url)}</code>` });
}

/** What a choice means beyond its name, where that is not obvious. */
function ChoiceNote({ row, reach }) {
  if (reach === "public" && row.id === "host")
    return html`<small>
      ${t("access.remote.mcp.hostPublicNote")}
    </small>`;
  if (reach === "public" && row.id === "tailnet")
    return html`<small>
      ${t("access.remote.mcp.tailnetPublicNote")}${row.opening
        ? html`${" "}${tRich("access.remote.mcp.tailnetOpening", { link: html`<${PageLink} href=${TAILSCALE_PAGE}>${t("access.remote.mcp.tailnetDeviceLink")}<//>` })}`
        : null}
    </small>`;
  return null;
}

/** One card per address away from home, with where MCP answers there, changed in place. */
export function McpChoice({ remote, setRemote }) {
  // The choice being saved: `{ id, reach }`.
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState("");
  // What Tailscale on this computer refused to change: `{ reason, command }`.
  const [refused, setRefused] = useState(null);
  const [checking, setChecking] = useState(false);
  const rows = mcpRows(remote);
  const choose = async (id, reach) => {
    setSaving({ id, reach });
    setError("");
    setRefused(null);
    try {
      const { mcpRefusal, ...state } = await updateRemoteAccess({ mcp: { [id]: reach } });
      setRemote(state);
      if (mcpRefusal) setRefused({ ...mcpRefusal, id, reach });
    } catch (cause) {
      setError((cause?.stepUp === true && cause.message) || cause?.serverMessage || t("access.remote.devices.saveError"));
    } finally {
      setSaving(null);
    }
  };
  const check = async () => {
    setChecking(true);
    setError("");
    try {
      const state = await getRemoteAccess();
      setRemote(state);
      const row = state.mcpAddresses?.find((entry) => entry.id === refused.id);
      if (row?.reach === refused.reach) setRefused(null);
      else setError(t("access.remote.mcp.checkStillSame"));
    } catch (cause) {
      setError(cause?.serverMessage || t("access.remote.mcp.checkError"));
    } finally {
      setChecking(false);
    }
  };
  const home = homeRow(remote);
  return html`<div class="remote-access-mcp">
    <h4 class="remote-access-mcp-group">${t("access.remote.mcp.atHome")}</h4>
    <${ThisComputer} localMcp=${remote?.localMcp} />
    <${HomeNetwork}
      row=${home}
      reach=${saving?.id === "home" ? saving.reach : home?.reach}
      disabled=${Boolean(saving) || checking}
      onChoose=${(reach) => choose("home", reach)}
    />
    <h4 class="remote-access-mcp-group">${t("access.remote.mcp.awayFromHome")}</h4>
    ${rows.length === 0 && html`<p class="remote-access-muted">${t("access.remote.mcp.noAwayAddress")}</p>`}
    ${rows.map((row) => {
      const reach = saving?.id === row.id ? saving.reach : row.reach;
      return html`<fieldset key=${row.id} class=${`remote-access-mcp-row${reach === "off" ? "" : " is-on"}`}>
        <legend class="remote-access-option-text">
          <strong>${MCP_ADDRESS_LABELS[row.id] ?? row.id}</strong>
          ${endpoint(row.url) && html`<small><code>${endpoint(row.url)}</code></small>`}
        </legend>
        <div class="remote-access-choices is-compact">
          ${row.choices.map(
            (choice) => html`<label key=${choice} class=${`remote-access-choice${reach === choice ? " is-on" : ""}`}>
              <input
                type="radio"
                name=${`remote-access-mcp-${row.id}`}
                value=${choice}
                checked=${reach === choice}
                disabled=${Boolean(saving) || checking}
                onChange=${() => choose(row.id, choice)}
              />
              <span class="remote-access-option-text"><strong>${choiceLabel(row, choice)}</strong></span>
            </label>`,
          )}
        </div>
        <${ChoiceNote} row=${row} reach=${reach} />
        ${reach !== "off" &&
        hasPort(row.url) &&
        html`<small>${t("access.remote.mcp.port443Short")}</small>`}
        ${refused?.id === row.id &&
        html`<div class="remote-access-command">
          <p class="remote-access-problem" role="alert">${refused.reason}</p>
          ${refused.command &&
          html`<${CopyBlock} text=${refused.command} title=${t("access.devices.pair.copyCommand")} />
            <div class="remote-access-buttons">
              <button type="button" class="btn-secondary" disabled=${checking} onClick=${check}>
                ${checking ? t("access.remote.mcp.checking") : t("access.remote.mcp.iveRunIt")}
              </button>
            </div>`}
        </div>`}
      </fieldset>`;
    })}
    ${error && html`<p class="remote-access-problem" role="alert">${error}</p>`}
  </div>`;
}

/** The setup's last step: where agents may reach the MCP server. */
export function McpStep({ flow, steps, headingRef, error, onStep, onNext, onCancel, onBack, last, finishing, remote, setRemote }) {
  return html`<${StepFrame}
    flow=${flow}
    steps=${steps}
    heading=${t("access.remote.mcp.stepHeading")}
    blurb=${t("access.remote.mcp.blurb")}
    headingRef=${headingRef}
    error=${error}
    onStep=${onStep}
    onCancel=${onCancel}
    actions=${html`<${BackButton} onBack=${onBack} disabled=${finishing} />
      <button type="button" class="btn-primary" disabled=${finishing} onClick=${onNext}>
        ${finishing ? t("access.remote.devices.finishing") : nextLabel(last)}
      </button>`}
  >
    <${McpChoice} remote=${remote} setRemote=${setRemote} />
  <//>`;
}
