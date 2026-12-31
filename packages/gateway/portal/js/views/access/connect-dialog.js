// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The dialog that connects an OAuth-capable MCP client: the MCP server address
// to paste into the client, then the short code the client's authorization
// window shows once it has registered. A matching code opens that pending
// request on its own page for review.
//
// The dialog is mounted only while it is open and only where OAuth is
// configured, so `oauth` is always a live address here.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import { listDevices, lookupAccessAuthorization, pairDevice } from "../../api.js";
import { CopyIconButton } from "../../components/copy-button.js";
import { Modal } from "../../components/modal.js";
import { navigate } from "../../lib/router.js";
import { authorizationStatusNotice } from "./authorization.js";
import {
  CERTIFICATE_DOWNLOAD,
  PUBLISH_DOCS,
  agentSetups,
  harnessAddresses,
  reconnectableHarnessDevices,
  mainAddressCertificate,
  mainCertificatePending,
  servesUntrustedCertificate,
} from "./client-setup.js";
import { NO_RELAY, NO_TAILSCALE } from "./public-address.js";
import {
  AGENT_LOCATIONS,
  LOCATION_LABELS,
  awayChoices,
  homeAddresses,
  initialLocation,
  locationHarnessAddress,
  locationOauth,
  machineAddress,
  machineProblem,
} from "./agent-location.js";
import { AgentIcon } from "./agent-brand.js";
import { CONNECTIVITY_PAGE, OWN_ADDRESS_PAGE } from "../remote-access/manage.js";
import { HOME_NETWORK_DOCS, HOME_NETWORK_WARNINGS } from "../remote-access/at-home.js";
import { updateRemoteAccess } from "../../lib/remote-access-api.js";
import { t } from "../../lib/i18n.js";
import { errorMessage } from "./shared.js";

/**
 * Why a code the gateway does hold cannot be opened for review.
 *
 * A lapsed request keeps its pending status until the gateway sweeps it — the
 * expiry is a moment, not a state — so the clock is what tells the owner their
 * code went stale, and the status only speaks for a request somebody already
 * decided.
 */
function unusableCodeReason(request, now = Date.now()) {
  if (request.expiresAt <= now) {
    return t("access.connect.codeExpired");
  }
  return authorizationStatusNotice(request.status);
}

/** The warning mark on an agent card that cannot reach this gateway's address. */
const WARNING_GLYPH = html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><path d="M12 9v4M12 17h.01" /></svg>`;

function ExternalLink({ href, children }) {
  return html`<a href=${href} target="_blank" rel="noopener noreferrer">${children}</a>`;
}

/** A card's note: text parts, command names in code, links to the docs, and pages of the portal. */
function NoteText({ parts }) {
  return parts.map((part) => {
    if (typeof part === "string") return part;
    if (part.href) return html`<${ExternalLink} href=${part.href}>${part.text}<//>`;
    if (part.route)
      return html`<a
        href=${part.route}
        onClick=${(event) => {
          event.preventDefault();
          navigate(part.route);
        }}
      >${part.text}</a>`;
    return html`<code>${part.code}</code>`;
  });
}

/**
 * For an agent that only accepts a certificate from an authority it trusts,
 * where this gateway serves one it will not accept, and how to give the
 * gateway one. An agent that can be told to trust an mkcert root, but not a
 * self-signed certificate, is pointed at mkcert as well.
 */
function TrustedCertificateNotice({ agent, certificate }) {
  const kinds = agent.certificateTrust?.kinds ?? [];
  const selfSigned = certificate?.kind === "self-signed";
  const refusesSelfSigned = selfSigned && !kinds.includes("self-signed");
  const offersMkcert = selfSigned && kinds.includes("mkcert");
  return html`<div class="access-agent-public is-warning" role="alert">
    <p>
      <strong>${t("access.connect.certNotTrusted")}</strong>${" "}
      ${refusesSelfSigned
        ? t("access.connect.cannotTrustSelfSigned", { name: agent.name })
        : t("access.connect.needsTrustedCert", {
            needsTrustedCertificate: agent.needsTrustedCertificate,
            certKind: selfSigned ? t("access.connect.certKindSelfSigned") : t("access.connect.certKindServed"),
          })}
    </p>
    <p>
      <${ExternalLink} href=${PUBLISH_DOCS.certificates}>${t("access.connect.giveTailscaleCert")}<//>${offersMkcert ? ", " : t("access.connect.orWord")}<a
        href=${OWN_ADDRESS_PAGE}
        onClick=${(event) => {
          event.preventDefault();
          navigate(OWN_ADDRESS_PAGE);
        }}
      >${t("access.connect.useOwnDomain")}</a>${offersMkcert
        ? html`${t("access.connect.orComma")}<${ExternalLink} href=${PUBLISH_DOCS.certificates}>${t("access.connect.mintMkcertCert")}<//>${t("access.connect.trustsWithOneSetting", { name: agent.name })}`
        : ""}.
    </p>
  </div>`;
}

/**
 * For an agent that only accepts a publicly trusted certificate, while the
 * address it would dial is still getting one: nothing for the owner to do but
 * wait, and the page looks again by itself.
 */
function CertificatePendingNotice({ agent }) {
  return html`<div class="access-agent-public" role="status">
    <p>
      <strong>${t("access.connect.certPendingTitle")}</strong>${" "}
      ${t("access.connect.certPendingBody", { name: agent.name })}
    </p>
  </div>`;
}

/**
 * The setting that makes an agent trust this gateway's certificate, to run
 * before the agent's own commands. The file is on the gateway's machine.
 */
function CertificateTrustStep({ agent }) {
  const step = agent.trustStep;
  return html`<div class="access-agent-trust">
    ${step.download
      ? html`<span class="access-agent-trust-label">${step.label}</span>
          <p>
            <a class="btn-secondary access-agent-download" href=${CERTIFICATE_DOWNLOAD} download=${step.download}>${t("access.connect.downloadCert")}</a>
            ${" "}${t("access.connect.saveHomePrefix")}<code>${step.download}</code>${t("access.connect.saveHomeSuffix", { name: agent.name })}
          </p>
          ${step.authority &&
          html`<p>
            ${t("access.connect.mkcertAuthorityNote")}
          </p>`}
          <${AgentCommand} agent=${agent} command=${step} />`
      : html`<${AgentCommand} agent=${agent} command=${step} labelled />`}
    <p>
      ${t("access.connect.ensureEnvPrefix")}<code>${step.variable}</code>${t("access.connect.ensureEnvSuffix", { name: agent.name })}${" "}
      <${ExternalLink} href=${PUBLISH_DOCS.trust}>${t("access.connect.trustingCertDocs")}<//>.
    </p>
  </div>`;
}

/** A phrase as the start of a sentence, where nothing leads into it. */
const sentenceStart = (phrase) => phrase.charAt(0).toLocaleUpperCase() + phrase.slice(1);

/**
 * For an agent on another computer at home that cannot trust the certificate
 * this gateway serves there: said before anything else, with what works
 * instead. Running the agent on this computer needs no certificate at all; an
 * address away from home has one the agent trusts.
 */
function HomeTrustNotice({ agent, certificate, onLocation, machinePlain }) {
  const kinds = agent.certificateTrust?.kinds ?? [];
  const selfSigned = certificate?.kind === "self-signed";
  const offersMkcert =
    selfSigned && kinds.includes("mkcert") && !agent.certificateTrust?.gatewayComputerOnly;
  return html`<div class="access-agent-public is-warning" role="alert">
    <p>
      <strong>${t("access.connect.homeCantConnect", { name: agent.name })}</strong>${" "}
      ${agent.certificateTrust?.gatewayComputerOnly
        ? t("access.connect.homeGatewayComputerOnly")
        : selfSigned && !kinds.includes("self-signed")
          ? t("access.connect.homeNoSelfSigned")
          : t("access.connect.homeUnknownAuthority")}
    </p>
    <p>
      ${machinePlain &&
      html`${t("access.connect.homeIfCanRunOnMachine", { name: agent.name })}${" "}
        <button type="button" class="access-link-button" onClick=${() => onLocation("machine")}>${t("access.connect.chooseOnThisComputer")}</button>${t("access.connect.thatAddressNeedsNoCert")}${" "}`}${offersMkcert
        ? html`${machinePlain ? t("access.connect.orPrefix") : ""}<${ExternalLink} href=${PUBLISH_DOCS.certificates}>${machinePlain ? t("access.connect.giveMkcertCert") : sentenceStart(t("access.connect.giveMkcertCert"))}<//>${t("access.connect.trustsWithOneSetting", { name: agent.name })}.${" "}`
        : ""}${t(machinePlain || offersMkcert ? "access.connect.otherwiseFromAway" : "access.connect.onlyFromAway")}${" "}
      <a
        href=${CONNECTIVITY_PAGE}
        onClick=${(event) => {
          event.preventDefault();
          navigate(CONNECTIVITY_PAGE);
        }}
      >${t("access.connect.settingsConnectivity")}</a>.
    </p>
  </div>`;
}

/**
 * For a managed integration at an address the gateway's certificate does not
 * name: its command would use up the code and then refuse the certificate.
 * `elsewhere` says an address away from home would do instead.
 */
function UnnamedAddressNotice({ agent, pickAnother, elsewhere, onLocation }) {
  return html`<div class="access-agent-public is-warning" role="alert">
    <p>
      <strong>${t("access.connect.unnamedTitle", { name: agent.name })}</strong>${" "}
      ${t("access.connect.unnamedBody", { host: agent.unnamedHost })}
    </p>
    <p>
      ${pickAnother
        ? t("access.connect.unnamedPickAnother")
        : elsewhere
          ? html`<button type="button" class="access-link-button" onClick=${() => onLocation("away")}>${t("access.connect.unnamedElsewhere")}</button>`
          : html`<${ExternalLink} href=${PUBLISH_DOCS.certificates}>${t("access.connect.unnamedFix")}<//>`}
    </p>
  </div>`;
}

/**
 * A notice's text: strings, a bold lead, links to the docs, and links to
 * another page of the portal.
 */
function NoticeText({ parts }) {
  return parts.map((part) => {
    if (typeof part === "string") return part;
    if (part.strong) return html`<strong>${part.strong}</strong>`;
    if (part.href) return html`<${ExternalLink} href=${part.href}>${part.text}<//>`;
    return html`<a
      href=${part.route}
      onClick=${(event) => {
        event.preventDefault();
        navigate(part.route);
      }}
    >${part.text}</a>`;
  });
}

/**
 * What the selected address means for an agent: whether it can reach it, and
 * what to do when it cannot. The wording is `hostedClientAddress`'s and
 * `localClientAddress`'s, the same for every agent in the same situation.
 */
function AddressNotice({ agent }) {
  const { notice } = agent.addressNotice;
  return html`<div class=${`access-agent-public ${notice.warning ? "is-warning" : ""}`} role=${notice.warning ? "alert" : null}>
    ${notice.paragraphs.map((parts) => html`<p><${NoticeText} parts=${parts} /></p>`)}
  </div>`;
}

/** No code yet; `target` is the device a minted code reconnects, or null. */
const EMPTY_PAIRING = { code: null, expiresAt: null, target: null, busy: false, error: "" };

/** The value of the choice that pairs a machine as a device of its own. */
const ANOTHER_MACHINE = "another";

/** A device's state, as the reconnect choice describes it. */
function deviceState(device) {
  if (device.revokedAt) return t("access.connect.stateRevoked");
  return device.online ? t("access.connect.stateConnected") : t("access.connect.stateOffline");
}

/**
 * When this gateway already has devices of the harness: whether the code is
 * for one of them, or for another machine. A code bound to a device keeps its
 * id — and every watch bound to it — and replaces its credentials wherever the
 * command runs; an unbound one pairs a new device, unless the machine running
 * it proves it is already one of these.
 */
function ReconnectChoice({ agentName, devices, target, onTarget, disabled }) {
  return html`<fieldset class="access-agent-reconnect" disabled=${disabled}>
    <legend>${t("access.connect.reconnectLegend", { agentName })}</legend>
    ${devices.map(
      (device) => html`<label key=${device.id} class="access-agent-reconnect-option">
        <input
          type="radio"
          name="access-agent-reconnect"
          value=${device.id}
          checked=${target === device.id}
          onChange=${() => onTarget(device.id)}
        />
        <span>
          <span><strong>${t("access.connect.reconnectDevice", { name: device.name })}</strong> <span class="access-agent-reconnect-state">(${deviceState(device)})</span></span>
          <small>${t("access.connect.reconnectHelp")}</small>
        </span>
      </label>`,
    )}
    <label class="access-agent-reconnect-option">
      <input
        type="radio"
        name="access-agent-reconnect"
        value=${ANOTHER_MACHINE}
        checked=${target === ANOTHER_MACHINE}
        onChange=${() => onTarget(ANOTHER_MACHINE)}
      />
      <span>
        <strong>${t("access.connect.connectAnotherMachine")}</strong>
        <small>${t("access.connect.connectAnotherHelp")}</small>
      </span>
    </label>
  </fieldset>`;
}

/**
 * What a managed integration's machine needs before its commands: the address
 * it pairs against, when the gateway accepts more than one, which existing
 * device the code reconnects, when there is one, and a pairing code minted
 * here so the commands carry it.
 */
function HarnessPairing({
  agentName,
  addresses,
  addressIdx,
  setAddressIdx,
  devices,
  devicesLoaded,
  target,
  onTarget,
  pairing,
  onPair,
}) {
  const expires = pairing.code
    ? new Date(pairing.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;
  const choosing = devices.find((device) => device.id === target) ?? null;
  // What the minted code does is what it was minted for, not the current choice.
  const reconnects = devices.find((device) => device.id === pairing.target) ?? null;
  const chosen = devicesLoaded && (devices.length === 0 || target !== null);
  return html`<div class="access-agent-pairing">
    ${addresses.length > 1 &&
    html`<label class="form-group">
      <span>${t("access.connect.addressToConnect")}</span>
      <select
        id="access-agent-address"
        value=${addressIdx}
        onChange=${(event) => setAddressIdx(Number(event.currentTarget.value))}
      >
        ${addresses.map(
          (address, index) => html`<option key=${address.gatewayUrl} value=${index}>
            ${address.gatewayUrl} —${" "}
            ${address.direct
              ? t("access.connect.addressDirect")
              : t("access.connect.addressProxy")}
          </option>`,
        )}
      </select>
      <small>${t("access.connect.addressDirectHint")}</small>
    </label>`}
    ${devices.length > 0 &&
    html`<${ReconnectChoice} agentName=${agentName} devices=${devices} target=${target} onTarget=${onTarget} disabled=${pairing.busy} />`}
    ${pairing.code
      ? html`<p>
          ${t("access.connect.pairingCodePrefix")}<code>${pairing.code}</code>${t("access.connect.pairingCodeInCommands")}${reconnects ? html`${" "}${t("access.connect.pairingCodeReconnects")}<strong>${reconnects.name}</strong>` : ""}${t("access.connect.pairingCodeExpires", { expires })}
        </p>`
      : html`<div class="access-agent-pair-action">
          <button type="button" class="btn-secondary" onClick=${onPair} disabled=${pairing.busy || !chosen}>
            ${pairing.busy ? t("access.connect.creatingCode") : choosing ? t("access.connect.createCodeFor", { name: choosing.name }) : t("access.connect.createPairingCode")}
          </button>
          <span>${!devicesLoaded ? t("access.connect.checkingDevices") : chosen ? t("access.connect.codeFilledHint") : t("access.connect.chooseCodeFirst")}</span>
        </div>`}
    ${pairing.error && html`<p class="access-error" role="alert">${pairing.error}</p>`}
  </div>`;
}

/** One copyable command; `labelled` names it above the box when it is not a tab. */
function AgentCommand({ agent, command, labelled }) {
  return html`<div class="access-agent-command">
    ${labelled && html`<span>${command.label}</span>`}
    <div class="access-mcp-resource">
      <code title=${command.value}>${command.value}</code>
      <${CopyIconButton} text=${command.value} class="access-copy-button" title=${t("access.connect.copyCommandFor", { name: agent.name })} />
    </div>
  </div>`;
}

/** A grid of common agents; choosing one shows only that agent's setup. */
/**
 * `oauth.resource` is the address selected above the grid. Where the person
 * picks it there (`addressSelectable`), a managed integration pairs against
 * that address and offers no second choice of its own.
 */
function AgentSetupPicker({ oauth, relay, tailscale, addressSelectable, location = "away", locationHarness = null, onLocation, machinePlain = false, awayPairs = false }) {
  const [selectedId, setSelectedId] = useState(null);
  const [commandIdx, setCommandIdx] = useState(0);
  const [addressIdx, setAddressIdx] = useState(0);
  const [pairing, setPairing] = useState(EMPTY_PAIRING);
  const [devices, setDevices] = useState({ loaded: false, items: [] });
  const [target, setTarget] = useState(null);
  // Bumped whenever the choice a code would be minted for changes, so a code
  // still being minted for an earlier choice is dropped when it arrives.
  const mintGeneration = useRef(0);
  const everyAddress = location === "away" ? harnessAddresses(oauth) : locationHarness ? [locationHarness] : [];
  const selectedAddress = everyAddress.find(
    (address) => address.gatewayUrl === oauth.resource.replace(/\/mcp$/u, ""),
  );
  // Its own list never offers an address the machine would refuse while another would do.
  const named = everyAddress.filter((address) => address.namesAddress !== false);
  const addresses =
    addressSelectable && selectedAddress ? [selectedAddress] : named.length > 0 ? named : everyAddress;
  const harnessAddress = addresses[Math.min(addressIdx, addresses.length - 1)];
  const agents = agentSetups(oauth, {
    harnessAddress,
    pairingCode: pairing.code ?? undefined,
    relay,
    tailscale,
    location,
  }).filter((agent) => !agent.pairs || harnessAddress);
  const selected = agents.find((agent) => agent.id === selectedId) ?? null;
  const pairsHarness = selected?.pairs ? selected.id : null;

  // Which devices of the chosen harness a code could reconnect. The operator
  // always chooses between them and another machine: a reconnect replaces the
  // device's credentials wherever the command runs, so it is never assumed.
  // A failure to read the list leaves the ordinary pairing, which a connected
  // machine still reconnects through with its own credentials.
  useEffect(() => {
    mintGeneration.current += 1;
    setDevices({ loaded: false, items: [] });
    setTarget(null);
    setPairing(EMPTY_PAIRING);
    if (!pairsHarness) return undefined;
    let current = true;
    listDevices()
      .then(({ items }) => {
        if (current) {
          setDevices({ loaded: true, items: reconnectableHarnessDevices(items, pairsHarness) });
        }
      })
      .catch(() => {
        if (current) setDevices({ loaded: true, items: [] });
      });
    return () => {
      current = false;
    };
  }, [pairsHarness]);

  function chooseTarget(next) {
    mintGeneration.current += 1;
    setTarget(next);
    setPairing(EMPTY_PAIRING);
  }

  async function createPairingCode() {
    const generation = mintGeneration.current;
    const repairDeviceId = target && target !== ANOTHER_MACHINE ? target : null;
    setPairing((current) => ({ ...current, busy: true, error: "" }));
    try {
      const result = await pairDevice({ kind: "agent", ...(repairDeviceId ? { repairDeviceId } : {}) });
      if (generation !== mintGeneration.current) return;
      setPairing({
        code: result.pairingCode,
        expiresAt: result.expiresAt,
        target: repairDeviceId,
        busy: false,
        error: "",
      });
    } catch (failure) {
      if (generation !== mintGeneration.current) return;
      setPairing({
        ...EMPTY_PAIRING,
        error: errorMessage(failure, t("access.connect.pairingCodeCreateError")),
      });
    }
  }

  return html`<div class="access-agent-setup">
    ${location === "away" && html`<p class="access-agent-setup-label">${t("access.connect.setupCommonAgents")}</p>`}
    <div class="backend-opt-grid access-agent-grid">
      ${agents.map(
        (agent) => html`<button
          type="button"
          key=${agent.id}
          class="backend-opt ${agent.id === selectedId ? "is-selected" : ""}"
          data-agent=${agent.id}
          aria-pressed=${agent.id === selectedId ? "true" : "false"}
          aria-controls="access-agent-steps"
          onClick=${() => {
            setSelectedId(agent.id === selectedId ? null : agent.id);
            setCommandIdx(0);
          }}
        >
          <span class="backend-opt-icon"><${AgentIcon} icon=${agent.icon} /></span>
          ${agent.blocked &&
          html`<span class="access-agent-warning" role="img" aria-label=${t("access.connect.cannotConnectToGateway")} title=${t("access.connect.cannotConnectToGateway")}>${WARNING_GLYPH}</span>`}
          <span class="backend-opt-title">${agent.name}</span>
        </button>`,
      )}
    </div>

    ${selected &&
    html`<div class="access-agent-steps" id="access-agent-steps" data-agent=${selected.id}>
      ${selected.addressNotice && html`<${AddressNotice} agent=${selected} />`}
      ${selected.unnamedHost &&
      html`<${UnnamedAddressNotice}
        agent=${selected}
        pickAnother=${(addressSelectable || location === "home") &&
        oauth.resources.some((entry) => entry.namesAddress !== false && entry.resource !== oauth.resource)}
        elsewhere=${location !== "away" && awayPairs}
        onLocation=${onLocation}
      />`}
      ${selected.blocked &&
      selected.addressNotice?.usable !== false &&
      selected.needsTrustedCertificate &&
      servesUntrustedCertificate(oauth) &&
      (location === "home"
        ? html`<${HomeTrustNotice} agent=${selected} certificate=${oauth.certificate} onLocation=${onLocation} machinePlain=${machinePlain} />`
        : mainCertificatePending(oauth)
          ? html`<${CertificatePendingNotice} agent=${selected} />`
          : html`<${TrustedCertificateNotice} agent=${selected} certificate=${mainAddressCertificate(oauth)} />`)}
      ${selected.trustStep && html`<${CertificateTrustStep} agent=${selected} />`}
      ${selected.pairs &&
      !selected.blocked &&
      html`<${HarnessPairing}
        agentName=${selected.name}
        addresses=${addresses}
        addressIdx=${addressIdx}
        setAddressIdx=${setAddressIdx}
        devices=${devices.items}
        devicesLoaded=${devices.loaded}
        target=${target}
        onTarget=${chooseTarget}
        pairing=${pairing}
        onPair=${createPairingCode}
      />`}
      ${selected.alternatives
        ? html`<div class="access-agent-tabbed">
            <div class="access-agent-tabs" role="tablist" aria-label=${t("access.connect.waysToConnect", { name: selected.name })}>
              ${selected.commands.map(
                (command, index) => html`<button
                  type="button"
                  role="tab"
                  key=${command.label}
                  class=${index === commandIdx ? "active" : ""}
                  aria-selected=${index === commandIdx ? "true" : "false"}
                  onClick=${() => setCommandIdx(index)}
                >
                  ${command.label}
                </button>`,
              )}
            </div>
            <${AgentCommand} agent=${selected} command=${selected.commands[commandIdx] ?? selected.commands[0]} />
          </div>`
        : selected.commands.map(
            (command) => html`<${AgentCommand} key=${command.label} agent=${selected} command=${command} labelled />`,
          )}
      ${selected.note.length > 0 && html`<p><${NoteText} parts=${selected.note} /></p>`}
      ${selected.headless &&
      html`<div class="access-agent-headless">
        <p><strong>${t("access.connect.noBrowser")}</strong> <${NoteText} parts=${selected.headless.note} /></p>
        ${selected.headless.command &&
        html`<${AgentCommand} agent=${selected} command=${{ label: t("access.connect.signInWithoutBrowser"), value: selected.headless.command }} />`}
      </div>`}
      <p class="access-agent-docs">
        <${ExternalLink} href=${selected.docs}>${t("access.connect.setupInDocs", { name: selected.name })}<//>
      </p>
    </div>`}
  </div>`;
}

function ConnectStep({ number, title, caption, children }) {
  return html`<section class="access-connect-step">
    <span aria-hidden="true">${number}</span>
    <div>
      <h3>${title}</h3>
      ${caption && html`<p>${caption}</p>`}
      ${children}
    </div>
  </section>`;
}

/** The address an agent copies, picked from a list where there is more than one. */
function AddressField({ options, value, onPick, label }) {
  const resolvedLabel = label ?? t("access.connect.mcpAddressLabel");
  return html`<div class=${`access-mcp-resource${options.length > 1 ? " access-mcp-picker" : ""}`}>
    ${options.length > 1
      ? html`<select id="access-mcp-address" aria-label=${resolvedLabel} value=${value} onChange=${(event) => onPick(event.currentTarget.value)}>
          ${options.map(
            (option) => html`<option key=${option.resource} value=${option.resource} selected=${option.resource === value}>${option.resource}</option>`,
          )}
        </select>`
      : html`<code>${value}</code>`}
    <${CopyIconButton} text=${value} class="access-copy-button" title=${t("access.connect.copyMcpResource")} />
  </div>`;
}

/** What the address under the question is for, by where the agent runs. */
function addressCaption(location, selectable) {
  if (selectable) return t("access.connect.captionPick");
  switch (location) {
    case "machine":
      return t("access.connect.captionMachine");
    case "home":
      return t("access.connect.captionHome");
    default:
      return t("access.connect.captionAway");
  }
}

/** Where the agent runs: three choices, side by side where there is room. */
function LocationPicker({ location, onLocation }) {
  return html`<fieldset class="access-location-picker">
    <legend>${t("access.connect.whereAgentRuns")}</legend>
    ${AGENT_LOCATIONS.map(
      (id) => html`<label key=${id} class=${`access-location-option${location === id ? " is-on" : ""}`}>
        <input type="radio" name="access-agent-location" value=${id} checked=${location === id} onChange=${() => onLocation(id)} />
        <span>
          <strong>${LOCATION_LABELS[id].title}</strong>
          <small>${LOCATION_LABELS[id].text}</small>
        </span>
      </label>`,
    )}
  </fieldset>`;
}

/** A note under an address: text parts, as `NoteText` reads them. */
function AddressNote({ parts, warning = false }) {
  return html`<div class=${`access-agent-public${warning ? " is-warning" : ""}`} role=${warning ? "alert" : null}>
    <p><${NoteText} parts=${parts} /></p>
  </div>`;
}

/**
 * The home network while agents there may not sign in: what allowing it
 * means, said before the owner chooses, and the switch itself. Allowing it may
 * ask for the passkey, as on the MCP server page.
 */
function AllowHomeNetwork({ onAllowed }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const allow = async () => {
    setBusy(true);
    setError("");
    try {
      await updateRemoteAccess({ mcp: { home: "on" } });
      await onAllowed();
    } catch (cause) {
      setError((cause?.stepUp === true && cause.message) || cause?.serverMessage || t("access.connect.allowHomeError"));
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="access-home-allow">
    <p><strong>${t("access.connect.homeNotAllowedTitle")}</strong>${t("access.connect.beforeYouAllow")}</p>
    <ul>
      ${HOME_NETWORK_WARNINGS.map((warning) => html`<li key=${warning}>${warning}</li>`)}
    </ul>
    <div class="access-home-allow-actions">
      <button type="button" class="btn-primary" disabled=${busy} onClick=${allow}>
        ${busy ? t("access.connect.allowing") : t("access.connect.allowHomeBtn")}
      </button>
      <${ExternalLink} href=${HOME_NETWORK_DOCS}>${t("access.connect.homeNetworkDocs")}<//>
    </div>
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
  </div>`;
}

/**
 * `relay` is the gateway's relay-hosted address, from `relayPublicAddress`,
 * and `tailscale` its Tailscale device's address, from `tailscalePublicAddress`.
 * The first question is where the agent runs; the address it gets, and every
 * agent's setup below, follow from the answer (see `agent-location.js`).
 * `onRefresh` reads the overview again, after the home network is allowed.
 */
export function ConnectAgentDialog({ oauth: overviewOauth, relay = NO_RELAY, tailscale = NO_TAILSCALE, onClose, onRefresh = async () => {} }) {
  const [location, setLocation] = useState(() => initialLocation(overviewOauth, relay, tailscale));
  const [picked, setPicked] = useState({});
  const machine = machineAddress(overviewOauth);
  const home = homeAddresses(overviewOauth);
  const away = awayChoices(overviewOauth, relay, tailscale);
  const options = {
    machine: machine.resource ? [{ resource: machine.resource }] : [],
    home: home.allowed ? home.entries : [],
    // Without the relay or a Tailscale address there is no choice to make away from home.
    away: away.selectable ? away.options : away.initial ? [{ resource: away.initial }] : [],
  }[location];
  const fallback = location === "away" ? away.initial : (options[0]?.resource ?? null);
  const address = options.some((option) => option.resource === picked[location]) ? picked[location] : fallback;
  const oauth = address ? locationOauth(overviewOauth, location, address) : null;
  const [code, setCode] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [error, setError] = useState("");

  async function lookup(event) {
    event.preventDefault();
    const normalized = code.trim().toUpperCase();
    if (!normalized) return;
    setLookingUp(true);
    setError("");
    try {
      const result = await lookupAccessAuthorization(normalized);
      const unusable = result.request.status === "pending"
        ? (result.request.expiresAt <= Date.now() ? unusableCodeReason(result.request) : null)
        : unusableCodeReason(result.request);
      if (unusable) throw new Error(unusable);
      // The request has its own page. Closing first keeps the dialog from
      // springing back over that page's decision notice when the review sends
      // the address back here.
      close();
      navigate(
        `/portal/settings/access/authorizations/${encodeURIComponent(result.request.approvalId)}`,
      );
    } catch (failure) {
      // A code the gateway does not hold is the ordinary miss on this form, so
      // it is worded here rather than by the shared helper every page reads.
      setError(
        failure?.status === 404
          ? t("access.connect.noMatchingPendingAuth")
          : errorMessage(failure, failure?.message || t("access.connect.authCodeCheckError")),
      );
    } finally {
      setLookingUp(false);
    }
  }

  function close() {
    setCode("");
    setError("");
    onClose();
  }

  const problem = location === "machine" ? machineProblem(machine) : null;
  const addressBlock = (() => {
    if (location === "home" && !home.offered)
      return html`<${AddressNote}
        warning
        parts=${[t("access.connect.localOnlyNote")]}
      />`;
    if (location === "home" && !home.allowed) return html`<${AllowHomeNetwork} onAllowed=${onRefresh} />`;
    if (location === "home" && options.length === 0)
      return html`<${AddressNote}
        warning
        parts=${[t("access.connect.noHomeAddressNote")]}
      />`;
    if (location === "away" && options.length === 0)
      return html`<${AddressNote}
        parts=${[
          t("access.connect.noAwayAddressPrefix"),
          { route: CONNECTIVITY_PAGE, text: t("access.connect.settingsConnectivity") },
          ".",
        ]}
      />`;
    if (!address) return html`<${AddressNote} warning parts=${[t("access.connect.noMachineAddressNote")]} />`;
    return html`<p class="access-address-caption">${addressCaption(location, options.length > 1)}</p>
      <${AddressField} options=${options} value=${address} onPick=${(value) => setPicked({ ...picked, [location]: value })} />
      ${location === "machine" &&
      (problem
        ? html`<${AddressNote} warning parts=${problem} />`
        : html`<${AddressNote} parts=${[t("access.connect.machineOnlyPlainNote")]} />`)}
`;
  })();

  return html`<${Modal} open title=${t("access.connect.dialogTitle")} onClose=${close}>
    <div class="access-connect-dialog">
      <${ConnectStep} number="1" title=${t("access.connect.step1Title")}>
        <${LocationPicker} location=${location} onLocation=${setLocation} />
        ${addressBlock}
        ${oauth &&
        html`<${AgentSetupPicker}
          key=${location}
          oauth=${oauth}
          relay=${relay}
          tailscale=${tailscale}
          addressSelectable=${location === "away" && away.selectable}
          location=${location}
          locationHarness=${locationHarnessAddress(overviewOauth, location, address)}
          onLocation=${setLocation}
          machinePlain=${machine.plain}
          awayPairs=${away.options.some(
            (option) =>
              !option.problem &&
              overviewOauth.resources?.find((entry) => entry.resource === option.resource)?.namesAddress !== false,
          )}
        />`}
      <//>
      ${oauth &&
      html`<${ConnectStep}
        number="2"
        title=${t("access.connect.step2Title")}
        caption=${t("access.connect.step2Caption")}
      >
        <form onSubmit=${lookup} aria-busy=${lookingUp ? "true" : "false"}>
          <label class="form-group">
            <span>${t("access.connect.authCodeLabel")}</span>
            <input
              class="access-code-input"
              autocomplete="one-time-code"
              maxlength="20"
              placeholder="ABCD-EFGH"
              value=${code}
              onInput=${(event) => setCode(event.currentTarget.value)}
              disabled=${lookingUp}
            />
          </label>
          <button type="submit" class="btn-primary" disabled=${lookingUp || !code.trim()}>${lookingUp ? t("access.connect.checking") : t("access.connect.reviewRequest")}</button>
        </form>
        <p class="access-connect-status" role="status">${lookingUp ? t("access.connect.checkingStatus") : ""}</p>
        ${error && html`<p class="access-error" role="alert">${error}</p>`}
      <//>`}
      <div class="access-request-actions">
        <button type="button" class="btn-secondary" onClick=${close}>${t("access.connect.close")}</button>
      </div>
    </div>
  <//>`;
}
