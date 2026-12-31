// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The Add a source page (/portal/sources/add[/<type>]) — ports the CLI `add`
// UX (packages/cli/src/commands/add.ts) to the browser. The page replaces the
// Sources list so the catalogue has the whole content width; the address
// names the picked source type, so the browser's Back returns to the
// catalogue and a link can open one type's flow directly. The step within a
// type's flow stays in memory: a step like a running sign-in cannot be
// rebuilt from an address, so reloading starts the type's flow again.
// Drives the gateway's /admin/sources/* endpoints:
//
//   1. Pick a type. One that is added already opens its source's page, or
//      the list of its accounts when it has several; the page's actions come
//      back here to add another account, or to act on that one source
//      (`?source=<id>`): join it from another device, move it, share it, or
//      change a device's own settings
//   2. Fill any required params (validated via /validate-param), and,
//      optionally, the settings the form does not ask for — the source's
//      advanced ones and Omnesis's own — when the chosen collector applies
//      them before the first sync
//   3. For local sources with hasDiscover: auto-discover + multi-select accounts
//   4. For sources with hasAuthFlow: POST /admin/auth-flows, then consume SSE
//      events (/admin/auth-flows/:id/events) rendering URL / device code / QR
//      payload. Cancel posts to /admin/auth-flows/:id/cancel.
//   5. POST /add for every account the gateway does not list yet, POST
//      /members for every one it does that admits this device, then refresh
//      the source icons and end on a step that states each add, join and
//      refusal. The flow stays on that report — it is the only place a join
//      is explained in the joining device's terms
//
// Known limitations:
//   - Import-based sources (WhatsApp chat exports) require absolute server-side
//     file paths. Browsers sandbox file inputs and expose only blobs, so we
//     show a "use the CLI" message instead of trying to fake it.
//   - QR rendering: we pull `qrcode` from the locally vendored bundle at
//     /portal/vendor/qrcode.js (configured in the importmap; built by
//     packages/gateway/scripts/build-portal-vendor.mjs) and render to a
//     canvas. Used by the WhatsApp pairing flow.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t, tRich } from "../lib/i18n.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  addSource,
  discoverSourceAccounts,
  enableSourceMultiDeviceMode,
  getAdminSources,
  finalizeReauth,
  getCredentialsStatus,
  getSourceDescriptorsUnion,
  getSourcesSnapshot,
  joinSourceMember,
  listDevices,
  moveSourceToDevice,
  resumeSource,
  resolveSourceAccount,
  updateSourceMemberConfig,
  validateSourceParam,
} from "../api.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { refreshSourceMeta, sourceIcon, sourceLabel } from "../lib/format.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { joinCandidates } from "../lib/join-candidates.js";
import { KindIcon } from "../lib/device-kind-icon.js";
import { accountRowLabel } from "../lib/source-grouping.js";
import { AuthStep, useAuthFlow } from "../components/auth-flow.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { CopyBlock } from "../components/copy-button.js";
import { SourceSetupGuide, hasSourceSetupGuide } from "../components/source-setup-guide.js";
import { SetupMarkdown } from "../components/setup-markdown.js";
import { SettingInput, SettingRow, isThreeWaySwitch, settingPlaceholder, settingValueProblem } from "../components/setting-field.js";
import { CredentialsWizard } from "./credentials-wizard.js";

const SOURCES_PATH = "/portal/sources";
/** How soon the page notices a collector that can collect the source, while it knows none. */
const LOOK_AGAIN_MS = 5_000;
/** The catalogue's address; `${ADD_SOURCE_PATH}/<type>` opens one type's flow. */
export const ADD_SOURCE_PATH = `${SOURCES_PATH}/add`;

// Prefer the descriptor's own icon (freshest — pushed from collector over WS)
// over the sync_state cache, which lags behind code updates until a source
// syncs with the new metadata. Sources may advertise either a hosted `url`
// (hot-linked) or an `imageDataUri` they own (e.g. Lucide-derived); both
// can be passed straight to <img src=…>.
function descriptorIcon(d) {
  const src = d?.icon?.url ?? d?.icon?.imageDataUri;
  if (src) return html`<img class="source-icon" src=${src} alt=${d.id} />`;
  return sourceIcon(d.id);
}

/**
 * Whether the credentials wizard should open before starting an auth flow.
 *
 * `alreadyCollected` is the re-entrancy guard and is load-bearing: for a
 * `perAccount` spec the answer is otherwise always "yes", so the wizard's own
 * resume would reopen it, forever.
 *
 * `isAdded(accountId)` says whether the gateway already lists an account's
 * source (see {@link isAccountRegistered}), so a brokered account that is
 * skips nothing.
 */
export function shouldOpenCredentialsWizard(spec, entry, alreadyCollected, isAdded = () => false) {
  if (alreadyCollected) return false;
  if (!spec) return false;
  // A provider-wide credential is asked for only when absent; a per-account one
  // belongs to the account being added, so an existing one says nothing.
  if (!spec.required && !spec.perAccount) return false;
  if (!entry) return false;
  // A brokered account not added yet needs nothing pasted here: its credential
  // is the broker's, and discovery offers it. Once every brokered account is
  // added, the account being added is a new one, signed in here like any other.
  // Same rule as the CLI's add.
  if (entry.brokeredAccounts?.some((accountId) => !isAdded(accountId))) return false;
  if (!spec.perAccount && entry.configured) return false;
  return true;
}

/**
 * The display name of a device id. A device the gateway no longer pairs is
 * named as such rather than passing for an ordinary host: a revoked one keeps
 * its name with that state appended, and an id the device list does not know
 * at all — a forgotten device — is shortened, because a full ulid tells the
 * reader nothing.
 */
export function deviceName(devices, deviceId) {
  const device = (devices ?? []).find((d) => d.id === deviceId);
  if (!device) return `${String(deviceId ?? "").slice(0, 8)} (forgotten)`;
  return device.revokedAt ? `${device.name} (revoked)` : device.name;
}

/**
 * The operator-facing sentence behind a failed request: the gateway's own
 * `error` when it sent one (`api.js` parses it onto `serverMessage`), and the
 * request line only when it did not.
 */
function errorText(e) {
  return String(e?.serverMessage || e?.message || e);
}

/** Whether `deviceId` is the owner or a member of `source`. */
function isMemberOf(source, deviceId) {
  return source.deviceId === deviceId || (source.members ?? []).includes(deviceId);
}

/**
 * Project collected values onto the descriptor's host-local parameter contract.
 *
 * Keyed on `memberScopedParamNames`, the whole per-machine contract, rather
 * than on the form's parameter list — that list leaves advanced settings out,
 * and a value for one of those would otherwise be routed to the shared config
 * the host then refuses to store.
 */
export function memberConfigForDescriptor(descriptor, values) {
  const memberNames =
    descriptor?.memberScopedParamNames ??
    (descriptor?.params ?? []).filter((p) => p.scope === "member").map((p) => p.name);
  const params = {};
  for (const name of memberNames) {
    if (!Object.hasOwn(values ?? {}, name)) continue;
    params[name] = values[name];
  }
  return Object.keys(params).length > 0 ? { params } : undefined;
}

function memberParams(descriptor) {
  return (descriptor?.params ?? []).filter((param) => param.scope === "member");
}

/** The collectors of a source that are reachable now. */
function sourceMembers(source, devices) {
  const memberIds = new Set([source.deviceId, ...(source.members ?? [])]);
  return (devices ?? []).filter(
    (device) =>
      memberIds.has(device.id) &&
      device.kind === "collector" &&
      device.revokedAt == null &&
      device.online !== false,
  );
}

/** A successful addressed edit, kept distinct from a newly joined member. */
export function memberUpdateOutcome(source, device) {
  return { kind: "updated", source, device };
}

/**
 * What joining means for a device, in the mode's own terms. The same
 * sentences the CLI prints before it asks.
 */
export function joinModeSentence(mode, name) {
  switch (mode) {
    case "handoff":
      return t("sources.add.joinHandoff", { name });
    case "replicated":
      return t("sources.add.joinReplicated", { name });
    case "partitioned":
      return t("sources.add.joinPartitioned", { name });
    default:
      return t("sources.add.joinExclusive", { name });
  }
}

/**
 * What a move does, as the confirmation names it. A move re-seats the source
 * on the target and unregisters it on the old host without touching either
 * side's documents or on-disk credentials — so the target has none of its own
 * yet and signs in for itself.
 */
export function moveSentence(source, fromName, toName) {
  return t("sources.add.moveSentence", { toName, id: source.id, fromName });
}

/**
 * Whether a listed source row is of the descriptor's type. The gateway stamps
 * every row it lists with its `type` — the same key the CLI matches on; the id
 * shape is the fallback for a row that reaches us without one, and it is the
 * addressing rule — a bare type covers every account of it — restated here
 * because the portal is served as plain modules with no build step and cannot
 * import `sourceIdAddresses` from a workspace package. Keep the two in step by
 * hand; the rule is small and its failure mode is a source that never appears.
 */
function rowIsOfType(row, descriptorId) {
  if (typeof row.type === "string") return row.type === descriptorId;
  return row.id === descriptorId || row.id.startsWith(`${descriptorId}:`);
}

/** The page of one source: its recent items and what can be done with it. */
export function sourcePagePath(sourceId) {
  return `${SOURCES_PATH}/${encodeURIComponent(sourceId)}/recent`;
}

/** The setup flow of a type, or, with a source id, of what one source allows. */
export function sourceSetupPath(sourceType, sourceId = null) {
  const path = `${ADD_SOURCE_PATH}/${encodeURIComponent(sourceType)}`;
  return sourceId ? `${path}?source=${encodeURIComponent(sourceId)}` : path;
}

/**
 * The sources of a type there are. One kept only for its history has no device
 * collecting it, so it does not count as added.
 */
function addedSources(d, registeredSources) {
  return (registeredSources ?? []).filter((s) => rowIsOfType(s, d.id) && s.archived !== true);
}

/**
 * What the catalogue says about a type, and where picking it leads:
 *
 *   - `add`: none is added, so picking it starts the setup.
 *   - `source`: one is added; picking it opens that source's page.
 *   - `accounts`: several are; picking it lists them.
 *
 * `paused` is set when every added source of the type is paused.
 */
export function catalogueEntry(d, registeredSources) {
  const sources = addedSources(d, registeredSources);
  if (sources.length === 0) return { kind: "add", sources };
  return {
    kind: sources.length === 1 ? "source" : "accounts",
    sources,
    paused: sources.every((s) => s.enabled === false),
  };
}

/** The address a catalogue entry opens. */
export function catalogueEntryPath(d, entry) {
  switch (entry.kind) {
    case "source":
      return sourcePagePath(entry.sources[0].id);
    case "accounts":
      return `${sourceSetupPath(d.id)}/accounts`;
    default:
      return sourceSetupPath(d.id);
  }
}

/** The line under a tile's name. */
export function catalogueEntryLabel(entry) {
  if (entry.kind === "add") return t("sources.add.tile.add");
  if (entry.paused) return t("sources.add.tile.paused");
  if (entry.kind === "source") return t("sources.add.tile.added");
  return t("sources.add.tile.accounts", { count: entry.sources.length });
}

/** Whether the catalogue offers a type: a phone's own sources are added from the phone. */
function isInCatalogue(d) {
  return hasSourceSetupGuide(d) || !(d.pushBased || d.execution === "external");
}

/**
 * The setup a type still allows once it has a source, as a menu label, or
 * null. A single-instance type has one source per device, so what it allows
 * is another device; a guide pairs another device by itself.
 */
export function furtherSetupLabel(d, registeredSources, devices) {
  if (!d || !isInCatalogue(d)) return null;
  if (hasSourceSetupGuide(d)) return t("sources.menu.setUpElsewhere");
  const state = describeTileState(d, registeredSources, devices);
  if (state.kind !== "accounts") return null;
  return state.singleInstance ? t("sources.menu.setUpElsewhere") : t("sources.menu.addAnother");
}

/**
 * What the setup flow can do for one source, whatever else its type has.
 * Adopting a multi-device mode and editing a device's own parameters belong
 * to single-instance types; an account of any other type is joined or moved.
 */
export function describeSourceState(d, source, devices) {
  const scoped = d.singleInstance ? d : { ...d, multiDeviceMode: undefined, params: [] };
  return describeTileState({ ...scoped, singleInstance: true, devices: [] }, [source], devices);
}

/**
 * The actions of one source's page, in order: what the source itself allows,
 * then another setup of its type. Each has a `label` and either the `path` of
 * the flow that carries it out or, for a paused source, `resume`.
 *
 * Empty when no online collector describes the type: nothing here can run
 * without one.
 */
export function sourcePageActions(d, source, registeredSources, devices) {
  if (!d || !source) return [];
  const further = furtherSetupLabel(d, registeredSources, devices);
  const own = [];
  if (source.enabled === false && !source.archived) {
    own.push({ kind: "resume", label: t("sources.menu.resumeSync") });
  } else {
    const { kind } = describeSourceState(d, source, devices);
    const label = SOURCE_ACTION_LABELS[kind];
    // Setting a single-instance type up on another device already joins or
    // shares this source when that device holds the same one.
    const covered = further && d.singleInstance && ["join", "enable"].includes(kind);
    if (label && !covered) {
      own.push({ kind, label: t(label), path: sourceSetupPath(d.id, source.id) });
    }
  }
  if (!further) return own;
  return [...own, { kind: "add", label: further, path: sourceSetupPath(d.id) }];
}

const SOURCE_ACTION_LABELS = {
  join: "sources.menu.joinDevice",
  enable: "sources.menu.share",
  exclusive: "sources.menu.move",
  configure: "sources.menu.deviceSettings",
};

/**
 * The state of a descriptor's setup flow, from the sources the gateway lists
 * and the paired devices:
 *
 *   - `add`: nothing of the type is added.
 *   - `accounts`: configured instances exist and another setup is possible.
 *     For a multi-account type that means adding another account. For a
 *     single-instance type it means an advertising host is still free; its
 *     discovery result decides whether to join an exact account or add a new
 *     one.
 *   - `paused`: every single-instance row of the type is paused. Adding one
 *     would collide with the row that is already there, so the flow resumes
 *     it instead.
 *   - `join`: a single-instance source another device hosts, whose type
 *     admits more hosts and which some device could join.
 *   - `enable`: a stored exclusive source whose descriptor now declares a
 *     multi-device mode; the operator must explicitly adopt that mode.
 *   - `exclusive`: a single-instance source whose type allows one host, while
 *     another paired collector could take it over (`moveTargets`).
 *   - `configure`: a source with member-local settings on an online collector.
 *   - `configured`: a single-instance source no device could join or take
 *     over — nothing to do.
 *
 * Paused rows count everywhere: a state that ignored them would offer an add
 * whose only possible outcomes are a refusal or a duplicate.
 */
export function describeTileState(d, registeredSources, devices) {
  const rows = addedSources(d, registeredSources);
  if (rows.length === 0) return { kind: "add" };
  const paused = rows.filter((s) => s.enabled === false);
  if (!d.singleInstance) return { kind: "accounts" };
  const pairedDevices = new Map((devices ?? []).map((device) => [device.id, device]));
  const setupDevices = (d.devices ?? []).filter((advertised) => {
    const device = pairedDevices.get(advertised.id);
    return (
      device?.kind === "collector" &&
      device.online !== false &&
      !device.revokedAt &&
      !rows.some((source) => isMemberOf(source, advertised.id))
    );
  });
  if (setupDevices.length > 0) {
    return {
      kind: "accounts",
      singleInstance: true,
      devices: setupDevices,
    };
  }
  if (paused.length === rows.length) {
    return {
      kind: "paused",
      source: paused[0],
      hostName: deviceName(devices, paused[0].deviceId),
    };
  }
  const live = rows.filter((s) => s.enabled !== false);
  for (const source of live) {
    const candidates = joinCandidates(source, devices);
    if (candidates.length > 0) {
      const members = memberParams(d).length > 0 ? sourceMembers(source, devices) : [];
      return {
        kind: "join",
        source,
        hostName: deviceName(devices, source.deviceId),
        candidates: candidates.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind,
          online: c.online === true,
        })),
        ...(members.length > 0 ? { members } : {}),
      };
    }
  }
  const hostName = deviceName(devices, live[0].deviceId);
  const exclusive = live.every((r) => (r.multiDeviceMode ?? "exclusive") === "exclusive");
  const desiredMode = d.multiDeviceMode ?? "exclusive";
  if (exclusive && desiredMode !== "exclusive") {
    return { kind: "enable", source: live[0], hostName, desiredMode };
  }
  if (exclusive && moveTargets(live[0], devices).length > 0) {
    return { kind: "exclusive", source: live[0], hostName };
  }
  if (memberParams(d).length > 0) {
    const members = sourceMembers(live[0], devices);
    if (members.length > 0) {
      return {
        kind: "configure",
        source: live[0],
        hostName,
        members,
      };
    }
  }
  return { kind: "configured", hostName };
}

/** The collectors the normal discovery flow may target for this picker state. */
export function devicesForAddState(descriptor, state) {
  if (state?.kind === "accounts" && Array.isArray(state.devices)) return state.devices;
  return Array.isArray(descriptor?.devices) ? descriptor.devices : [];
}

/**
 * Split the account ids an add resolved into the ones the gateway already
 * lists as a source of this type (returned as their rows) and the ones the
 * add would create.
 */
export function splitConfiguredAccounts(descriptorId, accountIds, registeredSources) {
  const fresh = [];
  const configured = [];
  for (const accountId of accountIds) {
    const row = (registeredSources ?? []).find((s) => s.id === `${descriptorId}:${accountId}`);
    if (row) configured.push(row);
    else fresh.push(accountId);
  }
  return { fresh, configured };
}

/**
 * What to do with the accounts one sign-in resolved. A sign-in can cover
 * several (several workspaces, every network one app connects): when more
 * than one of them is not a source yet, they are offered as a choice with
 * every one ticked (`choose`). Otherwise the add goes on with the one new
 * account, or, when nothing is new, with the first account, which the add
 * settles like any other (`add`).
 */
export function signInAccountsChoice(descriptorId, accountIds, registeredSources) {
  if (accountIds.length <= 1) return { add: [...accountIds] };
  const { fresh, configured } = splitConfiguredAccounts(descriptorId, accountIds, registeredSources);
  if (fresh.length === 0) return { add: [accountIds[0]] };
  if (fresh.length === 1) return { add: fresh };
  return {
    choose: {
      all: [...accountIds],
      alreadyAdded: configured.map((row) => row.accountId ?? row.id.slice(descriptorId.length + 1)),
      newAccounts: fresh,
      fromSignIn: true,
    },
  };
}

/**
 * Whether the gateway already lists a source of this type for an account, on
 * any device and enabled or not: the CLI add's rule for an added account.
 */
export function isAccountRegistered(descriptorId, registeredSources) {
  return (accountId) =>
    splitConfiguredAccounts(descriptorId, [accountId], registeredSources).fresh.length === 0;
}

/** Ask the selected collector to resolve a local source's account identity. */
export async function localAccountId(descriptor, deviceId, params, resolveAccount = resolveSourceAccount) {
  if (!descriptor.hasResolveAccountId) return "local";
  const result = await resolveAccount({ deviceId, descriptorId: descriptor.id, params });
  if (!result?.accountId) throw new Error("The collector did not resolve an account ID.");
  return result.accountId;
}

/**
 * The collectors a source could move to: paired, available now, not the
 * current host, and able to host the type. A missing `online` field remains
 * eligible for compatibility with older gateways. A source a phone or the
 * browser extension pushes stays with its device, and a phone never hosts a
 * collector's source, so only collectors are offered.
 */
export function moveTargets(source, devices) {
  if (source.pushBased) return [];
  return (devices ?? []).filter((d) => {
    if (d.kind !== "collector" || d.online === false || d.revokedAt || d.id === source.deviceId) {
      return false;
    }
    const hostable = d.capabilities?.hostableSourceTypes;
    return !Array.isArray(hostable) || hostable.includes(source.type);
  });
}

/**
 * What an account the gateway already lists means for the device an add is
 * targeting — the CLI's `describeAccountChoice` (commands/add-choice.ts) in
 * the browser's terms:
 *
 *   - `member`: the device already hosts it (`paused` when the row is paused).
 *   - `exclusive`: another device hosts it and the type allows one host.
 *   - `join`: another device hosts it and the type admits this one too.
 */
export function describeAccountChoice(source, deviceId, devices) {
  if (isMemberOf(source, deviceId)) return { kind: "member", paused: source.enabled === false };
  const hostName = deviceName(devices, source.deviceId);
  if (source.enabled === false) return { kind: "paused", hostName };
  if ((source.multiDeviceMode ?? "exclusive") === "exclusive") {
    return { kind: "exclusive", hostName };
  }
  return { kind: "join", hostName, mode: source.multiDeviceMode };
}

/**
 * The accounts a sign-in just renewed on this device: ones it already hosts
 * and is syncing. Their collector still runs on the old sign-in until it is
 * told to load the new one.
 */
export function renewedBySignIn(descriptorId, signedIn, registeredSources, deviceId, devices) {
  return splitConfiguredAccounts(descriptorId, signedIn, registeredSources).configured.filter(
    (source) => {
      const choice = describeAccountChoice(source, deviceId, devices);
      return choice.kind === "member" && !choice.paused;
    },
  );
}

/**
 * Why an account was left as it is, and what the operator can do about it.
 * Each refusal names the source it belongs to, so a selection that was only
 * partly carried out reads as a list rather than as one blanket failure.
 */
export function accountRefusal(choice, deviceLabel) {
  if (choice.kind === "member") {
    return choice.paused
      ? `Already configured on ${deviceLabel}, but paused — resume it from the Sources page.`
      : `Already configured on ${deviceLabel}. Change its device settings through an explicit update.`;
  }
  if (choice.kind === "paused") {
    return `Paused on ${choice.hostName} — resume it from the Sources page before adding it to ${deviceLabel}.`;
  }
  return `Hosted by ${choice.hostName}, and its type allows one host at a time. Move it from the Sources page to put it on ${deviceLabel}.`;
}

/**
 * The routed page: binds the flow's navigation to the portal's history.
 *
 * `sourceId` narrows a type's flow to what one added source allows, opened
 * from that source's page and returning there. `accounts` lists a type's
 * added sources instead of starting its flow.
 *
 * Picking a type pushes its address, so Back from a type's flow returns to
 * the catalogue. Leaving a type from inside the page pops that entry when
 * the page pushed it, rather than stacking a second catalogue entry; an
 * address opened directly is replaced instead. Finishing replaces the type's
 * entry with the Sources list, so Back from there does not start the
 * finished flow over.
 *
 * Each address gets its own flow (`key`): a request still out for a type
 * the operator has left lands on an unmounted flow instead of steering the
 * page it left, the catalogue reloads what is configured after an add, and
 * leaving a type cancels its sign-in. The filter outlives the flow so the
 * catalogue comes back as it was left.
 */
export function AddSourcePage({ sourceType = null, sourceId = null, accounts = false }) {
  const pushedTypeRef = useRef(false);
  const [filter, setFilter] = useState("");
  return html`<${AddSourceFlow}
    key=${JSON.stringify([sourceType, sourceId, accounts])}
    sourceType=${sourceType}
    sourceId=${sourceId}
    accounts=${accounts}
    filter=${filter}
    onFilter=${setFilter}
    onOpen=${(path) => {
      if (navigate(path)) pushedTypeRef.current = true;
    }}
    onReplace=${replaceRoute}
    onBackToCatalogue=${() => {
      if (pushedTypeRef.current) {
        pushedTypeRef.current = false;
        history.back();
      } else {
        replaceRoute(sourceId ? sourcePagePath(sourceId) : ADD_SOURCE_PATH);
      }
    }}
    onLeave=${() => navigate(SOURCES_PATH)}
    onFinish=${() => replaceRoute(sourceId ? sourcePagePath(sourceId) : SOURCES_PATH)}
    onAdded=${() => refreshSourceMeta()}
  />`;
}

/**
 * The add flow, with its navigation passed in.
 *
 * `sourceType` is the type the address names, or null for the catalogue;
 * `sourceId` and `accounts` are as on {@link AddSourcePage}. A flow serves one
 * address for its lifetime: it asks for another through `onOpen(path)`,
 * `onReplace(path)` and `onBackToCatalogue()`, and the page mounts a new flow
 * for it. `onLeave()` returns to the Sources list from the catalogue,
 * and `onFinish()` once a flow has ended. `filter` and `onFilter` hold the
 * catalogue's filter text. `onAdded(sourceIds)`
 * fires for every outcome that changed gateway state (an add, a join, a
 * move, a resume), with the ids it touched.
 *
 * The flow ends on its own `done` step, which is the only place the operator
 * is told what a join or a move means for the device that gained the source.
 */
export function AddSourceFlow({
  sourceType = null,
  sourceId = null,
  accounts = false,
  filter = "",
  onFilter,
  onOpen,
  onReplace,
  onBackToCatalogue,
  onLeave,
  onFinish,
  onAdded,
}) {
  const [step, setStep] = useState("picker"); // picker | accounts | devicePick | join | configure | enable | exclusive | paused | params | discover | auth | adding | done | notice | unavailable | error
  const [loading, setLoading] = useState(true);
  /** How many times the catalogue was read again while no collector could collect. */
  const [reread, setReread] = useState(0);
  const [loadError, setLoadError] = useState(null);
  const [deviceId, setDeviceIdState] = useState(null);
  const deviceIdRef = useRef(null);
  const setDeviceId = (id) => { deviceIdRef.current = id; setDeviceIdState(id); };
  // Display name of the selected collector, surfaced in the OAuth host hint.
  const [collectorName, setCollectorName] = useState(null);
  const [descriptors, setDescriptors] = useState([]);
  /**
   * Multi-collector aware: when more than one collector advertises the
   * picked descriptor, hold the candidates here so the devicePick step
   * can offer them. Empty when the picked descriptor is hosted by a
   * single device.
   */
  const [pendingDevices, setPendingDevices] = useState([]);
  const [snapshot, setSnapshot] = useState({ configured: {} });

  // Gateway-side registered sources — fetched once at init (no device
  // dependency). Used for picker badges so the user sees which sources
  // are already configured before selecting a device.
  const [registeredSources, setRegisteredSources] = useState([]);
  // Every paired device — names the host of a configured source, and lists
  // the candidates a join or a move may pick from.
  const [devices, setDevices] = useState([]);
  const deviceById = (id) => devices.find((device) => device.id === id);
  /**
   * A configured source the picker is acting on instead of adding: the join
   * step's candidates, or the exclusive step's host and move targets.
   */
  const [tileState, setTileState] = useState(null);
  const [memberAction, setMemberAction] = useState(null);
  /** The collector a move is about to go to, while its confirmation is open. */
  const [moveTarget, setMoveTarget] = useState(null);
  /**
   * Set while a membership request (join / move / resume) is out. The button
   * that started it is gone from the DOM by the time the request returns, but
   * a second click landing in the same tick would otherwise send it twice.
   */
  const inFlightRef = useRef(false);

  // Selected descriptor + collected state
  const [descriptor, setDescriptor] = useState(null);
  const [params, setParams] = useState({});
  // Settings chosen beyond the form, by name; see addTimeSettingFields.
  const [addSettings, setAddSettings] = useState({});
  // What the add sends as Omnesis's settings, once the form is through. A
  // ref, because the add runs from sign-in callbacks after a render.
  const addSettingsRef = useRef({});
  const [paramErrors, setParamErrors] = useState({});
  const [discoveredAccounts, setDiscoveredAccounts] = useState(null); // array or null
  const [selectedAccounts, setSelectedAccounts] = useState([]);
  const [finalResult, setFinalResult] = useState(null); // { sourceIds }
  const [flowError, setFlowError] = useState(null);
  /** Neutral end-state message (e.g. nothing left to add) — not a failure. */
  const [flowNotice, setFlowNotice] = useState(null);

  /**
   * Pending credentials wizard — set when a required-credentials provider
   * (Google, Strava) has no creds configured. Holds the entry passed to
   * <CredentialsWizard /> plus the descriptor + params we'll resume with
   * once the wizard closes successfully.
   */
  const [credsWizard, setCredsWizard] = useState(null);

  // Ref-tracked context so the auth-flow callbacks see the latest descriptor
  // + params without us having to recreate the hook on every state change.
  const flowContextRef = useRef({ descriptor: null, params: {} });
  // Every account the sign-in of this add resolved; empty when there was none.
  const signedInRef = useRef([]);

  // Snapshot ref — keeps the latest per-device snapshot accessible in async
  // callbacks without waiting for React state to settle. Updated alongside
  // the `snapshot` state setter in `applyDeviceSelection`.
  const snapshotRef = useRef({ configured: {} });

  const { authState, start: startAuthRun, startAnotherWay, retry: retryAuthRun, cancel: cancelAuthRun, reset: resetAuthState } =
    useAuthFlow({
      deviceId,
      onAccount: (accountId, accountIds) => {
        const ctx = flowContextRef.current;
        if (!ctx.descriptor) return;
        signedInRef.current = accountIds ?? [accountId];
        const choice = signInAccountsChoice(
          ctx.descriptor.id,
          signedInRef.current,
          registeredSources,
        );
        // `advanceToAdd` re-sets selectedAccounts internally, so no separate
        // setter call is needed here. Defer so React state settles before we
        // advance the step.
        setTimeout(() => {
          if (choice.add) {
            advanceToAdd(ctx.descriptor, choice.add, ctx.params);
            return;
          }
          setDiscoveredAccounts(choice.choose);
          setSelectedAccounts(choice.choose.newAccounts);
          setStep("discover");
        }, 0);
      },
      onError: () => {
        // AuthStep already renders the error from authState.
      },
      onMissingCredentials: ({ fileKey }) => {
        void openCredsWizard(fileKey);
      },
    });

  /** The credentials form for the running sign-in; `startAtForm` skips its guide. */
  async function openCredsWizard(fileKey, startAtForm = false) {
    try {
      const status = await getCredentialsStatus(deviceIdRef.current);
      const entry = (status.items || []).find((e) => e.fileKey === fileKey);
      const ctx = flowContextRef.current;
      if (entry && ctx.descriptor) {
        setCredsWizard({
          entry,
          descriptor: ctx.descriptor,
          collectedParams: ctx.params,
          perAccount: !!ctx.descriptor.credentials?.perAccount,
          startAtForm,
        });
      }
    } catch {
      /* the sign-in keeps showing how it ended */
    }
  }

  useEffect(() => {
    (async () => {
      try {
        // Pull the union of descriptors across every online collector
        // and the gateway's registered sources in parallel. Descriptors
        // carry `devices: [{id, name}]` so the picker knows when a
        // source needs a device-selection step. Registered sources are
        // gateway-side (no device dependency) and power the picker badges
        // that show how many accounts are already configured.
        const [union, adminSrc, deviceList] = await Promise.all([
          getSourceDescriptorsUnion(),
          getAdminSources().catch(() => ({ items: [] })),
          listDevices().catch(() => ({ items: [] })),
        ]);
        setDescriptors(union.items || []);
        setRegisteredSources(adminSrc.items || []);
        setDevices(deviceList.items || []);
        setLoading(false);
      } catch (e) {
        setLoadError(String(e.message || e));
        setLoading(false);
      }
    })();
  }, []);

  // While no collector offers what the page is for, one that just connected is
  // not in the lists that were read, so they are read again until it is.
  const unavailable =
    !loading &&
    !loadError &&
    (step === "unavailable" || (step === "picker" && !sourceType && descriptors.length === 0));
  const unavailableRef = useRef(unavailable);
  unavailableRef.current = unavailable;
  const lookingRef = useRef(false);
  useEffect(() => () => { unavailableRef.current = false; }, []);
  useVisiblePoll(
    async () => {
      if (lookingRef.current) return;
      lookingRef.current = true;
      try {
        // All three or none: a type offered without its added sources would
        // read as one that was never added.
        const [union, adminSrc, deviceList] = await Promise.all([
          getSourceDescriptorsUnion(),
          getAdminSources(),
          listDevices(),
        ]);
        if (!unavailableRef.current) return;
        setDescriptors(union.items || []);
        setRegisteredSources(adminSrc.items || []);
        setDevices(deviceList.items || []);
        setReread((n) => n + 1);
      } catch {
        /* the next look tries again */
      } finally {
        lookingRef.current = false;
      }
    },
    LOOK_AGAIN_MS,
    { enabled: unavailable },
  );

  /**
   * Once a device is resolved (auto-picked when one collector advertises
   * the descriptor; selected by the user in the devicePick step otherwise),
   * fetch the per-device snapshot so the rest of the flow has accurate
   * "currently configured" state, then advance to the params step (or
   * skip it when the descriptor has none).
   *
   * On snapshot fetch failure the flow falls back to the device picker
   * when there is another collector to pick, and otherwise says why on the
   * error step.
   */
  async function applyDeviceSelection(d, picked) {
    try {
      const snap = await getSourcesSnapshot(picked.id);
      setDeviceId(picked.id);
      setCollectorName(picked.name || null);
      const resolved = { configured: snap.configured || {} };
      snapshotRef.current = resolved;
      setSnapshot(resolved);
    } catch (e) {
      setFlowError(`Couldn't load sources from ${picked.name}: ${errorText(e)}`);
      setStep(pendingDevices.length > 1 ? "devicePick" : "error");
      return;
    }
    if ((d.params && d.params.length > 0) || addTimeSettingFields(d, deviceById(picked.id)).length > 0) {
      setStep("params");
    } else {
      advanceFromParams(d, {});
    }
  }

  // Leaving the page — the sidebar, Back, or a finished flow — cancels a
  // sign-in still running on the gateway. Unmounting alone would only close
  // the event stream and leave the flow running there.
  const cancelAuthRef = useRef(cancelAuthRun);
  cancelAuthRef.current = cancelAuthRun;
  useEffect(() => () => { cancelAuthRef.current(); }, []);

  // What the gateway already lists of each type, on any device. Gateway-side
  // data rather than the per-device snapshot, which only exists once a
  // descriptor and a device are selected.
  const tiles = useMemo(() => {
    return descriptors
      .filter(isInCatalogue)
      .map((d) => ({ d, entry: catalogueEntry(d, registeredSources) }))
      .sort((a, b) => a.d.name.localeCompare(b.d.name));
  }, [descriptors, registeredSources]);

  const visibleTiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return tiles;
    return tiles.filter(({ d }) =>
      d.name.toLowerCase().includes(q) ||
      d.id.toLowerCase().includes(q) ||
      (d.description || "").toLowerCase().includes(q) ||
      d.provider.name.toLowerCase().includes(q),
    );
  }, [tiles, filter]);

  // Open what the address names once the catalogue has loaded, and again when
  // it was read again because no collector offered it. An address
  // whose setup has nothing left to do leads to the source's page instead.
  useEffect(() => {
    if (loading || loadError || !sourceType) return;
    const tile = tiles.find(({ d }) => d.id === sourceType);
    if (!tile) {
      setStep("unavailable");
      return;
    }
    const { d, entry } = tile;
    if (accounts) {
      if (entry.kind === "accounts") {
        setDescriptor(d);
        setStep("accounts");
      } else {
        onReplace?.(catalogueEntryPath(d, entry));
      }
      return;
    }
    const source = sourceId ? registeredSources.find((s) => s.id === sourceId) : null;
    if (sourceId && !source) {
      onReplace?.(sourceSetupPath(d.id));
      return;
    }
    const state = source
      ? describeSourceState(d, source, devices)
      : describeTileState(d, registeredSources, devices);
    if (state.kind === "configured" && !hasSourceSetupGuide(d)) {
      onReplace?.(source ? sourcePagePath(source.id) : catalogueEntryPath(d, entry));
      return;
    }
    selectDescriptor(d, state);
  }, [loading, reread]);

  /** Go to `next`; the catalogue is another address, so another flow. */
  function showStep(next) {
    if (next === "picker") onBackToCatalogue?.();
    else setStep(next);
  }

  // --- Picker step ---
  function selectDescriptor(d, state) {
    setDescriptor(d);
    setParams({});
    setAddSettings({});
    addSettingsRef.current = {};
    setParamErrors({});
    setDiscoveredAccounts(null);
    setSelectedAccounts([]);
    resetAuthState();
    setFlowError(null);
    setFlowNotice(null);
    setPendingDevices([]);
    setTileState(state ?? null);
    setMoveTarget(null);
    setMemberAction(null);

    if (hasSourceSetupGuide(d)) {
      setStep("installation");
      return;
    }

    // A source another device already hosts is joined or moved, not added.
    if (state?.kind === "join") {
      setStep("join");
      return;
    }
    if (state?.kind === "exclusive") {
      setStep("exclusive");
      return;
    }
    if (state?.kind === "enable") {
      setStep("enable");
      return;
    }
    if (state?.kind === "configure") {
      setStep("configure");
      return;
    }
    if (state?.kind === "paused") {
      setStep("paused");
      return;
    }
    startAddOn(d, devicesForAddState(d, state));
  }

  /**
   * Multi-collector dispatch: when only one device advertises the
   * descriptor we silently pick it; when several do, the user picks via
   * the devicePick step. The union endpoint always populates `devices`
   * (empty when no collector hosts it, which shouldn't reach the picker
   * because the row is filtered out).
   */
  function startAddOn(d, devs) {
    if (devs.length === 0) {
      setStep("unavailable");
      return;
    }
    if (devs.length === 1) {
      applyDeviceSelection(d, devs[0]);
      return;
    }
    setPendingDevices(devs);
    setStep("devicePick");
  }

  function pickDeviceAndContinue(picked) {
    if (!descriptor) return;
    applyDeviceSelection(descriptor, picked);
  }

  // --- Member config: atomic join, or an addressed edit for an existing member ---
  async function applyMemberAction(action, collectedParams) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStep("adding");
    try {
      const memberConfig = memberConfigForDescriptor(descriptor, collectedParams);
      if (action.kind === "join") {
        const { members } = await joinSourceMember(
          action.source.id,
          action.device.id,
          memberConfig,
        );
        setFinalResult({
          sourceIds: [],
          joined: [
            { source: action.source, device: action.device, members: (members ?? []).length },
          ],
        });
      } else {
        await updateSourceMemberConfig(action.source.id, action.device.id, memberConfig ?? {});
        setFinalResult({
          sourceIds: [],
          updated: [memberUpdateOutcome(action.source, action.device)],
        });
      }
      setStep("done");
      onAdded?.([action.source.id]);
    } catch (e) {
      setFlowError(errorText(e));
      setStep("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  function beginMemberAction(kind, source, device) {
    const action = { kind, source, device };
    setDeviceId(device.id);
    setCollectorName(device.name || null);
    setMemberAction(action);
    setParams({});
    setParamErrors({});
    if (memberParams(descriptor).length > 0) setStep("params");
    else void applyMemberAction(action, {});
  }

  function joinFrom(source, device) {
    beginMemberAction("join", source, device);
  }

  async function enableDesiredMode(source, desiredMode, continuation) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStep("adding");
    try {
      await enableSourceMultiDeviceMode(source.id, desiredMode);
      if (continuation?.device) {
        const transitioned = { ...source, multiDeviceMode: desiredMode };
        let members;
        try {
          ({ members } = await joinSourceMember(
            source.id,
            continuation.device.id,
            continuation.memberConfig,
          ));
        } catch (e) {
          setFinalResult({
            sourceIds: [],
            joined: [],
            updated: [],
            refused: [
              {
                sourceId: source.id,
                reason: `${desiredMode} mode was enabled, but ${continuation.device.name} could not join: ${errorText(e)}`,
              },
            ],
          });
          onAdded?.([source.id]);
          setStep("done");
          return;
        }
        setFinalResult({
          sourceIds: [],
          joined: [
            {
              source: transitioned,
              device: continuation.device,
              members: (members ?? []).length,
            },
          ],
          updated: [],
          refused: [],
        });
        onAdded?.([source.id]);
        setStep("done");
        return;
      }
      const refreshed = await getAdminSources();
      const items = refreshed.items || [];
      setRegisteredSources(items);
      const updated = sourceId ? items.find((s) => s.id === sourceId) : null;
      const next = updated
        ? describeSourceState(descriptor, updated, devices)
        : describeTileState(descriptor, items, devices);
      setTileState(next);
      if (["join", "configure"].includes(next.kind)) setStep(next.kind);
      else {
        setFlowNotice(`${source.id} now uses ${desiredMode} mode.`);
        setStep("notice");
      }
      onAdded?.([source.id]);
    } catch (e) {
      setFlowError(errorText(e));
      setStep("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  // --- Exclusive step: a one-host source, moved to a chosen collector ---
  async function moveTo(source, device) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setMoveTarget(null);
    setStep("adding");
    try {
      await moveSourceToDevice(source.id, device.id);
      setFinalResult({
        sourceIds: [],
        moved: { source, device, fromName: deviceName(devices, source.deviceId) },
      });
      setStep("done");
      onAdded?.([source.id]);
    } catch (e) {
      setFlowError(errorText(e));
      setStep("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  // --- Paused step: a configured source that is paused, resumed in place ---
  async function resumePaused(source) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStep("adding");
    try {
      await resumeSource(source.id);
      setFinalResult({
        sourceIds: [],
        resumed: { source, hostName: deviceName(devices, source.deviceId) },
      });
      setStep("done");
      onAdded?.([source.id]);
    } catch (e) {
      setFlowError(errorText(e));
      setStep("error");
    } finally {
      inFlightRef.current = false;
    }
  }

  // --- Params step ---
  async function validateAndContinue() {
    if (!descriptor) return;
    const errors = {};
    const paramsToValidate = memberAction ? memberParams(descriptor) : descriptor.params || [];
    // Required check first
    for (const p of paramsToValidate) {
      const v = (params[p.name] || "").trim();
      if (p.required && !v) errors[p.name] = t("sources.add.paramRequired", { label: p.label });
    }
    // Server-side validation for non-empty values
    if (Object.keys(errors).length === 0) {
      for (const p of paramsToValidate) {
        const v = params[p.name];
        if (!shouldValidateParam(p, v)) continue;
        try {
          const r = await validateSourceParam({
            deviceId,
            descriptorId: descriptor.id,
            paramName: p.name,
            value: v,
          });
          if (!r.valid) errors[p.name] = r.error || t("sources.add.paramInvalid");
        } catch (e) {
          errors[p.name] = errorText(e);
        }
      }
    }
    const settingFields = memberAction ? [] : addTimeSettingFields(descriptor, deviceById(deviceId));
    const chosen = splitAddTimeSettings(settingFields, addSettings);
    for (const field of settingFields) {
      const problem = settingValueProblem(field, chosen.params[field.name] ?? chosen.settings[field.name]);
      if (problem) errors[field.name] = problem;
    }
    if (Object.keys(errors).length === 0) {
      for (const field of settingFields) {
        const value = chosen.params[field.name];
        if (!field.hostCheck || value === undefined) continue;
        try {
          const r = await validateSourceParam({
            deviceId,
            descriptorId: descriptor.id,
            paramName: field.name,
            value,
          });
          if (!r.valid) errors[field.name] = r.error || t("sources.add.paramInvalid");
        } catch (e) {
          errors[field.name] = errorText(e);
        }
      }
    }
    setParamErrors(errors);
    if (Object.keys(errors).length > 0) return;
    if (memberAction) {
      await applyMemberAction(memberAction, params);
      return;
    }
    addSettingsRef.current = chosen.settings;
    advanceFromParams(descriptor, { ...params, ...chosen.params });
  }

  // After params (or if no params), decide the next step: discover / auth / add
  function advanceFromParams(d, collectedParams) {
    // Auth-required sources: run discover first if available, else jump to auth.
    if (d.hasAuthFlow) {
      if (d.hasDiscover) {
        runDiscover(d);
      } else {
        startAuth(d, collectedParams);
      }
      return;
    }
    // Local sources
    if (d.authType === "local") {
      if (d.hasDiscover) {
        runDiscover(d);
      } else {
        setStep("adding");
        void localAccountId(d, deviceIdRef.current, collectedParams)
          .then((accountId) => advanceToAdd(d, [accountId], collectedParams))
          .catch((e) => {
            setFlowError(errorText(e));
            setStep("error");
          });
      }
      return;
    }
    setSelectedAccounts(["local"]);
    advanceToAdd(d, ["local"], collectedParams);
  }

  // --- Discover step ---
  async function runDiscover(d) {
    setStep("discover");
    setDiscoveredAccounts(null);
    try {
      const result = await discoverSourceAccounts(d.id, deviceIdRef.current);
      const accounts = result.accounts || [];
      // Read from ref — React state may not have settled yet when
      // runDiscover is called synchronously after setSnapshot.
      const configured = snapshotRef.current.configured || {};
      const alreadyAdded = new Set(
        accounts.filter((a) => configured[`${d.id}:${a}`]?.enabled),
      );
      const newAccounts = accounts.filter((a) => !alreadyAdded.has(a));
      setDiscoveredAccounts({ all: accounts, alreadyAdded: [...alreadyAdded], newAccounts });
      if (d.hasAuthFlow && newAccounts.length === 0) {
        // No pre-discovered account — fall through to auth flow.
        startAuth(d, params);
      } else if (!d.hasAuthFlow && newAccounts.length === 0) {
        // Local source with nothing to pick. "Nothing left to add" is a
        // normal outcome, not a failure — only a source that isn't present on
        // the host at all is an error the user can act on.
        if (accounts.length === 0) {
          setFlowError(
            `${d.name} not found on this system. Make sure Full Disk Access is granted if this is an Apple source.`,
          );
          setStep("error");
        } else {
          setFlowNotice(
            accounts.length === 1
              ? `${d.name} (${accounts[0]}) is already configured.`
              : `All ${accounts.length} ${d.name} accounts are already configured.`,
          );
          setStep("notice");
        }
      } else if (newAccounts.length === 1) {
        setSelectedAccounts(newAccounts);
      } else {
        // Default-select all new accounts
        setSelectedAccounts(newAccounts);
      }
    } catch (e) {
      // Discover failed; if the source has an auth flow, fall through to it.
      if (d.hasAuthFlow) {
        startAuth(d, params);
      } else {
        setFlowError(String(e.message || e));
        setStep("error");
      }
    }
  }

  function confirmDiscoveredAccounts() {
    if (!descriptor) return;
    if (selectedAccounts.length === 0) return;
    advanceToAdd(descriptor, selectedAccounts, params);
  }

  /**
   * Pre-flight credentials check before starting an auth flow. Two shapes:
   *
   *   - A provider-wide credential (an OAuth client id/secret) is collected
   *     once and saved, so the wizard only opens when none is configured.
   *   - A `perAccount` credential IS the account being added, so the wizard
   *     opens every time and its fields are handed to the auth flow rather
   *     than saved. Skipping it because one is already on disk is what made a
   *     second account impossible.
   *
   * Same shape as the CLI's pre-auth pass in commands/add.ts.
   */
  async function maybeRunCredsWizard(d, collectedParams) {
    const spec = d.credentials;
    if (!spec) return false;
    try {
      const status = await getCredentialsStatus(deviceIdRef.current);
      const entry = (status.items || []).find((e) => e.fileKey === spec.fileKey);
      const isAdded = isAccountRegistered(d.id, registeredSources);
      if (!shouldOpenCredentialsWizard(spec, entry, false, isAdded)) return false;
      setCredsWizard({ entry, descriptor: d, collectedParams, perAccount: !!spec.perAccount });
      return true;
    } catch {
      // If the credentials lookup fails, fall through to the auth flow —
      // the auth subprocess will surface the missing-creds error and the
      // SSE handler below routes us back to the wizard.
      return false;
    }
  }

  // --- Auth step (OAuth / QR / device code) ---
  // `credentialFields` present means the wizard just collected them, so the
  // pre-flight is skipped. Without that guard an always-collect gate would
  // reopen the wizard on every resume and never terminate.
  async function startAuth(d, collectedParams, credentialFields) {
    if (!credentialFields && (await maybeRunCredsWizard(d, collectedParams))) return;
    flowContextRef.current = { descriptor: d, params: collectedParams || {} };
    signedInRef.current = [];
    setStep("auth");
    await startAuthRun({
      sourceType: d.id,
      params: collectedParams,
      deviceId: deviceIdRef.current,
      credentials: credentialFields,
    });
  }

  async function cancelAuth() {
    await cancelAuthRun();
    showStep("picker");
  }

  // --- Add ---
  function advanceToAdd(d, accounts, collectedParams) {
    setSelectedAccounts(accounts);
    registerSource(d, accounts, collectedParams);
  }

  /**
   * Register the resolved accounts on the chosen device. Every account the
   * gateway does not list yet is added; each one it does is joined from the
   * device when its type admits a second host.
   *
   * A selection is carried out as far as it goes: an account that cannot be
   * settled — its type allows one host, the device already has it, the
   * gateway refused the join — is collected and reported next to the ones
   * that landed, rather than abandoning the rest of the selection (and any
   * join already committed) at the first refusal.
   */
  async function registerSource(d, accounts, collectedParams) {
    setStep("adding");
    const device = { id: deviceId, name: deviceName(devices, deviceId) };
    const { fresh, configured } = splitConfiguredAccounts(d.id, accounts, registeredSources);
    const joined = [];
    const refused = [];
    const renewed = [];
    const signedIn = signedInRef.current;
    signedInRef.current = [];
    const renewable = renewedBySignIn(d.id, signedIn, registeredSources, deviceId, devices);
    for (const source of renewable) {
      const accountId = source.accountId ?? source.id.slice(d.id.length + 1);
      try {
        await finalizeReauth({ deviceId, providerType: d.provider.id, accountId });
        renewed.push(source.id);
      } catch (e) {
        refused.push({ sourceId: source.id, reason: errorText(e) });
      }
    }
    for (const source of configured) {
      if (renewable.includes(source)) continue;
      const choice = describeAccountChoice(source, deviceId, devices);
      const memberConfig = memberConfigForDescriptor(d, collectedParams);
      const desiredMode = d.multiDeviceMode ?? "exclusive";
      if (
        choice.kind === "exclusive" &&
        d.singleInstance === true &&
        desiredMode !== "exclusive" &&
        fresh.length === 0 &&
        configured.length === 1
      ) {
        setTileState({
          kind: "enable",
          source,
          hostName: choice.hostName,
          desiredMode,
          continuation: { device, memberConfig },
        });
        setStep("enable");
        return;
      }
      if (choice.kind !== "join") {
        refused.push({ sourceId: source.id, reason: accountRefusal(choice, device.name) });
        continue;
      }
      try {
        const { members } = await joinSourceMember(source.id, deviceId, memberConfig);
        joined.push({ source, device, members: (members ?? []).length });
      } catch (e) {
        refused.push({ sourceId: source.id, reason: errorText(e) });
      }
    }
    let sourceIds = [];
    if (fresh.length > 0) {
      try {
        const result = await addSource({
          deviceId,
          descriptorId: d.id,
          accountIds: fresh,
          params:
            collectedParams && Object.keys(collectedParams).length ? collectedParams : undefined,
          settings:
            Object.keys(addSettingsRef.current).length > 0 ? addSettingsRef.current : undefined,
        });
        sourceIds = result.sourceIds || [];
      } catch (e) {
        const reason = errorText(e);
        for (const accountId of fresh) refused.push({ sourceId: `${d.id}:${accountId}`, reason });
      }
    }
    // Refresh unconditionally: a partly-carried-out selection leaves the
    // Sources page stale in exactly the case a caller is tempted to skip.
    onAdded?.([
      ...sourceIds,
      ...joined.map((j) => j.source.id),
      ...renewed,
    ]);
    if (sourceIds.length + joined.length + renewed.length + refused.length === 0) {
      setFlowNotice(`${d.name} is already configured on ${device.name}.`);
      setStep("notice");
      return;
    }
    setFinalResult({ sourceIds, joined, renewed, refused });
    setStep("done");
  }

  // --- Render ---
  // One entry per value of `step`. A lookup keeps each branch readable as the
  // list grows, and makes an unhandled step obvious rather than silently
  // falling through to null.
  const stepViews = {
    picker: () => html`<${Picker}
      tiles=${visibleTiles}
      filter=${filter}
      onFilter=${onFilter}
      registeredSources=${registeredSources}
      onPick=${(d, entry) => onOpen?.(catalogueEntryPath(d, entry))}
      hasDescriptors=${descriptors.length > 0}
    />`,
    accounts: () => html`<${AccountsStep}
      descriptor=${descriptor}
      sources=${catalogueEntry(descriptor, registeredSources).sources}
      devices=${devices}
      furtherLabel=${furtherSetupLabel(descriptor, registeredSources, devices)}
      onOpen=${(source) => onOpen?.(sourcePagePath(source.id))}
      onFurther=${() => onOpen?.(sourceSetupPath(descriptor.id))}
    />`,
    installation: () => html`
      <${SourceSetupGuide} descriptor=${descriptor} />
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${() => showStep("picker")}>${t("sources.add.back")}</button>
      </div>
    `,
    devicePick: () => html`<${DevicePickStep}
      descriptor=${descriptor}
      error=${flowError}
      devices=${pendingDevices}
      onPick=${pickDeviceAndContinue}
      onBack=${() => showStep("picker")}
    />`,
    join: () => html`<${JoinStep}
      descriptor=${descriptor}
      state=${tileState}
      onJoin=${(device) => joinFrom(tileState.source, device)}
      onConfigure=${(device) => beginMemberAction("edit", tileState.source, device)}
      onBack=${() => showStep("picker")}
    />`,
    configure: () => html`<${MemberConfigureStep}
      descriptor=${descriptor}
      state=${tileState}
      onConfigure=${(device) => beginMemberAction("edit", tileState.source, device)}
      onBack=${() => showStep("picker")}
    />`,
    enable: () => html`<${EnableModeStep}
      descriptor=${descriptor}
      state=${tileState}
      onEnable=${() =>
        enableDesiredMode(tileState.source, tileState.desiredMode, tileState.continuation)}
      onBack=${() => showStep("picker")}
    />`,
    exclusive: () => html`<${ExclusiveStep}
      descriptor=${descriptor}
      state=${tileState}
      targets=${moveTargets(tileState.source, devices)}
      onMove=${(device) => setMoveTarget(device)}
      onBack=${() => showStep("picker")}
    />`,
    paused: () => html`<${PausedStep}
      descriptor=${descriptor}
      state=${tileState}
      onResume=${() => resumePaused(tileState.source)}
      onBack=${() => showStep("picker")}
    />`,
    params: () => html`<${ParamsForm}
      descriptor=${
        memberAction ? { ...descriptor, params: memberParams(descriptor) } : descriptor
      }
      params=${params}
      errors=${paramErrors}
      onChange=${setParams}
      settingFields=${memberAction ? [] : addTimeSettingFields(descriptor, deviceById(deviceId))}
      settings=${addSettings}
      onSettingsChange=${setAddSettings}
      onBack=${() => showStep(memberAction ? tileState?.kind ?? "picker" : "picker")}
      onContinue=${validateAndContinue}
    />`,
    discover: () => html`<${DiscoverStep}
      descriptor=${descriptor}
      discovered=${discoveredAccounts}
      selected=${selectedAccounts}
      onToggle=${(a, on) => setSelectedAccounts((sel) => (on ? [...sel, a] : sel.filter((x) => x !== a)))}
      onBack=${() => showStep(descriptor?.params?.length ? "params" : "picker")}
      onContinue=${confirmDiscoveredAccounts}
      onAddAnother=${descriptor?.hasAuthFlow ? () => startAuth(descriptor, params) : null}
    />`,
    auth: () => html`<${AuthStep}
      descriptor=${descriptor}
      state=${authState}
      collectorName=${collectorName}
      onOtherWay=${startAnotherWay}
      onRetry=${retryAuthRun}
      onEnterAgain=${descriptor?.credentials
        ? () => openCredsWizard(descriptor.credentials.fileKey, true)
        : null}
      onCancel=${cancelAuth}
    />`,
    adding: () => html`<div class="add-source-loading">Registering source…</div>`,
    done: () => html`<${DoneStep}
      descriptor=${descriptor}
      result=${finalResult}
      onAddAnother=${sourceId ? null : () => showStep("picker")}
      onClose=${onFinish}
    />`,
    notice: () => html`<${NoticeStep}
      message=${flowNotice}
      onBack=${() => showStep("picker")}
      onClose=${onFinish}
    />`,
    unavailable: () => html`<${UnavailableStep}
      name=${descriptor?.name ?? sourceLabel(sourceType)}
      onBack=${() => showStep("picker")}
    />`,
    error: () => html`<${ErrorStep}
      message=${flowError}
      onBack=${() => showStep("picker")}
      onClose=${onFinish}
    />`,
  };
  const renderStep = () => (stepViews[step] ?? stepViews.error)();

  return html`
    <div class=${`add-source-page${step === "picker" ? " is-catalogue" : ""}`}>
      <${PageHeader}
        descriptor=${descriptor}
        sourceId=${sourceId}
        onBack=${descriptor || sourceType ? () => showStep("picker") : onLeave}
      />
      <div class="add-source-body">
        ${loading
          ? html`<${Loading} variant="cards" label=${t("sources.add.loading")} />`
          : loadError
            ? html`<div class="sources-banner-v2 error">${loadError}</div>`
            : renderStep()}
      </div>
      ${moveTarget && tileState?.source && html`<${ConfirmModal}
        open
        title=${t("sources.add.moveTitle", { id: tileState.source.id, name: moveTarget.name })}
        body=${moveSentence(tileState.source, tileState.hostName, moveTarget.name)}
        confirmLabel=${t("sources.add.moveConfirm")}
        onConfirm=${() => moveTo(tileState.source, moveTarget)}
        onCancel=${() => setMoveTarget(null)}
      />`}
      ${credsWizard && html`<${CredentialsWizard}
        entry=${credsWizard.entry}
        deviceId=${deviceId}
        collectOnly=${credsWizard.perAccount}
        startAtForm=${credsWizard.startAtForm}
        onClose=${(updated, fields) => {
          const pending = credsWizard;
          setCredsWizard(null);
          if (updated && pending) {
            // Resume the auth flow. For a per-account credential the fields
            // ride along rather than having been saved, and passing them also
            // stops the pre-flight reopening the wizard.
            startAuth(pending.descriptor, pending.collectedParams, fields);
          }
        }}
      />`}
    </div>
  `;
}

// ---- Sub-components ----

/**
 * The way back on its own row above the title, as on the access-level pages.
 * In the catalogue it leaves for the Sources list; inside a type's flow it
 * returns to the catalogue, or to the page of the source the flow acts on,
 * and the title names the type. A type's heading takes focus when it opens, so
 * a screen reader hears the new page; the catalogue gives focus to its filter
 * instead.
 */
function PageHeader({ descriptor, sourceId, onBack }) {
  const headingRef = useRef(null);
  // The provider only says something the name does not ("Google" over
  // "Gmail"); a provider named like its source would just repeat the title.
  const showProvider = descriptor && descriptor.provider.name !== descriptor.name;
  useEffect(() => { if (descriptor) headingRef.current?.focus(); }, [descriptor?.id]);
  return html`<header class="access-page-header add-source-page-header">
    <button type="button" class="doc-back access-page-back" onClick=${onBack}>
      ← ${sourceId
        ? sourceLabel(sourceId)
        : descriptor ? t("sources.add.chooseAnother") : t("sources.add.backToSources")}
    </button>
    ${descriptor
      ? html`<div>
          ${!sourceId && html`<span class="access-eyebrow">${t("sources.add.title")}</span>`}
          <h1 ref=${headingRef} tabIndex="-1" class="add-source-page-title">
            <span class="add-source-page-icon">${descriptorIcon(descriptor)}</span>
            ${descriptor.name}
          </h1>
          ${(showProvider || descriptor.experimental) && html`<p class="add-source-page-meta">
            ${showProvider && descriptor.provider.name}
            ${descriptor.experimental && html`<span class="add-source-experimental">${t("sources.add.experimental")}</span>`}
          </p>`}
        </div>`
      : html`<h1 ref=${headingRef} tabIndex="-1" class="add-source-page-title">${t("sources.add.title")}</h1>`}
  </header>`;
}

function NoCollectorHint() {
  const gwUrl = window.location.origin;
  const cmd = `export OMNESIS_GATEWAY_URL=${gwUrl}\n# Find your token in ~/.config/omnesis/token on the gateway host\nexport OMNESIS_TOKEN=YOUR_TOKEN\nnpm run collector`;

  return html`
    <div class="add-source-empty no-collector-hint">
      <strong>${t("sources.add.noCollectorTitle")}</strong>
      <p>${t("sources.add.noCollectorBody")}</p>
      <div class="no-collector-section">
        <span class="no-collector-label">${t("sources.add.noCollectorRunFrom")}</span>
        <${CopyBlock} text=${cmd} />
      </div>
      <p>${t("sources.add.noCollectorChecks")}</p>
    </div>
  `;
}

/** Shown while no connected collector can collect the chosen type. */
function UnavailableStep({ name, onBack }) {
  return html`
    <div class="add-source-form">
      <div class="add-source-empty" role="status">
        <strong>${t("sources.add.unavailableTitle", { name })}</strong>
        <p>${t("sources.add.unavailableBody")}</p>
      </div>
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
      </div>
    </div>
  `;
}

function SourceTile({ item, onPick }) {
  const { d, entry } = item;
  const added = entry.kind !== "add";
  return html`
    <button
      class=${`add-source-tile${added ? " is-added" : ""}`}
      key=${d.id}
      onClick=${() => onPick(d, entry)}
      title=${d.description}
    >
      <span class="add-source-tile-icon">${descriptorIcon(d)}</span>
      <span class="add-source-tile-name">${d.name}</span>
      <span class="add-source-tile-state">${catalogueEntryLabel(entry)}</span>
      ${added && html`<${OpensArrow} class="add-source-tile-arrow" />`}
    </button>
  `;
}

/** The arrow of a row or tile that opens a page. */
function OpensArrow({ class: className }) {
  return html`<svg aria-hidden="true" class=${className} viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3l5 5-5 5"/></svg>`;
}

function Picker({ tiles, filter, onFilter, registeredSources, onPick, hasDescriptors }) {
  const configuredCount = (registeredSources || []).filter((s) => s.enabled !== false).length;
  // Experimental sources are pulled into their own section below the stable
  // catalogue, so the "Experimental" flag lives in a section heading rather
  // than a per-card badge. The section only renders when at least one
  // experimental source is present (which already implies the gateway is in
  // experimental mode, since the collector hides them otherwise).
  const stable = tiles.filter(({ d }) => !d.experimental);
  const experimental = tiles.filter(({ d }) => d.experimental);

  const filterRef = useRef(null);
  useEffect(() => { filterRef.current?.focus(); }, [hasDescriptors]);

  if (!hasDescriptors) return html`<${NoCollectorHint} />`;

  return html`
    <div class="add-source-picker">
      <input
        class="add-source-filter"
        type="search"
        placeholder=${t("sources.add.filterPlaceholder")}
        aria-label=${t("sources.add.filterLabel")}
        value=${filter}
        onInput=${(e) => onFilter(e.target.value)}
        ref=${filterRef}
      />
      ${tiles.length === 0
        ? html`<div class="add-source-empty">${t("sources.add.noMatch", { filter })}</div>`
        : html`
          ${stable.length > 0 && html`
            <div class="add-source-grid">
              ${stable.map((item) => html`<${SourceTile} key=${item.d.id} item=${item} onPick=${onPick} />`)}
            </div>
          `}
          ${experimental.length > 0 && html`
            <div class="add-source-section-heading">${t("sources.add.experimental")}</div>
            <div class="add-source-grid">
              ${experimental.map((item) => html`<${SourceTile} key=${item.d.id} item=${item} onPick=${onPick} />`)}
            </div>
          `}
        `}
      <${MoreSourcesLink} />
      ${configuredCount > 0 && html`
        <div class="add-source-footer-hint">${t("sources.add.configuredCount", { count: configuredCount })}</div>
      `}
    </div>
  `;
}

/** Where to go for a source no connected device can collect: another device brings its own. */
function MoreSourcesLink() {
  return html`
    <a class="add-source-more" href="/portal/settings/devices">
      <${KindIcon} kind="collector" size=${18} class="add-source-more-icon" />
      <span class="add-source-more-text">
        <strong>${t("sources.add.moreTitle")}</strong>
        <span>${t("sources.add.moreBody")}</span>
      </span>
      <${OpensArrow} class="add-source-more-arrow" />
    </a>
  `;
}

/** The added sources of one type, each opening its page, then another setup. */
function AccountsStep({ descriptor, sources, devices, furtherLabel, onOpen, onFurther }) {
  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">${t("sources.add.accountsHint")}</p>
      <div class="add-source-accounts">
        ${sources.map((source) => {
          const host = devices.find((d) => d.id === source.deviceId);
          return html`
            <button type="button" class="member-picker-item" key=${source.id} onClick=${() => onOpen(source)}>
              <span class="member-picker-item-name">${accountRowLabel(source.id, sourceLabel(source.id), descriptor.name)}</span>
              <span class="member-picker-item-hint">
                ${source.enabled === false ? t("sources.add.tile.paused") : host?.name}
              </span>
              <${OpensArrow} class="add-source-account-arrow" />
            </button>
          `;
        })}
        ${furtherLabel && html`
          <button type="button" class="member-picker-item add-source-account-further" onClick=${onFurther}>
            <span class="member-picker-item-name">${furtherLabel}</span>
          </button>
        `}
      </div>
    </div>
  `;
}

/**
 * Multi-collector device picker — shown after the user selects a source
 * that's advertised by more than one online collector. Auto-skipped when
 * exactly one collector hosts the source.
 */
function DevicePickStep({ descriptor, devices, error, onPick, onBack }) {
  return html`
    <div class="add-source-form">
      ${error && html`<div class="sources-banner-v2 error">${error}</div>`}
      <p class="add-source-step-hint">
        ${tRich("sources.add.multiCollector", { name: html`<strong>${descriptor.name}</strong>` })}
      </p>
      <${DeviceList} devices=${devices.map((d) => ({ ...d, kind: "collector" }))} onPick=${onPick} />
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
      </div>
    </div>
  `;
}

/**
 * A short list of devices to pick one from — the member picker's rows, with
 * an optional selection. `hint` is drawn on the right of a row.
 */
function DeviceList({ devices, selectedId, onPick }) {
  return html`
    <div class="member-picker-list" role="radiogroup">
      ${devices.map((d) => html`
        <button
          type="button"
          role="radio"
          aria-checked=${d.id === selectedId}
          class=${`member-picker-item${d.id === selectedId ? " selected" : ""}`}
          key=${d.id}
          onClick=${() => onPick(d)}
        >
          <${KindIcon} kind=${d.kind} size=${14} class="member-picker-item-icon" />
          <span class="member-picker-item-name">${d.name}</span>
          ${d.hint && html`<span class="member-picker-item-hint">${d.hint}</span>`}
        </button>
      `)}
    </div>
  `;
}

/**
 * Join a configured source from a device of the operator's choosing. The
 * mode's sentence names the chosen device, so the operator reads what the
 * join means for it before confirming.
 */
function JoinStep({ descriptor, state, onJoin, onConfigure, onBack }) {
  const [picked, setPicked] = useState(state.candidates.length === 1 ? state.candidates[0] : null);
  const mode = state.source.multiDeviceMode;
  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">
        ${tRich("sources.add.joinHint", {
          name: html`<strong>${descriptor.name}</strong>`,
          id: html`<code>${state.source.id}</code>`,
          hostName: html`<strong>${state.hostName}</strong>`,
          mode,
        })}
      </p>
      <${DeviceList}
        devices=${state.candidates.map((c) => ({ ...c, hint: c.online ? null : t("sources.member.offline") }))}
        selectedId=${picked?.id}
        onPick=${setPicked}
      />
      ${picked && html`<p class="add-source-step-hint">${joinModeSentence(mode, picked.name)}</p>`}
      ${(state.members ?? []).length > 0 && html`
        <p class="add-source-step-hint">${t("sources.add.orUpdateMember")}</p>
        <div class="add-source-actions">
          ${state.members.map((member) => html`
            <button class="btn-tiny" key=${member.id} onClick=${() => onConfigure(member)}>
              ${t("sources.add.configureName", { name: member.name })}
            </button>
          `)}
        </div>
      `}
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-primary" disabled=${!picked} onClick=${() => picked && onJoin(picked)}>
          ${t("sources.add.joinFrom", { name: picked ? picked.name : "…" })}
        </button>
      </div>
    </div>
  `;
}

/** Pick an existing member whose host-local parameters should be replaced. */
function MemberConfigureStep({ descriptor, state, onConfigure, onBack }) {
  const [picked, setPicked] = useState(state.members.length === 1 ? state.members[0] : null);
  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">
        ${tRich("sources.add.memberConfigureHint", { name: html`<strong>${descriptor.name}</strong>` })}
      </p>
      <${DeviceList}
        devices=${state.members}
        selectedId=${picked?.id}
        onPick=${setPicked}
      />
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button
          class="btn-primary"
          disabled=${!picked}
          onClick=${() => picked && onConfigure(picked)}
        >${t("sources.add.configureName", { name: picked ? picked.name : "…" })}</button>
      </div>
    </div>
  `;
}

/** Explicitly adopt a descriptor's multi-device mode for already stored data. */
function EnableModeStep({ descriptor, state, onEnable, onBack }) {
  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">
        ${tRich("sources.add.enableModeHint", { name: html`<strong>${descriptor.name}</strong>`, mode: state.desiredMode })}
      </p>
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-primary" onClick=${onEnable}>
          ${t("sources.add.enableModeBtn", { mode: state.desiredMode })}
        </button>
      </div>
    </div>
  `;
}

/**
 * The refusal for a source whose type allows one host, with the way out: a
 * move to another collector, confirmed separately since the current host
 * stops syncing it. The step is only reached when there is a collector to
 * move to — a single-instance source has one account id, so "add it on
 * another collector instead" would resolve to this very source again.
 */
function ExclusiveStep({ descriptor, state, targets, onMove, onBack }) {
  const [picked, setPicked] = useState(targets.length === 1 ? targets[0] : null);
  return html`
    <div class="add-source-form">
      <div class="sources-banner-v2 info">
        ${tRich("sources.add.exclusiveBanner", {
          name: html`<strong>${descriptor.name}</strong>`,
          id: html`<code>${state.source.id}</code>`,
          hostName: html`<strong>${state.hostName}</strong>`,
        })}
      </div>
      ${targets.length > 0
        ? html`
          <p class="add-source-step-hint">${t("sources.add.moveHint", { hostName: state.hostName })}</p>
          <${DeviceList}
            devices=${targets.map((t) => ({ id: t.id, name: t.name, kind: "collector", hint: t.online === false ? t("sources.member.offline") : null }))}
            selectedId=${picked?.id}
            onPick=${setPicked}
          />
        `
        : html`<p class="add-source-step-hint">${t("sources.add.noOtherCollector")}</p>`}
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        ${targets.length > 0 && html`
          <button class="btn-primary" disabled=${!picked} onClick=${() => picked && onMove(picked)}>
            ${t("sources.add.moveToBtn", { name: picked ? picked.name : "…" })}
          </button>
        `}
      </div>
    </div>
  `;
}

/**
 * A configured source that is paused. Adding it again would collide with the
 * row that already exists, so the way out is to resume that row — named with
 * the host it lives on, since that is where syncing starts again.
 */
function PausedStep({ descriptor, state, onResume, onBack }) {
  const [busy, setBusy] = useState(false);
  return html`
    <div class="add-source-form">
      <div class="sources-banner-v2 info">
        ${tRich("sources.add.pausedBanner", {
          name: html`<strong>${descriptor.name}</strong>`,
          id: html`<code>${state.source.id}</code>`,
          hostName: html`<strong>${state.hostName}</strong>`,
        })}
      </div>
      <p class="add-source-step-hint">
        ${t("sources.add.pausedHint", { hostName: state.hostName })}
      </p>
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button
          class="btn-primary"
          disabled=${busy}
          onClick=${() => { setBusy(true); onResume(); }}
        >${t("sources.add.resumeBtn")}</button>
      </div>
    </div>
  `;
}

/**
 * The line under an input.
 *
 * A source's own help text when it has one, because only the source can say
 * what its setting means or what leaving it blank will do. Failing that, a
 * path gets a generic note: this form is the one place an operator learns that
 * a home-relative path is accepted at all.
 */
export function paramHint(p) {
  if (p.help) return p.help;
  if (p.type === "path") return t("sources.add.pathHint");
  return null;
}

/**
 * The settings an add can choose besides its form: the source's own that the
 * form leaves out, then Omnesis's. Only when the device the source is added
 * on applies them before its first sync and its descriptor declares them;
 * otherwise none, and they are changed after the add.
 */
export function addTimeSettingFields(descriptor, device) {
  if (device?.capabilities?.sourceSettings !== true) return [];
  if (!Array.isArray(descriptor?.settings)) return [];
  const onForm = new Set((descriptor.params ?? []).map((p) => p.name));
  const own = descriptor.settings.filter((field) => !onForm.has(field.name));
  const ownNames = new Set(own.map((field) => field.name));
  const omnesis = (descriptor.frameworkSettings ?? []).filter((field) => !ownNames.has(field.name));
  return [
    ...own.map((field) => ({ ...field, owner: "source" })),
    ...omnesis.map((field) => ({ ...field, owner: "omnesis" })),
  ];
}

/**
 * Split the chosen settings by where they go: the source's own travel with
 * its params, as text; Omnesis's travel as the add's `settings`. A blank
 * entry was not chosen.
 */
export function splitAddTimeSettings(fields, values) {
  const params = {};
  const settings = {};
  for (const field of fields) {
    const value = values?.[field.name];
    if (value === undefined || value === "") continue;
    if (field.owner === "omnesis") settings[field.name] = value;
    else params[field.name] = String(value);
  }
  return { params, settings };
}

function AddTimeSettings({ fields, values, errors, onChange }) {
  const [open, setOpen] = useState(Object.keys(values ?? {}).length > 0);
  return html`
    <details class="add-source-settings" open=${open} onToggle=${(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span class="add-source-settings-title">${t("sources.add.moreSettings")}</span>
        <span class="add-source-settings-hint">${t("sources.add.moreSettingsHint")}</span>
      </summary>
      <div class="add-source-settings-rows">
        ${fields.map(
          (field) => html`<${SettingRow}
            key=${field.name}
            id=${`add-setting-${field.name}`}
            field=${field}
            error=${errors?.[field.name]}
            control=${html`<${SettingInput}
              id=${`add-setting-${field.name}`}
              field=${field}
              value=${values?.[field.name] ??
              (field.kind === "boolean" && !isThreeWaySwitch(field) ? field.default === true : "")}
              placeholder=${settingPlaceholder(field)}
              onValue=${(value) => onChange({ ...values, [field.name]: value })}
            />`}
          />`,
        )}
      </div>
    </details>
  `;
}

export function ParamsForm({
  descriptor,
  params,
  errors,
  onChange,
  onBack,
  onContinue,
  settingFields = [],
  settings = {},
  onSettingsChange,
}) {
  return html`
    <div class="add-source-form">
      <${SetupMarkdown} className="add-source-step-hint" text=${descriptor.description} />
      ${(descriptor.params ?? []).map((p) => html`
        <div class="form-group" key=${p.name}>
          <label for=${`add-source-param-${p.name}`}>${p.label}${p.required ? html`<span class="add-source-req"> *</span>` : null}</label>
          ${p.type === "select" && p.options
            ? html`<select
                id=${`add-source-param-${p.name}`}
                value=${params[p.name] || ""}
                onChange=${(e) => onChange({ ...params, [p.name]: e.target.value })}
              >
                <option value="">—</option>
                ${p.options.map((o) => html`<option value=${o.value} key=${o.value}>${o.label}</option>`)}
              </select>`
            : html`<input
                id=${`add-source-param-${p.name}`}
                type=${p.type === "secret" ? "password" : "text"}
                placeholder=${p.placeholder || ""}
                value=${params[p.name] || ""}
                onInput=${(e) => onChange({ ...params, [p.name]: e.target.value })}
              />`}
          ${paramHint(p) && html`<${SetupMarkdown} className="form-hint" text=${paramHint(p)} />`}
          ${errors[p.name] && html`<span class="add-source-field-error">${errors[p.name]}</span>`}
        </div>
      `)}
      ${settingFields.length > 0 &&
      html`<${AddTimeSettings} fields=${settingFields} values=${settings} errors=${errors} onChange=${onSettingsChange} />`}
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-primary" onClick=${onContinue}>${t("sources.add.continue")}</button>
      </div>
    </div>
  `;
}

function DiscoverStep({ descriptor, discovered, selected, onToggle, onBack, onContinue, onAddAnother }) {
  if (!discovered) {
    return html`<div class="add-source-loading">${t("sources.add.discovering", { name: descriptor.name })}</div>`;
  }
  const { newAccounts, alreadyAdded, fromSignIn } = discovered;
  return html`
    <div class="add-source-form">
      <p class="add-source-step-hint">
        ${fromSignIn
          ? t("sources.add.signInCoversMany", { count: newAccounts.length, name: descriptor.name })
          : newAccounts.length === 0
            ? t("sources.add.foundNone", { name: descriptor.name })
            : newAccounts.length === 1
              ? t("sources.add.foundOne")
              : t("sources.add.foundMany", { count: newAccounts.length })}
      </p>
      ${alreadyAdded.length > 0 && html`
        <div class="add-source-alreadyadded">
          ${t("sources.add.alreadyConfiguredList", { list: alreadyAdded.join(", ") })}
        </div>
      `}
      <div class="add-source-account-list">
        ${newAccounts.map((a) => html`
          <label class="add-source-account" key=${a}>
            <input
              type="checkbox"
              checked=${selected.includes(a)}
              onChange=${(e) => onToggle(a, e.target.checked)}
            />
            <span>${a}</span>
          </label>
        `)}
      </div>
      ${onAddAnother && !fromSignIn && html`
        <button class="add-source-add-another" onClick=${onAddAnother}>
          ${t("sources.add.connectDifferent", { name: descriptor.name })}
        </button>
      `}
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-primary" onClick=${onContinue} disabled=${selected.length === 0}>${t("sources.add.continue")}</button>
      </div>
    </div>
  `;
}

/** The accounts of `sourceIds`, without the stand-in a source with no accounts uses. */
function accountNames(descriptor, sourceIds) {
  return sourceIds
    .map((id) => id.slice(descriptor.id.length + 1))
    .filter((account) => account && account !== "local");
}

/**
 * What the flow carried out, and what it could not. A selection is settled
 * account by account, so an add, a join and a refusal can all belong to the
 * same outcome — each is stated rather than the first one standing for all.
 */
function DoneStep({ descriptor, result, onAddAnother, onClose }) {
  const added = result?.sourceIds || [];
  const joined = result?.joined || [];
  const moved = result?.moved || null;
  const resumed = result?.resumed || null;
  const updated = result?.updated || [];
  const renewed = result?.renewed || [];
  const renewedNames = accountNames(descriptor, renewed);
  const refused = result?.refused || [];
  return html`
    <div class="add-source-form">
      ${added.length > 0 && html`
        <div class="sources-banner-v2 info add-source-done">
          <strong>${t("sources.add.doneAddedTitle", { name: descriptor.name })}</strong>
          ${" "}${accountNames(descriptor, added).map((account) => t("sources.add.doneConnectedAs", { account })).join(" ")}
          ${" "}${t("sources.add.doneAddedTail")}
        </div>
      `}
      ${joined.map(({ source, device, members }) => html`
        <div class="sources-banner-v2 info add-source-done" key=${source.id}>
          <strong>${tRich("sources.add.doneJoinedTitle", { device: device.name, id: html`<code>${source.id}</code>` })}</strong>
          ${members > 0 ? t("sources.add.doneJoinedMembers", { count: members }) : ". "}
          ${joinModeSentence(source.multiDeviceMode, device.name)}
          ${!source.pushBased && t("sources.add.doneJoinedReauth")}
        </div>
      `)}
      ${renewed.length > 0 && html`
        <div class="sources-banner-v2 info add-source-done">
          ${(renewedNames.length > 0 ? renewedNames : [descriptor.name]).map((account) => html`
            <div key=${account}>${t("sources.add.doneRenewed", { account })}</div>
          `)}
        </div>
      `}
      ${updated.map((entry) => html`
        <div class="sources-banner-v2 info add-source-done" key=${entry.source.id}>
          <strong>${tRich("sources.add.doneUpdatedTitle", { id: html`<code>${entry.source.id}</code>`, device: entry.device.name })}</strong>
          ${" "}${t("sources.add.doneUpdatedTail")}
        </div>
      `)}
      ${moved && html`
        <div class="sources-banner-v2 info add-source-done">
          <strong>${tRich("sources.add.doneMovedTitle", { id: html`<code>${moved.source.id}</code>`, device: moved.device.name })}</strong>
          ${" "}${t("sources.add.doneMovedTail", { fromName: moved.fromName, device: moved.device.name })}
        </div>
      `}
      ${resumed && html`
        <div class="sources-banner-v2 info add-source-done">
          <strong>${tRich("sources.add.doneResumedTitle", { id: html`<code>${resumed.source.id}</code>` })}</strong>
          ${" "}${t("sources.add.doneResumedTail", { hostName: resumed.hostName })}
        </div>
      `}
      ${refused.map(({ sourceId, reason }) => html`
        <div class="sources-banner-v2 error add-source-done" key=${sourceId}>
          <strong>${tRich("sources.add.doneRefusedTitle", { id: html`<code>${sourceId}</code>` })}</strong> ${" "}${reason}
        </div>
      `)}
      <div class="add-source-actions">
        ${onAddAnother && html`<button class="btn-tiny" onClick=${onAddAnother}>${t("sources.add.addAnother")}</button>`}
        <button class="btn-primary" onClick=${onClose}>${t("sources.add.doneBtn")}</button>
      </div>
    </div>
  `;
}

function NoticeStep({ message, onBack, onClose }) {
  return html`
    <div class="add-source-form">
      <div class="sources-banner-v2 info">${message}</div>
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-primary" onClick=${onClose}>${t("sources.add.doneBtn")}</button>
      </div>
    </div>
  `;
}

function ErrorStep({ message, onBack, onClose }) {
  return html`
    <div class="add-source-form">
      <div class="sources-banner-v2 error">${message || t("sources.add.errorFallback")}</div>
      <div class="add-source-actions">
        <button class="btn-tiny" onClick=${onBack}>${t("sources.add.back")}</button>
        <button class="btn-tiny" onClick=${onClose}>${t("sources.add.backToSources")}</button>
      </div>
    </div>
  `;
}

// ---- helpers ----

export function shouldValidateParam(param, value) {
  return !!value || !!param?.validateWhenEmpty;
}
