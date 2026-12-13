// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Settings → Connectivity: what is on and what is not, one line each with a
// tick or a dash, in the guided setup's order — the account, every way in from
// away from home, where agents may reach the MCP server, and the answer for new
// devices where there is one to give. Each line opens its own page to set it up
// or manage it, the MCP section one page for all three of its lines, the order
// and the answer for new devices change in place, and
// the guided setup can be walked from here at will.

import { html } from "htm/preact";
import { t, tRich } from "../../lib/i18n.js";
import { relayInviteOnly, relaySignupClosed } from "../../lib/cloud-relay-api.js";
import { relayPhase, relayEstablished } from "../relay.js";
import { tailscalePhase } from "../tailscale.js";
import { DevicesChoice, devicePolicies } from "./devices-step.js";
import { FirstChoice } from "./connection-step.js";
import { ACCOUNT_PAGE, AddressLink, HOST_TAILSCALE_PAGE, MCP_PAGE, OWN_ADDRESS_PAGE, RELAY_PAGE, TAILSCALE_PAGE } from "./manage.js";
import { MCP_ADDRESS_LABELS, REACH_DETAILS, homeRow, mcpRows } from "./mcp.js";
import { Parts, homeNetworkLine, localMcpLine } from "./at-home.js";
import { useHostTailscale } from "./own-setup.js";
import { accountState, listSentence } from "./model.js";
import { unfinishedReason } from "./account-step.js";

/** The account line: `[mark, title, detail]` by what step 1 shows. */
function accountItem(state) {
  const map = {
    loading: ["off", t("access.remote.account.loadingHeading"), t("access.remote.loading")],
    unavailable: ["off", t("access.remote.summary.account.unavailableTitle"), t("access.remote.summary.account.unavailableDetail")],
    none: ["off", t("access.remote.summary.account.noneTitle"), t("access.remote.summary.account.noneDetail")],
    waiting: ["warn", t("access.remote.summary.account.waitingTitle"), t("access.remote.summary.account.waitingDetail")],
    registering: ["warn", t("access.remote.account.registeringHeading"), t("access.remote.summary.account.registeringDetail")],
    linking: ["warn", t("access.remote.account.linkingHeading"), t("access.remote.account.linkingBlurb")],
    failed: ["warn", t("access.remote.summary.account.failedTitle"), t("access.remote.summary.account.failedDetail")],
    unfinished: ["warn", t("access.remote.account.unfinishedHeading"), t("access.remote.summary.account.unfinishedDetail")],
    linked: ["on", t("access.remote.summary.account.linkedTitle"), t("access.remote.summary.account.linkedDetail")],
    enrolled: ["warn", t("access.remote.summary.account.enrolledTitle"), t("access.remote.summary.account.enrolledDetail")],
  };
  return map[state];
}

/** The Tailscale device's line while it is on but not connected. */
const TAILSCALE_PENDING = {
  get "needs-sign-in"() { return t("access.remote.summary.tsNeedsSignIn"); },
  get "needs-approval"() { return t("access.remote.summary.tsNeedsApproval"); },
  get starting() { return t("access.remote.summary.tsStarting"); },
};

const MARKS = { on: "✓", off: "–", warn: "!" };

/**
 * One line of the summary: a tick when it is on, a dash when it is off, a bang
 * when it needs you, and `action`, the way to manage that one thing.
 */
function Item({ mark, title, detail = null, action = null }) {
  return html`<li class=${`remote-access-item is-${mark}`}>
    <span class="remote-access-mark" aria-hidden="true">${MARKS[mark]}</span>
    <span class="remote-access-item-text">
      <span class="remote-access-item-title">${title}</span>
      ${detail && html`<span class="remote-access-item-detail">${detail}</span>`}
    </span>
    ${action}
  </li>`;
}

/** The quiet link on one line that opens that thing's own page: "Manage" when it is on, "Set up" when not. */
function ItemManage({ href, label, on = true, onManage }) {
  return html`<button type="button" class="remote-access-item-action" aria-label=${label} onClick=${() => onManage(href)}>
    ${on ? t("access.remote.summary.manage") : t("access.remote.summary.setUp")}
  </button>`;
}

/** One section of the summary; `action`, when there is one, sits beside its title. */
function Row({ title, children, action = null }) {
  return html`<div class="remote-access-row">
    <div class="remote-access-row-text">
      <div class="remote-access-row-head">
        <h4>${title}</h4>
        ${action}
      </div>
      ${children}
    </div>
  </div>`;
}

export function Summary({ remote, setRemote, relay, tailscale, headingRef, onStart, onManage }) {
  const host = useHostTailscale();
  const relayStatus = relay?.status;
  const relayPhaseNow = relayPhase(relayStatus);
  const relayReady = relayEstablished(relayPhaseNow);
  const relayOn = relayReady && relayStatus.enabled === true;
  const tailscaleState = tailscale?.state;
  const tailscaleOn = tailscaleState?.enabled === true;
  const tailscaleNow = tailscalePhase(tailscaleState);
  // A public address that is the relay's or a Tailscale name is shown on that way's row.
  const ownAddress = remote.publicBaseUrl?.way ? null : remote.publicBaseUrl?.configured;
  const hostServes = host?.state === "available" && host.servesGateway;
  const policies = devicePolicies(relay, tailscale);
  // New devices has an answer to give only while one can ask to join: by signing in with the
  // linked account, or from the Tailscale network. Otherwise pairing codes are the only way in,
  // which Settings, Devices explains, so the section is left out.
  const applies = policies.relayLinked || policies.tailscaleOn;
  const accountNow = accountState(relayStatus);
  const [accountMark, accountTitle, plainDetail] = accountItem(accountNow);
  // Before any account, the line says up front that creating one needs an invite, or that
  // none can be created for now.
  const accountDetail =
    accountNow === "none" && relaySignupClosed(relayStatus)
      ? t("access.remote.summary.closedPrefix", { detail: plainDetail })
      : accountNow === "none" && relayInviteOnly(relayStatus)
        ? t("access.remote.summary.invitePrefix", { detail: plainDetail })
        : accountNow === "unfinished"
          ? `${unfinishedReason(relayStatus)} ${plainDetail}`
          : plainDetail;
  const google = !relayStatus?.account?.linked && relayStatus?.google?.linked;
  const mcp = mcpRows(remote);
  const mcpOn = mcp.filter((row) => row.reach !== "off");
  // The device's own address is on the Tailscale network only; its public address carries MCP alone.
  const tailscalePublic = tailscaleState?.public?.state === "on";
  const accountOn = accountMark === "on" || accountState(relayStatus) === "enrolled";
  const anything = accountOn || tailscaleOn || relayOn || hostServes || Boolean(ownAddress);
  const thisComputer = localMcpLine(remote.localMcp);
  const homeNetwork = homeNetworkLine(homeRow(remote));
  const joinWays = [policies.relayLinked && t("access.remote.summary.joinDevicesAccount"), policies.tailscaleOn && t("access.remote.summary.joinDevicesTailscale")].filter(Boolean);

  return html`<div class="remote-access-summary">
    <div class="access-wizard-copy">
      <h3 ref=${headingRef} tabIndex="-1">${t("access.remote.summary.heading")}</h3>
      <p>${t("access.remote.summary.subtitle")}</p>
    </div>
    ${relay &&
    html`<${Row} title=${t("access.remote.summary.rowAccount")}>
      <ul class="remote-access-items">
        <${Item}
          mark=${accountMark}
          title=${accountMark === "on" && google ? t("access.remote.summary.linkedWithGoogle") : accountTitle}
          detail=${accountDetail}
          action=${accountState(relayStatus) !== "unavailable" &&
          html`<${ItemManage} href=${ACCOUNT_PAGE} label=${t("access.remote.summary.rowAccount")} on=${accountOn} onManage=${onManage} />`}
        />
      </ul>
    <//>`}
    <${Row} title=${t("access.remote.summary.rowRemote")}>
      <ul class="remote-access-items">
        ${tailscale &&
        html`<${Item}
          mark=${!tailscaleOn ? "off" : tailscaleNow === "connected" ? "on" : "warn"}
          title=${t("access.remote.mcp.addr.tailnet")}
          detail=${!tailscaleOn
            ? t("access.remote.summary.off")
            : tailscaleNow === "connected"
              ? html`${tailscaleState.node?.dnsName
                  ? html`<${AddressLink} url=${`https://${tailscaleState.node.dnsName}`} />${tailscaleState.certificate?.source === "tailscale" ? t("access.remote.summary.trustedCertSuffix") : ""}`
                  : tailscaleState.deviceName}${tailscalePublic
                  ? t("access.remote.summary.tsPublic")
                  : t("access.remote.summary.tsPrivate")}`
              : (TAILSCALE_PENDING[tailscaleNow] ?? t("access.remote.summary.tsNeedsAttention"))}
          action=${html`<${ItemManage} href=${TAILSCALE_PAGE} label=${t("access.remote.mcp.addr.tailnet")} on=${tailscaleOn} onManage=${onManage} />`}
        />`}
        ${relay &&
        html`<${Item}
          mark=${!relayOn ? "off" : relayPhaseNow === "connected" ? "on" : "warn"}
          title=${t("access.remote.mcp.addr.relay")}
          detail=${!relayReady
            ? t("access.remote.summary.relayNeedsAccount")
            : !relayOn
              ? t("access.remote.summary.off")
              : relayPhaseNow === "connected"
                ? relayStatus.hostname
                  ? tRich("access.remote.summary.relayConnectedUrl", { link: html`<${AddressLink} url=${`https://${relayStatus.hostname}`} />` })
                  : t("access.remote.summary.relayConnectedPlain")
                : t("access.remote.summary.reconnecting")}
          action=${html`<${ItemManage} href=${RELAY_PAGE} label=${t("access.remote.mcp.addr.relay")} on=${relayOn} onManage=${onManage} />`}
        />`}
        ${host?.state !== "unsupported" &&
        html`<${Item}
          mark=${hostServes ? "on" : "off"}
          title=${t("access.remote.mcp.addr.host")}
          detail=${hostServes
            ? html`<${AddressLink} url=${host.url} />${host.publicGateway
                ? t("access.remote.summary.hostPublic")
                : host.publicMcp
                  ? t("access.remote.summary.tsPublic")
                  : t("access.remote.summary.tsPrivate")}`
            : !host
              ? t("access.remote.summary.checking")
              : host.state === "available"
                ? t("access.remote.summary.hostAvailable")
                : host.state === "missing"
                  ? t("access.remote.summary.hostMissing")
                  : host.state === "stopped"
                    ? t("access.remote.summary.hostStopped")
                    : t("access.remote.summary.hostError")}
          action=${html`<${ItemManage} href=${HOST_TAILSCALE_PAGE} label=${t("access.remote.mcp.addr.host")} on=${hostServes} onManage=${onManage} />`}
        />`}
        <${Item}
          mark=${ownAddress ? "on" : "off"}
          title=${t("access.remote.mcp.addr.domain")}
          detail=${ownAddress ? html`<${AddressLink} url=${ownAddress} />.` : t("access.remote.summary.none")}
          action=${html`<${ItemManage} href=${OWN_ADDRESS_PAGE} label=${t("access.remote.summary.ownDomainLabel")} on=${Boolean(ownAddress)} onManage=${onManage} />`}
        />
      </ul>
      ${tailscaleOn && relayOn && html`<${FirstChoice} remote=${remote} setRemote=${setRemote} />`}
    <//>
    <${Row}
      title=${t("access.remote.summary.rowMcp")}
      action=${html`<${ItemManage}
        href=${MCP_PAGE}
        label=${t("access.remote.ownPages.mcpTitle")}
        on=${thisComputer.mark !== "off" || homeNetwork.mark === "on" || mcpOn.length > 0}
        onManage=${onManage}
      />`}
    >
      <ul class="remote-access-items">
        <${Item} mark=${thisComputer.mark} title=${t("access.remote.mcp.thisComputer")} detail=${html`<${Parts} parts=${thisComputer.detail} />`} />
        <${Item}
          mark=${homeNetwork.mark}
          title=${MCP_ADDRESS_LABELS.home}
          detail=${html`<${Parts} parts=${homeNetwork.detail} />`}
        />
        <${Item}
          mark=${mcpOn.length > 0 ? "on" : "off"}
          title=${t("access.remote.mcp.awayFromHome")}
          detail=${mcp.length === 0
            ? t("access.remote.summary.noAwayAddressYet")
            : mcpOn.length > 0
              ? t("access.remote.summary.mcpOn", {
                  list: listSentence(
                    mcpOn.map((row) => {
                      const label = MCP_ADDRESS_LABELS[row.id] ?? row.id;
                      return REACH_DETAILS[row.reach] && row.id !== "relay" ? `${label} (${REACH_DETAILS[row.reach]})` : label;
                    }),
                  ),
                })
              : t("access.remote.summary.mcpAllOff")}
        />
      </ul>
    <//>
    ${applies &&
    html`<${Row} title=${t("access.remote.summary.rowNewDevices")}>
      <p class="remote-access-row-hint">
        ${t("access.remote.summary.newDevicesHint", { ways: joinWays.join(t("access.remote.summary.andJoiner")) })}
      </p>
      <${DevicesChoice} relay=${relay} tailscale=${tailscale} name="remote-access-summary-policy" />
    <//>`}
    <div class="remote-access-buttons">
      <button type="button" class="btn-secondary" onClick=${() => onStart(anything ? "review" : "setup")}>
        ${anything ? t("access.remote.summary.runAgain") : t("access.remote.summary.setUpStepByStep")}
      </button>
    </div>
  </div>`;
}
