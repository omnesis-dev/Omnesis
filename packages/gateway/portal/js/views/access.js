// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Access is the owner-facing control surface for delegated MCP data access.
// It talks in two nouns: access levels, which hold permissions, and
// connections — approved agent installs — each of which uses exactly one
// level. Devices remain operational Omnesis installations and are managed on
// the neighbouring Settings tab.
//
// This file is the façade: it owns the route dispatcher (`AccessView`) and the
// overview state the pages share, and re-exports the public surface of the
// modules under `./access/` so every importer keeps one address:
//
// - `access/access-list.js` — `AccessList`, each access level followed by the
//   connections that use it.
// - `access/level-editor.js` — `LevelEditorPage` and `NewLevelPage`, the
//   pages editing or creating a level.
// - `access/level-decisions.js` — `LevelDecision`, the one screen each
//   permissions decision is made on, whichever page asks.
// - `access/approval-wizard.js` — `ApprovalWizard`, the steps of approving a
//   connection.
// - `access/authorization.js` — `RequestReview` for a pending OAuth request,
//   and the authorization helpers (`authorizationEndpointLabel`,
//   `authorizationErrorMessage`, `authorizationStatusNotice`,
//   `buildAuthorizationSelection`).
// - `access/connection-step.js` — the approval's Connection step, and
//   `initialAuthorizationRules`.
// - `access/host-binding.js` — `HostBindingDialog`, binding a connection to
//   the agent host that calls through it.
// - `access/move-dialog.js` — `MoveConnectionDialog`.
// - `access/pending-requests.js` — `PendingRequests`, the authorization
//   requests still waiting on the owner.
// - `access/sign-in-progress.js` — `SignInProgress`, what an approved agent
//   still has to do before it is connected.
// - `access/connect-dialog.js` — `ConnectAgentDialog`, the MCP server address
//   and the short-code entry that opens a pending request for review.
// - `access/host-agents.js` — `HostAgents`, the connections bound to an agent
//   host, their agents' levels and each person's default for other agents.
// - `access/page-header.js` — `PageHeader` and `BackButton`, the head of a
//   page opened from the list.
// - `access/name-fields.js`, `access/terms.js`, `access/shared.js` — helpers
//   those modules have in common.
//
// The privacy policies a level names live on the neighbouring Policies tab
// (`./policies.js`); a level's terms here link to the one it names.
//
// New Access work belongs in one of those modules, not here.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t, tRich } from "../lib/i18n.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  completeAccessAuthorization,
  deleteAccessLevel,
  getAccessAuthorization,
  getAccessOverview,
  getHostIdentity,
  moveConnectionLevel,
  renameAccessPrincipal,
  revokeAccess,
  updateAccessLevel,
} from "../api.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { usePortalSignal } from "../lib/portal-signals.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { AccessList, accessListIsEmpty, levelEditorPath } from "./access/access-list.js";
import { ApprovalHookEntry } from "./access/approval-hook-entry.js";
import {
  RequestReview,
  authorizationErrorMessage,
  authorizationStatusNotice,
} from "./access/authorization.js";
import { ConnectAgentDialog } from "./access/connect-dialog.js";
import { HostAgents, hostLevelUses } from "./access/host-agents.js";
import { HostBindingDialog } from "./access/host-binding.js";
import { LevelEditorPage, NewLevelPage } from "./access/level-editor.js";
import { MoveConnectionDialog } from "./access/move-dialog.js";
import { BackButton } from "./access/page-header.js";
import { PendingRequests } from "./access/pending-requests.js";
import { SignInProgress, approvedAgent, useSignInProgress } from "./access/sign-in-progress.js";
import {
  hostedClientsHint,
  leadsWithLocalAddress,
  relayPublicAddress,
  tailscalePublicAddress,
  useRelayStatus,
  useTailscaleState,
} from "./access/public-address.js";
import {
  accessLevels,
  connectionEntries,
  errorMessage,
  isLiveConnection,
  levelDevices,
  liveConnectionCount,
} from "./access/shared.js";

export {
  authorizationEndpointLabel,
  authorizationErrorMessage,
  authorizationStatusNotice,
  buildAuthorizationSelection,
} from "./access/authorization.js";
export { initialAuthorizationRules } from "./access/connection-step.js";
export { effectiveAccessState } from "./access/shared.js";

const EMPTY_OVERVIEW = { principals: [], levels: [], oauth: null };
const ACCESS_ROUTE = "/portal/settings/access";
const NEW_LEVEL_ROUTE = "/portal/settings/access/levels/new";
const UNLOADABLE_APPROVAL_MESSAGE = () => t("access.view.unloadableApproval");
// How often the open inventory page re-reads the overview for what no signal
// covers, such as when a connection was last used.
const INVENTORY_REFRESH_MS = 60_000;
/** How often the page looks again while an address is still getting its trusted certificate. */
const CERTIFICATE_PENDING_REFRESH_MS = 10_000;


export function AccessView({
  authorizationId = null,
  levelId = null,
  newLevel = false,
  connectOpen = false,
  completeInPortal = false,
  // Whether the gateway advertises its own Tailscale device. Only then does
  // the page read the device's state, for the address it gives the gateway.
  tailscaleEmbed = false,
  // Whether the gateway has the Watches Lab feature on; only then is the
  // Watches capability offered when permissions are chosen.
  offerWatches = false,
  completeAuthorization = async (approvalId) => {
    const result = await completeAccessAuthorization(approvalId);
    globalThis.location.assign(result.redirectTo);
  },
} = {}) {
  const [overview, setOverview] = useState(EMPTY_OVERVIEW);
  const [hostIdentity, setHostIdentity] = useState({ bindings: [], audiences: [] });
  // The connection whose agent-host binding is open in its dialog.
  const [hostBindingFor, setHostBindingFor] = useState(null);
  const [overviewReady, setOverviewReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [connectLocal, setConnectLocal] = useState(false);
  const relayStatus = useRelayStatus(connectOpen || connectLocal);
  const relay = relayPublicAddress(relayStatus, overview.oauth);
  const tailscaleState = useTailscaleState(tailscaleEmbed, connectOpen || connectLocal);
  const tailscale = tailscalePublicAddress(tailscaleEmbed, tailscaleState, overview.oauth);
  // The pending request under review, with the gateway's `connection`
  // proposal for it. The gateway sends a proposal with every pending request;
  // a lookup without one cannot be reviewed and the page says so.
  const [pending, setPending] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const noticeRef = useRef(null);
  useEffect(() => { if (notice) noticeRef.current?.focus?.(); }, [notice, newLevel, levelId]);
  // The connection a Remove is being confirmed for, and the level that goes
  // with it when it is that level's last connection.
  const [removal, setRemoval] = useState(null);
  const [alsoDeleteLevel, setAlsoDeleteLevel] = useState(false);
  const [levelDeletion, setLevelDeletion] = useState(null);
  const [confirming, setConfirming] = useState(false);
  // Set synchronously while a confirmed removal, deletion or move is on its
  // way to the gateway. The disabled buttons only follow on the next render, so
  // a second press in the same moment is refused here rather than sent twice.
  const inFlightRef = useRef(false);
  const activeAuthorization = useRef(authorizationId);
  activeAuthorization.current = authorizationId;
  const refreshSequence = useRef(0);
  // The connection the move dialog is open for, with the dialog's own state.
  const [moving, setMoving] = useState(null);
  // What a window opened only to finish one request says once there is
  // nothing left to finish: the client completed on its own. Set only when
  // `completeInPortal`; the whole portal reports the same outcome as a notice.
  const [done, setDone] = useState("");
  // Set while a window opened only to finish one request hands it back to the
  // client. The browser is about to leave for the client's callback, so the
  // page says it is on its way rather than showing a review that is over.
  const [completing, setCompleting] = useState(false);
  const detailHeadingRef = useRef(null);
  const accessHeadingRef = useRef(null);
  const detail = Boolean(authorizationId || levelId || newLevel);
  const previousDetailRef = useRef(detail);

  /**
   * Re-reads the agent hosts. A failed read keeps what the page shows: the
   * hosts are a section of the page, not a reason to take it away.
   */
  async function loadHostIdentity() {
    try {
      const loaded = await getHostIdentity();
      setHostIdentity({ bindings: loaded?.bindings ?? [], audiences: loaded?.audiences ?? [] });
    } catch {
      // Keeps the last read.
    }
  }

  /**
   * Re-reads the overview. A `background` read is the page keeping itself
   * current, and it leaves the page's banners to the actions that raised
   * them: a failed read changes nothing — what the page shows is what it
   * read a moment ago, and taking that away would close a dialog the owner
   * is typing into — and a successful one clears only a failed load's own
   * banner, never a removal's.
   */
  async function refresh({ background = false, expectedAuthorizationId } = {}) {
    const sequence=++refreshSequence.current;
    const current=()=>sequence===refreshSequence.current && (expectedAuthorizationId===undefined || activeAuthorization.current===expectedAuthorizationId);
    try {
      void loadHostIdentity();
      const loaded = await getAccessOverview();
      if(!current()) return null;
      setOverview(loaded);
      setOverviewReady(true);
      if (!background || !overviewReady) setError("");
      return loaded;
    } catch (error) {
      if (!current() || background) return null;
      setOverviewReady(false);
      setError(errorMessage(error, t("access.view.loadError")));
      return null;
    } finally {
      if(current()) setLoading(false);
    }
  }

  /**
   * The gateway refused a decision because what it was checked against moved
   * while the review was open. The request is looked up again — the proposal
   * it came with may name a level or connection that is gone, so it is
   * recomputed rather than reused — beside the overview; the review rebuilds
   * from both. Returns null when the page has moved on instead — including
   * to saying the refreshed lookup cannot be reviewed.
   */
  async function reloadPending() {
    const id=authorizationId;
    const [result, loaded] = await Promise.all([getAccessAuthorization(id), refresh({expectedAuthorizationId:id})]);
    if(activeAuthorization.current!==id || result.request.approvalId!==id) return null;
    if (result.request.status !== "pending") {
      await finishDecision(result.request.status);
      return null;
    }
    if (!loaded) return null;
    const fresh = { request: result.request, connection: result.connection ?? null };
    setPending(fresh);
    return fresh.connection ? { ...fresh, overview: loaded } : null;
  }

  /**
   * Hands a decided request back to the client that asked. The client may
   * have collected its answer already — it polls the same request — and the
   * gateway then refuses to issue a second code as `already-decided`. That is
   * the connection finished, not a failure, and the window says so. Any other
   * refusal is returned as the sentence to show, for the caller to place
   * after whatever else it reloads.
   */
  async function completeForClient(approvalId) {
    try {
      await completeAuthorization(approvalId);
      return null;
    } catch (error) {
      if (error?.serverMessage === "already-decided") {
        setDone(t("access.view.alreadyFinished"));
        return null;
      }
      return authorizationErrorMessage(error, t("access.view.mcpFinishError"));
    }
  }

  useEffect(() => { refresh(); }, []);
  // The inventory and an open level follow the gateway: a request arriving, or
  // access changed on a phone or in another tab, is signalled, and the page
  // re-reads at once; the slow read covers what no signal does. A request under
  // review does not: it holds what it loaded, and its own reloads are the
  // conflict path. Neither does a level being created, which nothing can change.
  const following = !authorizationId && !newLevel;
  usePortalSignal("access", () => { void refresh({ background: true }); }, { enabled: following });
  useVisiblePoll(
    () => { void refresh({ background: true }); },
    INVENTORY_REFRESH_MS,
    { enabled: following },
  );
  const signIn = useSignInProgress(() => refresh({ background: true }), { enabled: !detail });
  // What the page says next takes the place of an earlier approval's progress.
  useEffect(() => { if (notice) signIn.follow(null); }, [notice]);
  // An address whose trusted certificate is on its way is looked at again
  // often, so the agents it blocks open up as soon as the certificate lands.
  const certificateArriving = overview.oauth?.resources?.some((entry) => entry.certificatePending === true) ?? false;
  useVisiblePoll(
    () => { void refresh({ background: true }); },
    CERTIFICATE_PENDING_REFRESH_MS,
    { enabled: !detail && certificateArriving },
  );
  useEffect(() => {
    let cancelled = false;
    if (!authorizationId) {
      setPending(null);
      setDetailLoading(false);
      return () => { cancelled = true; };
    }
    setDetailLoading(true);
    setPending(null);
    getAccessAuthorization(authorizationId)
      .then((result) => {
        if (cancelled) return;
        if (result.request.status !== "pending") {
          setPending(null);
          if (
            completeInPortal &&
            !result.request.requiresAnswer &&
            ["approved", "denied"].includes(result.request.status)
          ) {
            setCompleting(true);
            void completeForClient(result.request.approvalId).then((failure) => {
              if (failure && !cancelled) {
                setCompleting(false);
                setError(failure);
              }
            });
            return;
          }
          setNotice(authorizationStatusNotice(result.request.status));
          replaceRoute(ACCESS_ROUTE);
          return;
        }
        setPending({ request: result.request, connection: result.connection ?? null });
      })
      .catch((error) => {
        if (!cancelled) {
          setError(authorizationErrorMessage(error, t("access.view.authLoadError")));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => { cancelled = true; };
  }, [authorizationId]);
  useEffect(() => {
    if (!detail && previousDetailRef.current) accessHeadingRef.current?.focus();
    previousDetailRef.current = detail;
  }, [detail]);

  const entries = useMemo(() => connectionEntries(overview), [overview]);
  const levels = useMemo(() => accessLevels(overview), [overview]);
  const activeConnectionCount = entries.filter((entry) => entry.state === "active").length;

  /**
   * Leaves a request the review has finished with. The review stays on the
   * page, its controls disabled, until the route has moved on — the route
   * change is what clears it — so nothing in between reads as the request
   * having gone missing. The list is re-read after the route is replaced.
   */
  async function finishDecision(decision, { replaces = null } = {}) {
    const completingRequest = pending?.request ?? null;
    if (
      (decision === "approve" || decision === "deny") &&
      completingRequest &&
      !completingRequest.requiresAnswer &&
      completeInPortal
    ) {
      setCompleting(true);
      const failure = await completeForClient(completingRequest.approvalId);
      if (failure) {
        setCompleting(false);
        setPending(null);
        setError(failure);
        replaceRoute(ACCESS_ROUTE);
        await refresh({ background: true });
      }
      return;
    }
    if (decision === "approve") {
      setNotice("");
      signIn.follow(approvedAgent(overview, replaces));
      replaceRoute(ACCESS_ROUTE);
      await refresh();
      return;
    }
    setNotice(
      decision === "deny"
        ? t("access.view.deniedNotice")
        : decision === "expired"
          ? t("access.view.expiredNotice")
          : t("access.view.resolvedElsewhereNotice"),
    );
    replaceRoute(ACCESS_ROUTE);
    await refresh();
  }

  /**
   * Gives a connection the name the owner typed, and answers whether it took.
   * A connection that is gone by the time the name is saved is the page's
   * news, not the field's: the list is re-read so the row goes with it — as a
   * background read, which leaves that sentence on the page.
   */
  async function renameConnection(entry, name) {
    try {
      await renameAccessPrincipal(entry.id, name);
      setError("");
      setNotice(t("access.view.renamedNotice", { oldName: entry.name, newName: name }));
      await refresh();
      return true;
    } catch (error) {
      if (error?.status === 404) {
        setError(t("access.view.connectionNotFound"));
        await refresh({ background: true });
      } else {
        setError(errorMessage(error, t("access.view.connectionRenameError")));
      }
      return false;
    }
  }

  /** The same for a level, saved on the revision the list shows. */
  async function renameLevel(level, name) {
    try {
      await updateAccessLevel(level.id, { expectedRevision: level.revision, name });
      setError("");
      setNotice(t("access.view.renamedNotice", { oldName: level.name, newName: name }));
      await refresh();
      return true;
    } catch (error) {
      const refusal = error?.serverMessage;
      if (error?.status === 404) {
        setError(t("access.view.levelNotFound"));
        await refresh({ background: true });
      } else if (refusal === "level-name-taken") {
        setError(t("access.nameFields.levelTaken"));
      } else if (refusal === "stale-revision") {
        setError(t("access.view.levelRenameStale"));
        await refresh({ background: true });
      } else {
        setError(errorMessage(error, t("access.view.levelRenameError")));
      }
      return false;
    }
  }

  /**
   * Asks to remove a connection, offering to delete its level with it when no
   * other live connection and no integration would be left using that level — the
   * rule the gateway deletes a level by.
   */
  function askRemoval(entry) {
    const level = levels.find((candidate) => candidate.id === entry.levelId) ?? null;
    const remaining = level === null
      ? null
      : liveConnectionCount(level, entries) - (isLiveConnection(entry) ? 1 : 0);
    setAlsoDeleteLevel(false);
    setRemoval({
      entry,
      level: remaining === 0 && levelDevices(level).length === 0 ? level : null,
    });
  }

  /**
   * Removes the connection, then its level only when the owner checked that
   * box. The level goes only after the connection is gone; a level the
   * gateway still finds in use is kept and the page says why. A removal that
   * fails closes the confirmation and re-reads the list behind the sentence
   * that says so, since what failed may be a connection already gone.
   */
  async function confirmRemoval() {
    if (!removal || inFlightRef.current) return;
    inFlightRef.current = true;
    const { entry, level } = removal;
    setConfirming(true);
    try {
      const result = await revokeAccess("principal", entry.id);
      if (!result.revoked) {
        setRemoval(null);
        setError(t("access.view.alreadyRemoved"));
        await refresh({ background: true });
        return;
      }
      let message = t("access.view.removedConnection", { name: entry.name });
      let levelFailure = "";
      if (level && alsoDeleteLevel) {
        try {
          await deleteAccessLevel(level.id);
          message = t("access.view.removedWithLevel", { name: entry.name, level: level.name });
        } catch (error) {
          if (error?.serverMessage === "level-in-use") {
            levelFailure = t("access.view.levelKeptInUse", { level: level.name });
          } else {
            message = "";
            levelFailure = t("access.view.levelDeleteFailed", { name: entry.name, level: level.name });
          }
        }
      }
      setRemoval(null);
      setNotice(message);
      await refresh();
      if (levelFailure) setError(levelFailure);
    } catch (error) {
      setRemoval(null);
      setError(errorMessage(error, t("access.view.removeConnectionError")));
      await refresh({ background: true });
    } finally {
      inFlightRef.current = false;
      setConfirming(false);
    }
  }

  async function confirmLevelDeletion() {
    if (!levelDeletion || inFlightRef.current) return;
    inFlightRef.current = true;
    setConfirming(true);
    try {
      await deleteAccessLevel(levelDeletion.id);
      setLevelDeletion(null);
      setNotice(t("access.view.levelDeletedNotice", { name: levelDeletion.name }));
      await refresh();
    } catch (error) {
      setLevelDeletion(null);
      setError(error?.serverMessage === "level-in-use"
        ? t("access.view.levelDeleteBlocked")
        : errorMessage(error, t("access.view.levelDeleteError")));
      await refresh({ background: true });
    } finally {
      inFlightRef.current = false;
      setConfirming(false);
    }
  }

  const hostBindingEntry = hostBindingFor ? entries.find((entry) => entry.id === hostBindingFor) ?? null : null;
  const movingEntry = moving ? entries.find((entry) => entry.id === moving.connectionId) ?? null : null;

  /**
   * Moves the connection on the revisions the dialog was showing — the
   * connection's, and the chosen level's. A refusal that means the choices
   * moved re-reads the list and keeps the dialog open on the fresh ones, with
   * the reason; a connection that is gone closes it.
   */
  async function submitMove(target) {
    if (!movingEntry || inFlightRef.current) return;
    inFlightRef.current = true;
    const entry = movingEntry;
    setMoving((current) => current && { ...current, busy: true, error: "" });
    try {
      await moveConnectionLevel(entry.id, target, entry.grant.revision);
      const levelName = target.newLevel?.name ?? levels.find((level) => level.id === target.levelId)?.name ?? "";
      setMoving(null);
      setError("");
      setNotice(t("access.view.movedNotice", { name: entry.name, level: levelName }));
      await refresh();
    } catch (error) {
      const refusal = error?.serverMessage;
      if (error?.status === 404) {
        setMoving(null);
        setError(t("access.view.connectionNotFound"));
        await refresh({ background: true });
        return;
      }
      const stale = refusal === "stale-revision" || refusal === "inactive-grant";
      if (stale) await refresh({ background: true });
      setMoving((current) => current && {
        ...current,
        busy: false,
        error: refusal === "level-name-taken"
          ? t("access.nameFields.levelTaken")
          : refusal === "inactive-grant"
            ? t("access.view.levelNoLongerExists")
            : stale
              ? t("access.view.choicesChanged")
              : errorMessage(error, t("access.view.moveError")),
      });
    } finally {
      inFlightRef.current = false;
    }
  }

  const backToAccess = () => replaceRoute(ACCESS_ROUTE);

  if (done) {
    return html`<div class="access-view access-detail-state">
      <p class="access-notice" role="status">${done}</p>
    </div>`;
  }

  if (completing) {
    return html`<div class="access-view access-detail-state">
      <p class="loading" role="status">${t("access.view.returningToClient")}</p>
    </div>`;
  }

  const matchingRequest = pending?.request.approvalId === authorizationId ? pending.request : null;
  if (
    (authorizationId && (!matchingRequest || loading || !overviewReady))
    || ((levelId || newLevel) && loading)
  ) {
    return html`<div class="access-view access-detail-state">
      <${BackButton} onClick=${backToAccess} />
      ${detailLoading || loading
        ? html`<${Loading} variant="detail" label=${t("access.view.loadingDetails")} />`
        : html`<p class="access-error" role="alert">${error || t("access.view.detailUnavailable")}</p>`}
    </div>`;
  }

  if (authorizationId && matchingRequest && !pending.connection) {
    return html`<div class="access-view access-detail-state">
      <${BackButton} onClick=${backToAccess} />
      <p class="access-error" role="alert">${UNLOADABLE_APPROVAL_MESSAGE()}</p>
    </div>`;
  }

  if (authorizationId && matchingRequest) {
    return html`<div class="access-view">
      <${RequestReview}
        key=${matchingRequest.approvalId}
        request=${matchingRequest}
        connection=${pending.connection}
        overview=${overview}
        offerWatches=${offerWatches}
        onDone=${finishDecision}
        onConflict=${reloadPending}
        onClose=${backToAccess}
        headingRef=${detailHeadingRef}
      />
    </div>`;
  }

  if (newLevel) {
    return html`<div class="access-view">
      <${NewLevelPage}
        overview=${overview}
        offerWatches=${offerWatches}
        onClose=${backToAccess}
        headingRef=${detailHeadingRef}
        onCreated=${async (level) => {
          await refresh();
          setError("");
          setNotice(t("access.view.levelCreatedNotice", { name: level.name }));
        }}
      />
    </div>`;
  }

  if (levelId) {
    const level = levels.find((candidate) => candidate.id === levelId);
    if (!level) {
      return html`<div class="access-view access-detail-state">
        <${BackButton} onClick=${backToAccess} />
        <p class="access-error" role="alert">${t("access.view.levelUnavailable")}</p>
      </div>`;
    }
    return html`<div class="access-view">
      <${LevelEditorPage}
        key=${level.id}
        level=${level}
        connections=${entries.filter((entry) => entry.levelId === level.id && isLiveConnection(entry))}
        overview=${overview}
        offerWatches=${offerWatches}
        onClose=${backToAccess}
        headingRef=${detailHeadingRef}
        onSaved=${async () => {
          await refresh();
          setError("");
          setNotice(t("access.view.levelUpdatedNotice"));
        }}
        onConflict=${async () => {
          await refresh();
          setNotice("");
          setError(t("access.view.levelUpdateConflict"));
        }}
        onGone=${async () => { await refresh(); }}
      />
    </div>`;
  }

  // The dialog opens from the header button, and from its own route so a link
  // can land on it; closing a route-opened dialog walks the address back.
  //
  // Both ways of opening it wait for a loaded overview carrying a usable OAuth
  // address. Its first step is that address and its second is a code only an
  // OAuth-issuing gateway can have handed out, so opening it before the
  // overview answers would show a form against a gateway that cannot serve it.
  const connectVisible = overviewReady && Boolean(overview.oauth) && (connectOpen || connectLocal);
  const closeConnect = () => {
    setConnectLocal(false);
    if (connectOpen) replaceRoute(ACCESS_ROUTE);
  };
  const openConnect = () => setConnectLocal(true);
  const connectivityHref = "/portal/settings/connectivity";
  const hostedHint = hostedClientsHint(relay, tailscale);

  return html`
    <div class="access-view">
      ${notice && html`<p class="access-notice" role="status" tabindex="-1" ref=${noticeRef}>${notice}</p>`}
      ${!notice && signIn.progress ? html`<${SignInProgress} progress=${signIn.progress} noticeRef=${noticeRef} />` : null}
      <header class="access-header">
        <div>
          <h2 ref=${accessHeadingRef} tabIndex="-1">${t("access.view.title")}</h2>
          <p>
            ${t("access.view.subtitle")}
            ${" "}${activeConnectionCount === 1 ? t("access.view.activeConnOne") : t("access.view.activeConnMany", { count: activeConnectionCount })}
          </p>
        </div>
        <div class="access-actions">
          ${overviewReady && html`<button type="button" class="btn-secondary" onClick=${() => navigate(NEW_LEVEL_ROUTE)}>${t("access.view.newLevelBtn")}</button>`}
          ${overviewReady && overview.oauth && !accessListIsEmpty(entries, levels)
            ? html`<button type="button" class="btn-primary" onClick=${openConnect}>${t("access.view.connectAgentBtn")}</button>`
            : null}
          <${ApprovalHookEntry} />
        </div>
      </header>

      ${overviewReady && leadsWithLocalAddress(overview.oauth)
        ? html`<div class="access-oauth-blocker" role="status">
            <strong>${t("access.view.localAgentsTitle")}</strong>
            <span>${tRich("access.view.localAgentsIntro", {
                link: html`<a href=${connectivityHref} onClick=${(event) => { event.preventDefault(); navigate(connectivityHref); }}>${t("access.view.settingsConnectivity")}</a>`,
              })}${" "}
              ${hostedHint
                ? html`${t("access.view.localAgentsPrivateHint")} ${hostedHint.map((part) => typeof part === "string"
                    ? part
                    : html`<a href=${part.route} onClick=${(event) => { event.preventDefault(); navigate(part.route); }}>${part.text}</a>`)}`
                : t("access.view.localAgentsDefaultHint")}
            </span>
          </div>`
        : null}

      ${!overviewReady || overview.oauth
        ? null
        : html`<div class="access-oauth-blocker" role="status">
            <strong>${t("access.view.oauthNotAvailableTitle")}</strong>
            <span>
              ${tRich("access.view.oauthNotAvailableBody", {
                link: html`<a
                  href=${connectivityHref}
                  onClick=${(event) => { event.preventDefault(); navigate(connectivityHref); }}
                >${t("access.view.settingsConnectivity")}</a>`,
              })}
            </span>
          </div>`}

      ${overview.pendingRequests?.length
        ? html`<${PendingRequests} requests=${overview.pendingRequests} />`
        : null}

      ${error && html`<p class="access-error" role="alert">${error}</p>`}

      ${loading
        ? html`<${Loading} variant="cards" label=${t("access.view.loading")} />`
        : html`<${AccessList}
            entries=${entries}
            levels=${levels}
            overview=${overview}
            hostLevelUses=${hostLevelUses(hostIdentity)}
            onConnect=${overview.oauth ? openConnect : null}
            levelActions=${{
              onEdit: (level) => navigate(levelEditorPath(level.id)),
              onRename: renameLevel,
              onDelete: (level) => setLevelDeletion(level),
            }}
            connectionActions=${{
              onRename: renameConnection,
              onMove: (entry) => setMoving({ connectionId: entry.id, busy: false, error: "" }),
              onAgentHost: (entry) => setHostBindingFor(entry.id),
              onRemove: askRemoval,
            }}
          />`}

      ${overviewReady
        ? html`<${HostAgents}
            hostIdentity=${hostIdentity}
            levels=${levels}
            entries=${entries}
            onChanged=${loadHostIdentity}
            onEditBinding=${(connectionId) => setHostBindingFor(connectionId)}
            offerWatches=${offerWatches}
          />`
        : null}

      ${connectVisible && html`<${ConnectAgentDialog}
        oauth=${overview.oauth}
        relay=${relay}
        tailscale=${tailscale}
        onClose=${closeConnect}
        onRefresh=${() => refresh({ background: true })}
      />`}

      ${hostBindingEntry && html`<${HostBindingDialog}
        key=${hostBindingEntry.id}
        entry=${hostBindingEntry}
        binding=${hostIdentity.bindings.find((binding) => binding.connectionId === hostBindingEntry.id) ?? null}
        audiences=${hostIdentity.audiences ?? []}
        onDone=${async (said) => {
          setHostBindingFor(null);
          setError("");
          setNotice(said);
          await loadHostIdentity();
        }}
        onClose=${() => setHostBindingFor(null)}
      />`}

      ${movingEntry && html`<${MoveConnectionDialog}
        key=${movingEntry.grant.id}
        entry=${movingEntry}
        levels=${levels}
        overview=${overview}
        busy=${moving.busy}
        error=${moving.error}
        onSubmit=${submitMove}
        onClose=${() => setMoving(null)}
      />`}

      <${ConfirmModal}
        open=${Boolean(removal)}
        title=${t("access.view.removeTitle", { name: removal?.entry.name ?? "" })}
        body=${removal
          ? html`<p>${t("access.view.removeBody")}</p>
              ${removal.level
                ? html`<label class="access-confirm-check">
                    <input
                      type="checkbox"
                      checked=${alsoDeleteLevel}
                      disabled=${confirming}
                      onChange=${(event) => setAlsoDeleteLevel(event.currentTarget.checked)}
                    />
                    <span>${t("access.view.alsoDeleteLevel", { name: removal.level.name })}</span>
                  </label>`
                : null}`
          : ""}
        confirmLabel=${confirming ? t("access.view.removing") : t("access.view.remove")}
        destructive
        confirmDisabled=${confirming}
        cancelDisabled=${confirming}
        onConfirm=${confirmRemoval}
        onCancel=${() => setRemoval(null)}
      />

      <${ConfirmModal}
        open=${Boolean(levelDeletion)}
        title=${t("access.view.deleteTitle", { name: levelDeletion?.name ?? "" })}
        body=${t("access.view.deleteBody")}
        confirmLabel=${confirming ? t("access.view.deleting") : t("access.view.delete")}
        destructive
        confirmDisabled=${confirming}
        cancelDisabled=${confirming}
        onConfirm=${confirmLevelDeletion}
        onCancel=${() => setLevelDeletion(null)}
      />
    </div>
  `;
}
