// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Calendar orchestration: window loading, navigation and detail selection.
// Pure grouping/date rules live in calendar-model; calendar-agenda and
// calendar-detail render the agenda and evidence without changing the index.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useMemo, useState } from "preact/hooks";
import { getCalendarItem, getCalendarWindow, getDocumentSummariesBulk } from "../api.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { MOMENT_KINDS } from "../lib/time-index-labels.js";
import {
  entryStartMs,
  localDayKey,
  visibleCalendarDays,
  entryDayKeys,
  evidenceDocumentIds,
  isSemanticBanner,
  overlapsVisibleDays,
  dayKeyInTimeZone,
  filterCalendarEntries,
  relatedCalendarEntries,
  readCalendarPreferences,
  saveCalendarPreferences,
} from "./calendar-model.js";
import {
  CalendarEntryRow,
  DaySection,
  MonthGrid,
  CalendarFilters,
  MentionSection,
} from "./calendar-agenda.js";
import { CalendarEntryDetail } from "./calendar-detail.js";
import { t } from "../lib/i18n.js";
export { CALENDAR_KINDS } from "../lib/time-index-labels.js";
export {
  calendarDateLabel,
  dayKeyInTimeZone,
  entryDayKeys,
  evidenceDocumentIds,
  isSemanticBanner,
  overlapsVisibleDays,
  visibleCalendarDays,
} from "./calendar-model.js";
export { CalendarEntryRow } from "./calendar-agenda.js";
export { evidenceSourceId, CalendarEntryDetail } from "./calendar-detail.js";

const DAY_MS = 86_400_000;
const PAGE_LIMIT = 1000;
const MAX_PAGES = 2;
const BANNER_PREVIEW = 4;
const ORIGINS = "projection,annotation,mention";
const UPCOMING_DAYS = 399;
const UPCOMING_KINDS = [...MOMENT_KINDS];
const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const ZOOMS = [
  { value: "week", get label() { return t("content.calendar.zoomWeek"); } },
  { value: "month", get label() { return t("content.calendar.zoomMonth"); } },
  { value: "day", get label() { return t("content.calendar.zoomDay"); } },
  { value: "upcoming", get label() { return t("content.calendar.zoomUpcoming"); } },
];
function addDays(date, amount) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}
function dateFromKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}
export async function fetchCalendarPages(
  query,
  { fetchPage = getCalendarWindow, maxPages = MAX_PAGES, signal } = {},
) {
  const byId = new Map();
  const seen = new Set();
  let cursor;
  let nowMs = Date.now();
  let coverage = null;
  let capped = false;
  for (let pages = 0; ; pages += 1) {
    if (pages === maxPages) {
      capped = true;
      break;
    }
    signal?.throwIfAborted();
    const page = await fetchPage({
      ...query,
      limit: PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    }, signal);
    for (const item of page.items ?? []) byId.set(item.id, item);
    nowMs = page.nowMs ?? nowMs;
    coverage ??= page.coverage ?? null;
    const next = page.nextCursor;
    if (!next) break;
    if (seen.has(next)) throw new Error("Calendar pagination returned a cursor cycle");
    seen.add(next);
    cursor = next;
  }
  const items = [...byId.values()];
  return { items, documents: {}, nowMs, timeZone: query.timeZone, coverage, capped };
}

export async function fetchCalendarEvidence(
  items,
  { fetchDocuments = getDocumentSummariesBulk, signal } = {},
) {
  const ids = [...new Set(items.flatMap(evidenceDocumentIds))];
  if (ids.length === 0) return {};
  return (await fetchDocuments(ids, signal)).docs ?? {};
}

function queryFor(zoom, anchor, preferences) {
  const timeZone = LOCAL_TIME_ZONE;
  if (zoom === "upcoming") {
    const now = Date.now();
    return {
      from: now - DAY_MS,
      to: now + UPCOMING_DAYS * DAY_MS,
      timeZone,
      kinds: UPCOMING_KINDS.join(","),
      statuses: "active,completed",
      origins: preferences.origin === "all" ? ORIGINS : preferences.origin,
    };
  }
  const days = visibleCalendarDays(zoom, anchor);
  return {
    from: addDays(days[0], -1).getTime(),
    to: addDays(days.at(-1), 2).getTime() - 1,
    timeZone,
    statuses: "active,completed",
    origins: preferences.origin === "all" ? ORIGINS : preferences.origin,
  };
}

function periodTitle(zoom, anchor, days) {
  if (zoom === "month") return anchor.toLocaleDateString([], { month: "long", year: "numeric" });
  if (zoom === "day")
    return anchor.toLocaleDateString([], {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  if (zoom === "upcoming") return t("content.calendar.upcomingTitle");
  const first = days[0];
  const last = days.at(-1);
  const left = first.toLocaleDateString([], { day: "numeric", month: "short" });
  const right = last.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
  return `${left} – ${right}`;
}

export function CalendarTab({ selectedId = null, developer = false } = {}) {
  const [zoom, setZoom] = useState("week");
  const [preferences, setPreferences] = useState(readCalendarPreferences);
  const [quoteResult, setQuoteResult] = useState({
    id: null,
    evidence: [],
    loading: false,
    error: null,
  });
  const [anchor, setAnchor] = useState(() => new Date());
  const [selectedDay, setSelectedDay] = useState(() => localDayKey(new Date()));
  const query = useMemo(() => queryFor(zoom, anchor, preferences), [zoom, anchor, preferences]);
  const queryKey = JSON.stringify(query);
  const [result, setResult] = useState({
    queryKey: null,
    items: [],
    documents: {},
    nowMs: Date.now(),
    timeZone: LOCAL_TIME_ZONE,
  });
  const [error, setError] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [showAllBanners, setShowAllBanners] = useState(false);
  // A new period starts with its spanning entries folded again.
  useEffect(() => setShowAllBanners(false), [queryKey]);
  const queryError = error?.queryKey === queryKey ? error.message : null;
  const loading = result.queryKey !== queryKey && queryError == null;

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setError(null);
    fetchCalendarPages(query, { signal: controller.signal })
      .then((next) => {
        if (cancelled) return;
        // Entries paint as soon as pagination completes. Evidence titles/icons
        // enrich them independently and never hold the Calendar behind corpus IO.
        // Keep requests scoped to this window. A document can appear under
        // multiple dates or be opened via a direct link before expansion.
        const requested = new Set();
        const loadEvidence = async (entries) => {
          if (cancelled) return;
          const ids = [...new Set(entries.flatMap(evidenceDocumentIds))].filter((id) => !requested.has(id));
          if (!ids.length) return;
          for (const id of ids) requested.add(id);
          try {
            const { docs } = await getDocumentSummariesBulk(ids, controller.signal);
            if (!cancelled) {
              setResult((current) =>
                current.items === next.items
                  ? { ...current, documents: { ...current.documents, ...docs } }
                  : current,
              );
            }
          } catch {
            // Keep entries usable and allow a later disclosure to retry.
            for (const id of ids) requested.delete(id);
          }
        };
        setResult({ ...next, queryKey, loadEvidence });
        void loadEvidence(next.items.filter((entry) => entry.origin !== "mention" || query.origins === "mention"));
      })
      .catch((reason) => {
        if (!cancelled) {
          setError({ queryKey, message: reason?.message ?? String(reason) });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [query, queryKey]);

  useEffect(() => saveCalendarPreferences(preferences), [preferences]);

  const quoteId = detail?.origin === "annotation" ? detail.id : null;
  const quoteKey = quoteId
    ? `${quoteId}:${detail.annotation?.revision ?? 0}:${result.timeZone}`
    : null;
  useEffect(() => {
    let cancelled = false;
    if (!quoteId)
      return () => {
        cancelled = true;
      };
    setQuoteResult({ id: quoteKey, evidence: [], loading: true, error: null });
    Promise.resolve(getCalendarItem(quoteId, result.timeZone))
      .then((response) => {
        if (!cancelled)
          setQuoteResult({
            id: quoteKey,
            evidence: response?.evidence ?? [],
            loading: false,
            error: null,
          });
      })
      .catch((error) => {
        if (!cancelled)
          setQuoteResult({ id: quoteKey, evidence: [], loading: false, error: error.message });
      });
    return () => {
      cancelled = true;
    };
  }, [quoteKey]);

  const filteredItems = useMemo(
    () => filterCalendarEntries(result.items, preferences),
    [result.items, preferences],
  );
  const days = useMemo(
    () => visibleCalendarDays(zoom === "upcoming" ? "week" : zoom, anchor),
    [zoom, anchor],
  );
  const visibleKeys = useMemo(() => new Set(days.map(localDayKey)), [days]);
  const byDay = useMemo(() => {
    const map = new Map();
    for (const entry of filteredItems) {
      for (const key of entryDayKeys(entry, visibleKeys, result.timeZone)) {
        const list = map.get(key) ?? [];
        list.push(entry);
        map.set(key, list);
      }
    }
    for (const [key, list] of map) {
      list.sort((a, b) => entryStartMs(a) - entryStartMs(b) || a.id.localeCompare(b.id));
      map.set(key, list);
    }
    return map;
  }, [filteredItems, visibleKeys, result.timeZone]);
  const banners = filteredItems.filter(
    (entry) => isSemanticBanner(entry) && overlapsVisibleDays(entry, visibleKeys, result.timeZone),
  );
  const bannerFacts = banners.filter((entry) => entry.origin !== "mention");
  const bannerMentions = banners.filter((entry) => entry.origin === "mention");

  useEffect(() => {
    let cancelled = false;
    setDetailError(null);
    if (!selectedId) {
      setDetail((current) => current?.origin === "annotation" || current?.origin === "mention" ? null : current);
      setDetailLoading(false);
      return () => {
        cancelled = true;
      };
    }
    const selected = result.items.find(
      (entry) => entry.id === selectedId,
    );
    if (selected) {
      void result.loadEvidence?.([selected]);
      setDetail(selected);
      setDetailLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setDetail(null);
    setDetailLoading(true);
    getCalendarItem(selectedId, result.timeZone)
      .then(async ({ item }) => {
        if (cancelled) return;
        setDetail(item);
        setDetailLoading(false);
        try {
          const documents = await fetchCalendarEvidence([item]);
          if (!cancelled) {
            setResult((current) => ({
              ...current,
              documents: { ...current.documents, ...documents },
            }));
          }
        } catch {
          // The detail remains addressable with evidence ids as fallbacks.
        }
      })
      .catch((reason) => {
        if (!cancelled) setDetailError(reason?.message ?? String(reason));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, result.items, result.timeZone]);

  function selectZoom(next) {
    setZoom(next);
    if (next !== "upcoming") setSelectedDay(localDayKey(anchor));
  }

  function step(delta) {
    const next =
      zoom === "month"
        ? new Date(anchor.getFullYear(), anchor.getMonth() + delta, 1)
        : addDays(anchor, delta * (zoom === "week" ? 7 : 1));
    setAnchor(next);
    setSelectedDay(localDayKey(next));
  }

  function openEntry(entry) {
    setDetail(entry);
    if (entry.origin === "annotation" || entry.origin === "mention") {
      navigate(`/portal/debug/calendar/${encodeURIComponent(entry.id)}`);
    } else if (selectedId) replaceRoute("/portal/debug/calendar");
  }

  function closeDetail() {
    const wasAddressable = detail?.origin === "annotation" || detail?.origin === "mention";
    setDetail(null);
    if (wasAddressable || selectedId) replaceRoute("/portal/debug/calendar");
  }

  const upcoming = [...filteredItems].sort((a, b) => {
    const aKey = entryDayKeys(a, null, result.timeZone)[0] ?? a.start;
    const bKey = entryDayKeys(b, null, result.timeZone)[0] ?? b.start;
    return aKey.localeCompare(bKey) || entryStartMs(a) - entryStartMs(b);
  });
  const upcomingFacts = upcoming.filter((entry) => entry.origin !== "mention");
  const upcomingMentions = upcoming.filter((entry) => entry.origin === "mention");

  const mentionsHidden = result.coverage?.mentions?.unworthyHidden === true;
  return html`<div class="calendar-view">
    ${mentionsHidden && html`<p class="debug-sub">${t("content.calendar.mentionsHiddenNote")}</p>`}
    <div class="calendar-toolbar">
      <div class="calendar-zoom" role="group" aria-label=${t("content.calendar.viewAria")}>
        ${ZOOMS.map(
          (item) =>
            html`<button
              type="button"
              class=${zoom === item.value ? "active" : ""}
              aria-pressed=${zoom === item.value}
              onClick=${() => selectZoom(item.value)}
            >
              ${item.label}
            </button>`,
        )}
      </div>
      ${zoom !== "upcoming" &&
      html`<div class="calendar-period-controls">
        <button type="button" aria-label=${t("content.calendar.previousPeriod")} onClick=${() => step(-1)}>‹</button>
        <button
          type="button"
          onClick=${() => {
            const now = new Date();
            setAnchor(now);
            setSelectedDay(localDayKey(now));
          }}
        >
          ${t("content.calendar.today")}
        </button>
        <button type="button" aria-label=${t("content.calendar.nextPeriod")} onClick=${() => step(1)}>›</button>
      </div>`}
    </div>
    <${CalendarFilters} preferences=${preferences} onChange=${setPreferences} />
    <h2 class="calendar-period-title">${periodTitle(zoom, anchor, days)}</h2>
    ${loading && html`<${Loading} label=${t("content.calendar.loadingCalendar")} />`}
    ${queryError && html`<div class="debug-error">⚠️ ${queryError}</div>`}
    ${detailLoading && html`<${Loading} variant="detail" label=${t("content.calendar.loadingEntry")} />`}
    ${detailError && html`<div class="debug-error">⚠️ ${detailError}</div>`}
    ${!loading &&
    !queryError &&
    result.capped &&
    html`<div class="debug-sub calendar-capped">
      ${t("content.calendar.cappedNote", { count: result.items.length })}
    </div>`}
    ${!loading &&
    !queryError &&
    html`
      ${zoom !== "upcoming" &&
      bannerFacts.length > 0 &&
      html`<div class="calendar-banners">
        ${(showAllBanners ? bannerFacts : bannerFacts.slice(0, BANNER_PREVIEW)).map(
          (entry) =>
            html`<${CalendarEntryRow}
              key=${entry.id}
              entry=${entry}
              documents=${result.documents}
              timeZone=${result.timeZone}
              onOpen=${openEntry}
            />`,
        )}
        ${bannerFacts.length > BANNER_PREVIEW &&
        html`<button
          type="button"
          class="calendar-banners-toggle"
          onClick=${() => setShowAllBanners((shown) => !shown)}
        >
          ${showAllBanners
            ? t("content.calendar.showFewerBanners")
            : t("content.calendar.showMoreBanners", { count: bannerFacts.length - BANNER_PREVIEW })}
        </button>`}
      </div>`}
      ${zoom !== "upcoming" &&
      bannerMentions.length > 0 &&
      html`<div class="calendar-banners">
        <${MentionSection}
          loadEvidence=${result.loadEvidence}
          id="spanning"
          entries=${bannerMentions}
          documents=${result.documents}
          timeZone=${result.timeZone}
          onOpen=${openEntry}
          expanded=${preferences.origin === "mention"}
          showDate=${true}
        />
      </div>`}
      ${zoom === "month" &&
      html`<div>
        <${MonthGrid}
          days=${days}
          anchor=${anchor}
          byDay=${byDay}
          selectedDay=${selectedDay}
          onSelectDay=${setSelectedDay}
        />
        <${DaySection}
          loadEvidence=${result.loadEvidence}
          day=${dateFromKey(selectedDay)}
          entries=${byDay.get(selectedDay) ?? []}
          documents=${result.documents}
          timeZone=${result.timeZone}
          today=${dayKeyInTimeZone(result.nowMs, result.timeZone)}
          onOpen=${openEntry}
          mentionsExpanded=${preferences.origin === "mention"}
        />
      </div>`}
      ${(zoom === "week" || zoom === "day") &&
      html`<div class="calendar-agenda">
        ${days.map(
          (day) =>
            html`<${DaySection}
              loadEvidence=${result.loadEvidence}
              key=${localDayKey(day)}
              day=${day}
              entries=${byDay.get(localDayKey(day)) ?? []}
              documents=${result.documents}
              timeZone=${result.timeZone}
              today=${dayKeyInTimeZone(result.nowMs, result.timeZone)}
              onOpen=${openEntry}
              mentionsExpanded=${preferences.origin === "mention"}
            />`,
        )}
      </div>`}
      ${zoom === "upcoming" &&
      (upcoming.length === 0
        ? html`<div class="calendar-upcoming-empty">
            <span>✓</span><strong>${t("content.calendar.emptyTitle")}</strong>
            <p>${t("content.calendar.emptyBody")}</p>
          </div>`
        : html`<div class="calendar-upcoming">
            <div class="calendar-upcoming-cards">
            ${upcomingFacts.map(
              (entry) =>
                html`<${CalendarEntryRow}
                  key=${entry.id}
                  entry=${entry}
                  documents=${result.documents}
                  timeZone=${result.timeZone}
                  showDate=${true}
                  onOpen=${openEntry}
                />`,
            )}
            </div>
            <${MentionSection}
              loadEvidence=${result.loadEvidence}
              id="upcoming"
              entries=${upcomingMentions}
              documents=${result.documents}
              timeZone=${result.timeZone}
              onOpen=${openEntry}
              expanded=${preferences.origin === "mention"}
              showDate=${true}
            />
          </div>`)}
    `}
    <${CalendarEntryDetail}
      entry=${detail}
      documents=${result.documents}
      timeZone=${result.timeZone}
      developer=${developer}
      onClose=${closeDetail}
      evidenceQuotes=${quoteResult.id === quoteKey ? quoteResult.evidence : []}
      evidenceLoading=${!!quoteId && (quoteResult.id !== quoteKey || quoteResult.loading)}
      evidenceError=${quoteResult.id === quoteKey ? quoteResult.error : null}
      relatedEntries=${relatedCalendarEntries(detail, result.items)}
      onOpenRelated=${openEntry}
    />
  </div>`;
}
