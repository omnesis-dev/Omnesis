// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches — what Omnesis has been asked to keep an eye on.
 *
 * One list, whatever store a watch's id came from. Who asked for it, where its
 * firings go and whether it is still running are attributes of the row, not
 * sections it belongs to: every row states its own status, so a heading above a
 * group of them would say the same thing a second time and turn one list into
 * three. Order carries it instead — running first, finished last.
 *
 * A request to create a watch is pinned at the top of that same list. It is a
 * different noun — none of them is a watch yet — but it is the one thing on
 * this page that wants an answer, and a reader looking for it should find it
 * where they are already looking rather than under a heading of its own.
 */

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  getStatus,
  getPrivacySubscription,
  getWatchV2Watch,
  listSubscriptionApprovals,
  listWatchV2Watches,
  restampWatchV2Watches,
} from "../api.js";
import { LoadMore } from "../components/load-more.js";
import { Loading } from "../components/loading.js";
import { TabBar } from "../components/tab-bar.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { usePortalSignal } from "../lib/portal-signals.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { errorMessage, privacyCollection } from "./shared/privacy-vocabulary.js";
import { SubscriptionApprovalList, SubscriptionApprovalRoute } from "./watches/approval.js";
import { WatchFiringRoute } from "./watches/firing.js";
import { WatchBreadcrumbs } from "./watches/breadcrumbs.js";
import { WATCHES_PATH, watchPageHref } from "../lib/watch-paths.js";
import { CompilingWatchRoute, compilingWatchDocument, findCompilingRequest } from "./watches/compiling.js";
import { InstalledWatchList, InstalledWatchRoute } from "./watches/installed.js";
import {
  installedWatchDocument,
  isDriftedWatch,
  watchCompilerNotice,
  watchDiagnosticsList,
} from "./watches/vocabulary.js";
import { WatchCompileRoute } from "./watches/compile.js";
import { AgentWatchRequestList, useAgentWatchRequests } from "./watches/requests.js";

/** The notice about compiling new watches, once `/status` has answered. */
function useWatchCompilerNotice() {
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    let live = true;
    getStatus()
      .then((status) => {
        if (live) setNotice(watchCompilerNotice(status));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return notice;
}

/**
 * Every watch the runtime is running.
 *
 * Not paged: the route answers with all of them in one response, because the
 * definitions are few and the listing deliberately omits the one large field
 * each carries. A 404 is the runtime saying it is not there, which is a state
 * of the install rather than a failure of this read.
 */
function useInstalledWatches() {
  const [watches, setWatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadCount, setReloadCount] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    listWatchV2Watches()
      .then((payload) => {
        if (generation.current !== current) return;
        const items = privacyCollection(payload, "watches") ?? [];
        setWatches(items.map(installedWatchDocument).filter((watch) => watch !== null));
        setError(null);
      })
      .catch((err) => {
        if (generation.current !== current) return;
        if (err?.status === 404) setWatches([]);
        else setError(errorMessage(err));
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [reloadCount]);

  return { watches, loading, error, refresh: () => setReloadCount((count) => count + 1) };
}

/**
 * Summary banner above the Watches list when one or more watches are paused
 * due to ontology drift, plus the outcome of a bulk re-stamp pass.
 */
export function DriftedWatchesBanner({
  driftedCount,
  busy = false,
  onRestampAll = null,
  outcome = null,
  error = null,
}) {
  const restamped = Array.isArray(outcome?.restamped) ? outcome.restamped : [];
  const resumed = restamped.filter((entry) => entry?.resumed).length;
  const refused = Array.isArray(outcome?.refused) ? outcome.refused : [];
  const hasOutcome = outcome !== null && outcome !== undefined;
  return html`
    ${driftedCount > 0
      ? html`<div class="privacy-banner warning watch-drift-banner">
          <div class="watch-drift-banner-body">
            <p class="watch-drift-banner-text">
              ${driftedCount === 1
                ? t("content.watches.driftPausedOne")
                : t("content.watches.driftPausedMany", { count: driftedCount })}
            </p>
          </div>
          ${onRestampAll
            ? html`<div class="watch-drift-banner-actions">
                <button
                  type="button"
                  class="btn-secondary"
                  disabled=${busy}
                  onClick=${onRestampAll}
                >
                  ${busy ? t("content.watches.restamping") : t("content.watches.restampAll")}
                </button>
              </div>`
            : null}
        </div>`
      : null}
    ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}
    ${hasOutcome && refused.length === 0
      ? html`<div class="privacy-banner success" role="status">
          ${restamped.length === 1
            ? t("content.watches.restampedOne", { count: restamped.length, resumed: resumed > 0 ? t("content.watches.restampResumed", { count: resumed }) : "" })
            : t("content.watches.restampedMany", { count: restamped.length, resumed: resumed > 0 ? t("content.watches.restampResumed", { count: resumed }) : "" })}
        </div>`
      : null}
    ${hasOutcome && refused.length > 0
      ? html`<div class="privacy-banner warning watch-drift-banner" role="alert">
          <div class="watch-drift-banner-body">
            <p class="watch-drift-banner-text">
              ${restamped.length === 1
                ? t("content.watches.restampedRefusedOne", { count: restamped.length, resumed: resumed > 0 ? t("content.watches.restampResumed", { count: resumed }) : "", refused: refused.length })
                : t("content.watches.restampedRefusedMany", { count: restamped.length, resumed: resumed > 0 ? t("content.watches.restampResumed", { count: resumed }) : "", refused: refused.length })}
            </p>
            <ul class="watch-drift-diagnostics">
              ${refused.map((entry, index) => {
                const first = watchDiagnosticsList(entry?.diagnostics)[0];
                return html`<li key=${`${entry?.id ?? entry?.name ?? index}`}>
                  <strong>${entry?.name ?? t("content.watches.watchFallback")}</strong>${first
                    ? html`: ${first.code ? html`<code>${first.code}</code>${" "}` : null}${first.message}`
                    : ""}
                </li>`;
              })}
            </ul>
          </div>
        </div>`
      : null}
  `;
}

export function WatchesDashboard() {
  const installed = useInstalledWatches();
  const [view, setView] = useState("current");
  const [restampingAll, setRestampingAll] = useState(false);
  const [bulkOutcome, setBulkOutcome] = useState(null);
  const [bulkError, setBulkError] = useState(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const compilerNotice = useWatchCompilerNotice();
  const approvalPage = useCursorPage({
    resetKey: "pending-watch-approvals",
    pageSize: 50,
    loadPage: async ({ limit, cursor }) => {
      try {
        return await listSubscriptionApprovals({ status: "pending", limit, cursor });
      } catch (error) {
        if (error?.status === 404) {
          return { approvals: [], nextCursor: null, totalCount: 0 };
        }
        throw error;
      }
    },
    selectItems: (payload) => privacyCollection(payload, "approvals") ?? [],
    itemKey: (approval) => approval.id,
    selectMeta: (payload) => ({
      totalCount: Number.isFinite(payload?.totalCount) ? payload.totalCount : null,
    }),
  });
  // A request that finishes compiling becomes an approval or a watch, so both
  // lists are read again when one leaves the compiling list.
  const agentRequests = useAgentWatchRequests(() => {
    approvalPage.refresh();
    installed.refresh();
  });
  // A watch request arriving or decided elsewhere moves the pinned requests at once.
  usePortalSignal("watches", () => {
    approvalPage.refresh();
    agentRequests.reload();
    installed.refresh();
  });

  const pendingSubscriptions = new Set(approvalPage.items.map((approval) => approval.subscriptionId));
  const visibleWatches = installed.watches.filter((watch) =>
    !pendingSubscriptions.has(watch?.disclosure?.subscriptionId));
  const currentWatches = visibleWatches.filter((watch) =>
    watch.status !== "retired" && !["denied", "revoked", "expired"].includes(watch?.disclosure?.status));
  const endedWatches = visibleWatches.filter((watch) => !currentWatches.includes(watch));
  const failedRequests = agentRequests.requests.filter((request) => request.status !== "compiling");
  const compilingRequests = agentRequests.requests.filter((request) => request.status === "compiling");
  const driftedCount = installed.watches.filter(isDriftedWatch).length;

  async function restampAll() {
    if (restampingAll) return;
    setRestampingAll(true);
    setBulkOutcome(null);
    setBulkError(null);
    try {
      const result = await restampWatchV2Watches();
      if (!mounted.current) return;
      setBulkOutcome(result);
      installed.refresh();
    } catch (err) {
      if (!mounted.current) return;
      setBulkError(err?.serverMessage ?? errorMessage(err));
    } finally {
      if (mounted.current) setRestampingAll(false);
    }
  }

  return html`
    <div class="privacy-view">
      <header class="privacy-page-header">
        <div>
          <h1>${t("content.watches.title")}</h1>
          <span class="experimental-tag">${t("content.watches.experimentalTag")}</span>
        </div>
      </header>
      ${compilerNotice
        ? html`<div class="privacy-banner warning" role="status">
            ${compilerNotice}
            ${" "}<a href="/portal/settings/models" onClick=${(event) => {
              event.preventDefault();
              navigate("/portal/settings/models");
            }}>${t("content.watches.assignInModels")}</a>.
          </div>`
        : null}
      ${approvalPage.error
        ? html`<div class="privacy-banner error" role="alert">${t("content.watches.loadRequestsFailed", { error: errorMessage(approvalPage.error) })}</div>`
        : null}
      ${installed.error
        ? html`<div class="privacy-banner error" role="alert">${t("content.watches.loadWatchesFailed", { error: installed.error })}</div>`
        : null}
      ${approvalPage.loading || installed.loading
        ? html`<${Loading} label=${t("content.watches.loadingWatches")} />`
        : html`<div class="watch-list">
            ${installed.error
              ? null
              : html`<${DriftedWatchesBanner}
                  driftedCount=${driftedCount}
                  busy=${restampingAll}
                  onRestampAll=${restampAll}
                  outcome=${bulkOutcome}
                  error=${bulkError}
                />`}
            <${AgentWatchRequestList} requests=${compilingRequests} />
            <${SubscriptionApprovalList} approvals=${approvalPage.items} />
            <${LoadMore}
              hasMore=${approvalPage.hasMore}
              loading=${approvalPage.loadingMore}
              error=${approvalPage.loadMoreError}
              onLoadMore=${approvalPage.loadMore}
              label=${t("content.watches.loadMoreRequests")}
            />
            ${endedWatches.length + failedRequests.length > 0 ? html`<${TabBar}
              tabs=${[{key:"current",label:`Current (${currentWatches.length})`},
                {key:"past",label:`Past (${endedWatches.length + failedRequests.length})`}]}
              active=${view} onSelect=${setView} label=${t("watches.history")} />` : null}
            ${view === "past" ? html`
              <${AgentWatchRequestList} requests=${failedRequests} />
              <${InstalledWatchList} watches=${endedWatches} showEmpty=${false} />`
              : installed.error ? null : html`<${InstalledWatchList} watches=${currentWatches}
                  showEmpty=${approvalPage.items.length === 0 && compilingRequests.length === 0} />`}
          </div>`}
    </div>
  `;
}

/**
 * What a `/portal/watches/<id>` id resolves to.
 *
 * Ids of two shapes reach this route. A watch id is answered by the runtime,
 * and its answer is the record the screen renders, so the question that decides
 * the shape is also the read that draws it.
 *
 * A subscription id is a link into the old two-page world — a bookmark, an
 * approval notification, a firing row. It names the record that authorised a
 * watch, and provenance runs both ways, so it resolves to the watch that record
 * is about and the route sends the reader there. There is one page per watch
 * and this is how every old address finds it.
 *
 * A record whose plan is not a watch has nowhere to send anyone. That is a
 * record written by a build that predates watches, and saying so plainly beats
 * a page describing half of something.
 */
export async function resolveWatchDetail(watchId) {
  try {
    const payload = await getWatchV2Watch(watchId);
    const watch = installedWatchDocument(payload);
    if (watch) return { kind: "installed", watch };
    const compiling = compilingWatchDocument(payload);
    if (compiling) return { kind: "compiling", watch: compiling };
  } catch {
    // Not the runtime's, or a runtime that could not say. Either way the
    // subscription store is the other place this id can live.
  }
  try {
    const subscription = await getPrivacySubscription(watchId);
    const owner = subscription?.subscription?.watchId ?? subscription?.watchId;
    if (typeof owner === "string" && owner.length > 0) return { kind: "owned-by", watchId: owner };
  } catch {
    // Neither store claims it.
  }
  // A request still compiling on a gateway that cannot read one back as a
  // watch: its page is drawn from the list of requests.
  try {
    const compiling = await findCompilingRequest(watchId);
    if (compiling) return { kind: "compiling", watch: compiling };
  } catch {
    // No list of requests to look in.
  }
  return { kind: "unknown" };
}

function WatchDetailRoute({ watchId, tab = "activity", seq = null }) {
  // `null` while neither store has been asked yet.
  const [resolved, setResolved] = useState(null);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setResolved(null);
    resolveWatchDetail(watchId).then((detail) => {
      if (generation.current === current) setResolved(detail);
    });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [watchId]);

  if (resolved === null) {
    return html`<div class="privacy-view">
      <${WatchBreadcrumbs} trail=${[{ label: null }]} />
      <${Loading} label=${t("content.watches.loadingWatch")} />
    </div>`;
  }
  if (resolved.kind === "installed") {
    return html`<${InstalledWatchRoute} watch=${resolved.watch} tab=${tab} seq=${seq} />`;
  }
  if (resolved.kind === "compiling") {
    // The compile ends on this page: the watch it made replaces it in place.
    return html`<${CompilingWatchRoute}
      watch=${resolved.watch}
      onSettled=${(watch) => setResolved({ kind: "installed", watch })}
      onGone=${() => replaceRoute(WATCHES_PATH)}
    />`;
  }
  if (resolved.kind === "owned-by") {
    return html`<${WatchRedirect} href=${watchPageHref(resolved.watchId, tab, seq)} />`;
  }
  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${[{ label: t("content.watches.noWatchTitle") }]} />
    <div class="privacy-empty-state">
      <strong>${t("content.watches.noWatchTitle")}</strong>
      <span>${t("content.watches.noWatchBody")}</span>
    </div>
  </div>`;
}

/**
 * Send a subscription address to the watch it is about, on the same tab.
 *
 * Replaces rather than pushes: the old address is not a place, so a reader who
 * goes back should land where they came from rather than bounce through here
 * again.
 */
function WatchRedirect({ href }) {
  useEffect(() => {
    replaceRoute(href);
  }, [href]);
  return html`<div class="privacy-view"><${Loading} label=${t("content.watches.openingWatch")} /></div>`;
}

export function WatchesView({
  watchApprovalId = null,
  watchId = null,
  watchFiringId = null,
  watchRecordId = null,
  watchCompileId = null,
  watchTab = "activity",
  watchSeq = null,
}) {
  if (watchCompileId) {
    return html`<${WatchCompileRoute} key=${watchCompileId} runId=${watchCompileId} />`;
  }
  if (watchApprovalId) {
    return html`<${SubscriptionApprovalRoute} key=${watchApprovalId} approvalId=${watchApprovalId} />`;
  }
  if (watchId && watchFiringId) {
    return html`<${WatchFiringRoute}
      key=${`${watchId}:${watchFiringId}`}
      ownerId=${watchId}
      firingId=${watchFiringId}
      recordId=${watchRecordId}
    />`;
  }
  if (watchId) {
    return html`<${WatchDetailRoute} key=${watchId} watchId=${watchId} tab=${watchTab} seq=${watchSeq} />`;
  }
  return html`<${WatchesDashboard} />`;
}
