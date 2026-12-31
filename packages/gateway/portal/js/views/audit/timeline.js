// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A shared chronology, bounded by the earliest instant every ledger has loaded. */
import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useEffect, useState } from "preact/hooks";
import {
  getPrivacyApproval,
  getWatchV2Watch,
  listDirectAuditSessions,
  listPrivacyApprovals,
  listPrivacyExchangeFeed,
  listSubscriptionApprovals,
  listWatchAgentActivity,
} from "../../api.js";
import { Loading } from "../../components/loading.js";
import { RowActionMenu } from "../../components/row-action-menu.js";
import { Segmented } from "../../components/segmented.js";
import { usePortalSignal } from "../../lib/portal-signals.js";
import { plainNavigation } from "../../lib/navigation.js";
import { navigate } from "../../lib/router.js";
import { useCursorPage } from "../../lib/use-cursor-page.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyDayHeading,
  privacyCollection,
  privacyDayKey,
} from "../shared/privacy-vocabulary.js";
import { PrivacyFeedRow, PrivacyPendingReviews, isPendingReview, pinnedApprovalRecord } from "./activity.js";
import { DirectSessionRow } from "./direct.js";
import {
  CallerMark,
  ExternalAgentGlyph,
  externalAgentAppIcon,
  externalAgentDeviceKind,
  externalAgentNarrativeName,
  PRIVACY_FEED_FILTERS,
  privacyApprovalDocument,
  privacyFeedFilterMatches,
} from "./shared.js";
import { ActivityRow, watchActivityWatchId } from "./watches.js";
import { installedWatchDocument, installedWatchSummary, watchDisclosure } from "../watches/vocabulary.js";
import { WatchReviewRow, watchReviewAgentName, watchReviewCaller } from "./watch-review.js";

const DIRECT_LIMIT = 100;
/** How many held answers are pinned from the loaded answers, and again from beyond them. */
const PINNED_LIMIT = 5;
const KINDS = [
  { value: "all", labelKey: "audit.timeline.all" },
  { value: "answer", labelKey: "audit.timeline.answers" },
  { value: "direct", labelKey: "audit.timeline.direct" },
  { value: "watches", labelKey: "audit.timeline.watches" },
];

function instant(value) {
  const result = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(result) ? result : null;
}

/**
 * One row of the timeline. Answer and review ledgers paginate by request
 * creation, not by later resolution. `caller` is what the row's own mark is
 * drawn from (see `CallerMark`), so the Agent filter shows the same logo.
 */
export function auditTimelineEntry(source, value) {
  if (source === "answer") return {
    id: `answer:${value.taskId}`, source, kind: "answer", value,
    at: instant(value.createdAt), agent: externalAgentNarrativeName(value), caller: value,
  };
  if (source === "direct") return {
    id: `direct:${value.id}`, source, kind: "direct", value,
    at: instant(value.lastEventAt ?? value.createdAt), agent: value.principalName?.trim() || "External agent",
    caller: value,
  };
  if (source === "reviews") return {
    id: `review:${value.id}`, source, kind: "watches", value,
    at: instant(value.createdAt), agent: watchReviewAgentName(value), caller: watchReviewCaller(value),
  };
  return {
    id: `watch:${value.kind}:${value.id}`, source, kind: "watches", value,
    at: instant(value.at), agent: externalAgentNarrativeName(value.connection), caller: value.connection,
  };
}

/**
 * Every agent named on the loaded rows, sorted by name, each with the caller
 * of its first recognized app, otherwise its first device or first row.
 * Never copy this mark to another row with the same display name.
 */
export function auditTimelineAgents(entries) {
  const agents = new Map();
  for (const entry of entries) {
    const known = agents.get(entry.agent);
    if (!known || callerMarkRank(entry.caller) > callerMarkRank(known.caller)) {
      agents.set(entry.agent, { name: entry.agent, caller: entry.caller ?? null });
    }
  }
  return [...agents.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function callerMarkRank(caller) {
  if (externalAgentAppIcon(caller)) return 2;
  return externalAgentDeviceKind(caller) ? 1 : 0;
}

/**
 * An unrequested page can contain rows newer than another ledger's loaded tail.
 * Withhold those older tails until every participating ledger has passed them.
 * Strict comparison also avoids claiming complete ordering across a timestamp tie.
 */
export function auditTimelineWindow(streams) {
  let boundary = -Infinity;
  for (const stream of streams) {
    if (!stream.partial) continue;
    if (stream.entries.length === 0) {
      boundary = Infinity;
      continue;
    }
    boundary = Math.max(boundary, Math.min(...stream.entries.map((entry) => entry.at)));
  }
  const entries = streams.flatMap((stream) => stream.entries)
    .filter((entry) => entry.at > boundary)
    .sort((left, right) => right.at - left.at || left.id.localeCompare(right.id));
  const next = streams.filter((stream) => stream.hasMore && (
    stream.entries.length === 0
    || Math.min(...stream.entries.map((entry) => entry.at)) >= boundary
  ));
  return { entries, boundary, next };
}

export function auditTimelineDays(entries) {
  const days = [];
  for (const entry of entries) {
    const key = privacyDayKey(entry.at);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = { key, at: entry.at, entries: [] };
      days.push(day);
    }
    day.entries.push(entry);
  }
  return days;
}

export function AuditTimelineRows({ entries }) {
  return html`<div class="privacy-feed audit-timeline-feed">
    ${auditTimelineDays(entries).map((day) => html`<section class="privacy-feed-day" key=${day.key}>
      <h2 class="privacy-feed-day-heading">${formatPrivacyDayHeading(day.at)}</h2>
      ${day.entries.map((entry) => entry.source === "answer"
        ? html`<${PrivacyFeedRow} key=${entry.id} exchange=${entry.value} instant=${entry.at} />`
        : entry.source === "direct"
          ? html`<${DirectSessionRow} key=${entry.id} session=${entry.value} showKind=${true}
              onOpen=${(session) => navigate(`/portal/audit/direct/${encodeURIComponent(session.id)}`)} />`
          : entry.source === "reviews"
            ? html`<${WatchReviewRow} key=${entry.id} approval=${entry.value} />`
            : html`<${ActivityRow} key=${entry.id} item=${entry.value} />`)}
    </section>`)}
  </div>`;
}

/**
 * The one watch the timeline is narrowed to: its words for a person, and the
 * record that authorised it, which older rows name it by. Null fields until
 * the watch is read, and for a watch that no longer exists.
 */
function useWatchScope(watchId) {
  const [scope, setScope] = useState({ label: null, subscriptionId: null });
  useEffect(() => {
    setScope({ label: null, subscriptionId: null });
    if (!watchId) return undefined;
    let live = true;
    getWatchV2Watch(watchId)
      .then((payload) => {
        const watch = installedWatchDocument(payload);
        if (live && watch) {
          setScope({ label: installedWatchSummary(watch), subscriptionId: watchDisclosure(watch)?.subscriptionId ?? null });
        }
      })
      .catch(() => {});
    return () => { live = false; };
  }, [watchId]);
  return scope;
}

/** Whether a timeline entry is about one watch, by its id or the record that authorised it. */
export function auditEntryAboutWatch(entry, watchId, subscriptionId = null) {
  if (!watchId) return true;
  const value = entry?.value;
  const sameRecord = (id) => Boolean(subscriptionId) && id === subscriptionId;
  if (entry?.source === "answer") {
    return value?.watchFiring?.watchId === watchId || sameRecord(value?.watchFiring?.subscriptionId);
  }
  if (entry?.source === "reviews") return value?.watchId === watchId || sameRecord(value?.subscriptionId);
  if (entry?.source === "watches") return watchActivityWatchId(value) === watchId || sameRecord(value?.subscriptionId);
  return false;
}

function useTimelinePages(watchesAvailable, watchId = null) {
  const answers = useCursorPage({
    resetKey: "audit-timeline-answers", pageSize: 50,
    loadPage: async ({ limit, cursor }) => {
      const payload = await listPrivacyExchangeFeed({ limit, cursor });
      const items = privacyCollection(payload, "exchanges");
      if (!items) throw new Error("Answer activity response was incomplete.");
      return { items, nextCursor: payload.nextCursor ?? null };
    },
    itemKey: (item) => item.taskId,
  });
  const direct = useCursorPage({
    resetKey: "audit-timeline-direct", pageSize: DIRECT_LIMIT,
    loadPage: ({ limit }) => listDirectAuditSessions({ limit }),
    selectItems: (payload) => payload?.sessions ?? [],
    selectMeta: (payload) => (payload?.sessions?.length ?? 0) >= DIRECT_LIMIT,
  });
  const reviews = useCursorPage({
    resetKey: "audit-timeline-reviews", enabled: watchesAvailable, pageSize: 50,
    loadPage: ({ limit, cursor }) => listSubscriptionApprovals({ status: null, limit, cursor }),
    selectItems: (payload) => payload?.approvals ?? [],
  });
  const watches = useCursorPage({
    resetKey: `audit-timeline-watches:${watchId ?? ""}`, enabled: watchesAvailable, pageSize: 50,
    loadPage: ({ limit, cursor }) => listWatchAgentActivity(watchId ? { limit, cursor, watchId } : { limit, cursor }),
    itemKey: (item) => `${item.kind}:${item.id}`,
  });
  usePortalSignal("answers", answers.refresh);
  usePortalSignal("watches", reviews.refresh);
  usePortalSignal("watches", watches.refresh);
  const pages = [{ source: "answer", label: "answers", page: answers }, { source: "direct", label: "Direct reads", page: direct }];
  if (watchesAvailable) pages.push({ source: "reviews", label: "watch reviews", page: reviews }, { source: "watches", label: "watch activity", page: watches });
  return { answers, reviews, pages };
}

/**
 * The held answers the loaded answers do not reach. Newer answers push a held one off the first
 * page while it still waits, so the gateway's own list of what waits says which are missing, and
 * each is read by id. The ones that lapse soonest come first.
 */
function useHeldBeyondFeed(answers, enabled) {
  const waiting = useCursorPage({
    resetKey: "audit-timeline-waiting", enabled, pageSize: 50,
    loadPage: ({ limit, cursor }) => listPrivacyApprovals({ status: "pending", limit, cursor }),
    selectItems: (payload) => payload?.approvals ?? [],
    selectMeta: (payload) => payload?.totalCount ?? 0,
  });
  usePortalSignal("answers", waiting.refresh);
  const inFeed = new Set(answers.items.map((exchange) => exchange.approval?.id));
  const missing = enabled && answers.loaded
    ? waiting.items.filter(({ id }) => !inFeed.has(id))
      .sort((left, right) => left.expiresAt - right.expiresAt)
      .slice(0, PINNED_LIMIT)
      .map(({ id }) => id)
    : [];
  const wanted = missing.join(" ");
  const [read, setRead] = useState({ approvals: [], error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    if (!wanted) {
      setRead({ approvals: [], error: null });
      return undefined;
    }
    Promise.allSettled(wanted.split(" ").map((id) => getPrivacyApproval(id))).then((results) => {
      if (!live) return;
      setRead({
        approvals: results.map((result) => privacyApprovalDocument(result.value))
          .filter((approval) => approval?.status === "pending"),
        error: results.find((result) => result.status === "rejected")?.reason ?? null,
      });
    });
    return () => { live = false; };
  }, [wanted, attempt]);
  return {
    approvals: read.approvals.filter(({ id }) => missing.includes(id)),
    total: waiting.meta ?? 0,
    error: waiting.error ?? read.error,
    reload: () => { waiting.reload(); setAttempt((count) => count + 1); },
  };
}

/** Single-choice filters use the portal's menu shell and explicit checked state. */
export function AuditFilterMenu({ label, value, options, onChange }) {
  const selected = options.find((option) => option.value === value)?.label ?? value;
  return html`<${RowActionMenu}
    label=${t("audit.timeline.filterLabel", { label: label.toLowerCase(), selected })}
    className="row-action-menu audit-filter-menu"
    triggerClass="audit-filter-trigger"
    popoverClass="row-action-popover audit-filter-popover"
    itemClass="row-action-item audit-filter-option"
    triggerContent=${html`<span class="audit-filter-label">${label}</span><span class="audit-filter-value">${selected}</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>`}
    items=${options.map((option) => ({ label: option.label, icon: option.icon, checked: value === option.value, onSelect: () => onChange(option.value) }))}
  />`;
}

export function AuditTimeline({ initialKind = "all", watchesAvailable = false, watchId = null }) {
  // A timeline narrowed to one watch shows everything about it: the requests,
  // the activity and the answers its firings were asked about.
  const [kind, setKind] = useState(watchId ? "all" : initialKind);
  const watchScope = useWatchScope(watchId);
  const aboutWatch = (entry) => auditEntryAboutWatch(entry, watchId, watchScope.subscriptionId);
  const [agent, setAgent] = useState("all");
  const [outcome, setOutcome] = useState("all");
  const [resolution, setResolution] = useState(null);
  const { answers, reviews, pages } = useTimelinePages(watchesAvailable, watchId);
  // An approval does not name a watch, so a timeline narrowed to one pins only what it loaded.
  const heldBeyond = useHeldBeyondFeed(answers, !watchId);
  const effectiveKind = kind === "watches" && !watchesAvailable ? "all" : kind;
  const activePages = pages.filter(({ source }) => effectiveKind === "all" || (effectiveKind === "watches" ? source === "reviews" || source === "watches" : source === effectiveKind));
  const errors = activePages.filter(({ page }) => page.error);
  const loaded = activePages.every(({ page }) => page.loaded);
  const pendingAnswers = answers.items.filter(isPendingReview)
    .filter((value) => aboutWatch({ source: "answer", value })).slice(0, PINNED_LIMIT);
  const pendingTasks = new Set(pendingAnswers.map((exchange) => exchange.taskId));
  const pendingWatches = watchesAvailable
    ? reviews.items.filter((review) => review.status === "pending" && aboutWatch({ source: "reviews", value: review }))
    : [];
  const pendingWatchIds = new Set(pendingWatches.map((review) => review.id));
  const streams = activePages.map(({ source, page }) => ({
    source, page, hasMore: page.hasMore,
    partial: page.isPartial || (source === "direct" && page.meta === true),
    entries: page.items.map((value) => auditTimelineEntry(source, value)),
  }));
  const window = auditTimelineWindow(streams);
  const agents = auditTimelineAgents(pages.flatMap(({ source, page }) => page.items.map((value) => auditTimelineEntry(source, value))));
  const feed = window.entries.filter((entry) => (
    aboutWatch(entry)
    && (agent === "all" || entry.agent === agent)
    && (effectiveKind !== "answer" || privacyFeedFilterMatches(outcome, entry.value))
    && !(entry.source === "answer" && pendingTasks.has(entry.value.taskId))
    && !(entry.source === "reviews" && pendingWatchIds.has(entry.value.id))
  ));
  const cappedDirect = streams.some((stream) => stream.source === "direct" && stream.page.meta === true);
  const stalled = activePages.some(({ page }) => page.cursorStalled);
  const loadingMore = window.next.some((stream) => stream.page.loadingMore);

  return html`<div class="privacy-activity audit-timeline">
    ${resolution ? html`<div class="privacy-banner success" role="status"><strong>${resolution.title}</strong> ${resolution.message}</div>` : null}
    ${heldBeyond.error ? html`<div class="privacy-banner error" role="alert">${t("audit.timeline.waitingError", { error: errorMessage(heldBeyond.error) })} <button class="btn-secondary" onClick=${heldBeyond.reload}>${t("audit.timeline.retry")}</button></div>` : null}
    <${PrivacyPendingReviews}
      approvals=${[...heldBeyond.approvals, ...pendingAnswers.map(pinnedApprovalRecord)]}
      total=${heldBeyond.total}
      onResolved=${(copy) => { setResolution(copy); answers.reload(); heldBeyond.reload(); }}
    />
    ${pendingWatches.length ? html`<section class="privacy-pending" aria-label=${t("audit.timeline.pendingLabel")}>
      <header class="privacy-section-head"><h2>${pendingWatches.length === 1 ? t("audit.timeline.pendingOne") : t("audit.timeline.pendingMany", { count: pendingWatches.length })}</h2></header>
      ${pendingWatches.map((approval) => html`<${WatchReviewRow} key=${approval.id} approval=${approval} />`)}
    </section>` : null}
    <section class="privacy-section privacy-pane-section">
      <header class="privacy-feed-head audit-timeline-controls">
        <${Segmented} options=${KINDS.filter((option) => option.value !== "watches" || watchesAvailable).map(({ value, labelKey }) => ({ value, label: t(labelKey) }))} value=${effectiveKind} onChange=${setKind} />
        <${AuditFilterMenu} label=${t("audit.timeline.agent")} value=${agent} onChange=${setAgent}
          options=${[{ value: "all", label: t("audit.timeline.allAgents") }, ...agents.map(({ name, caller }) => ({
            value: name, label: name,
            icon: html`<${CallerMark} caller=${caller} size=${14} class="privacy-feed-device" fallback=${html`<${ExternalAgentGlyph} />`} />`,
          }))]} />
        ${effectiveKind === "answer" ? html`<${AuditFilterMenu} label=${t("audit.timeline.outcome")} value=${outcome} options=${PRIVACY_FEED_FILTERS} onChange=${setOutcome} />` : null}
        ${watchId ? html`<span class="audit-watch-filter">
          <span class="audit-filter-label">${t("audit.timeline.watch")}</span>
          <span class="audit-watch-filter-value">${watchScope.label ?? t("audit.timeline.oneWatch")}</span>
          <a class="audit-watch-filter-clear" href="/portal/audit/watches" aria-label=${t("audit.timeline.clearWatch")}
            onClick=${plainNavigation("/portal/audit/watches")}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></a>
        </span>` : null}
      </header>
      ${errors.map(({ source, label, page }) => html`<div class="privacy-banner error" role="alert" key=${source}>${t("audit.timeline.loadError", { label, error: errorMessage(page.error) })} <button class="btn-secondary" onClick=${page.reload}>${t("audit.timeline.retry")}</button></div>`)}
      ${!loaded && !errors.length ? html`<${Loading} label=${t("audit.timeline.loading")} />` : null}
      ${loaded && !errors.length ? html`
        ${feed.length ? html`<${AuditTimelineRows} entries=${feed} />` : html`<div class="privacy-empty-state"><strong>${window.next.length || agent !== "all" || watchId || (effectiveKind === "answer" && outcome !== "all") ? t("audit.timeline.emptyMatch") : effectiveKind === "direct" ? t("audit.timeline.emptyDirect") : effectiveKind === "answer" ? t("audit.timeline.emptyAnswer") : t("audit.timeline.empty")}</strong><span>${window.next.length ? t("audit.timeline.lookBack") : t("audit.timeline.emptyHint")}</span></div>`}
        ${window.next.length ? html`<div class="cursor-page-footer"><button class="btn-secondary" disabled=${loadingMore} onClick=${() => Promise.all(window.next.map((stream) => stream.page.loadMore()))}>${loadingMore ? t("audit.timeline.loadingOlder") : t("audit.timeline.loadOlder")}</button></div>` : null}
        ${window.next.map((stream) => stream.page.loadMoreError ? html`<p key=${stream.source} class="privacy-banner error" role="alert">${errorMessage(stream.page.loadMoreError)}</p>` : null)}
        ${cappedDirect ? html`<p class="privacy-feed-foot">${t("audit.timeline.directLimit", { limit: DIRECT_LIMIT, date: formatPrivacyDate(window.boundary) })}</p>` : null}
        ${stalled ? html`<p class="privacy-feed-foot">${t("audit.timeline.stalled")}</p>` : null}
      ` : null}
    </section>
  </div>`;
}
