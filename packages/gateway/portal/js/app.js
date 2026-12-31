// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// First, so a sign-in handed over in the URL fragment leaves the address bar before anything reads it.
import { setManagedInstallation } from "./lib/managed-installation.js";
import {
  redeemPortalHandoff,
  takeAccountSignIn,
  takePortalHandoff,
} from "./lib/cloud-pairing-handoff.js";
import { html, render } from "htm/preact";
import { Loading } from "./components/loading.js";
import { Component } from "preact";
import { useState, useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { parseRoute, onRouteChange, navigate, replaceUrl } from "./lib/router.js";
import { loadSourceMeta } from "./lib/format.js";
import { lazy } from "./lib/lazy.js";
// Search is the default landing view — keep eager so the index page
// has zero waterfall. All other views lazy-load on first navigation
// (see `lib/lazy.js`). This cuts the cold-start dependency graph
// from ~30 modules (codemirror, marked, qrcode, lezer parsers,
// etc. transitively pulled in by the heavier views) down to just the
// preact + htm + search-view shell on first paint of /portal/.
import { SearchView } from "./views/search.js";
import { RecordingRestoreReview } from "./components/recording-restore-review.js";
import {
  checkSession,
  login,
  logout,
  apiFetch,
  getStatus,
  getTaskCounts,
} from "./api.js";
import { imageUnderstandingUnreadable, setImageUnderstanding } from "./lib/image-understanding.js";
import { clearOmnesisStorage } from "./lib/storage.js";
import { clearCaptureDraft } from "./lib/capture-draft.js";
import { getTheme, getThemePreference, applyTheme, observeThemePreference, toggleTheme } from "./lib/theme.js";
import {
  LOCALE_CHANGE_EVENT,
  applyGatewayLocale,
  getLocale,
  getLocalePreference,
  loadLocale,
  observeLocalePreference,
  setLocalePreference,
  t,
  tRich,
} from "./lib/i18n.js";
import { isPlainNavigation, plainNavigation, routeLabel, routeDestination } from "./lib/navigation.js";
import { DevAnnotationButton } from "./components/dev-annotation-button.js";
import { DevAnnotationComposer } from "./components/dev-annotation-composer.js";
import { LoadMore } from "./components/load-more.js";
import { RowActionMenu } from "./components/row-action-menu.js";
import { useCursorPage } from "./lib/use-cursor-page.js";
import {
  CONVERSATION_SEARCH_DEBOUNCE_MS,
  MAX_CONVERSATION_QUERY_LENGTH,
  conversationListPath,
  normalizeConversationQuery,
  orderSidebarConversations,
} from "./lib/conversation-search.js";
import { useVisiblePoll } from "./lib/use-visible-poll.js";
import { canDeleteConversation, deleteSidebarConversation } from "./lib/sidebar-conversations.js";
import { useWorkingConversations } from "./lib/working-conversations.js";
import { releaseUpdateFromStatus } from "./lib/release-update.js";
import { FleetHostUpdate } from "./components/fleet-host-update.js";
import { WarningTriangle } from "./components/model-health.js";
import { TestInstanceCard } from "./components/test-instance-card.js";
import { countLabel, localDay, supportsTaskConversations } from "./lib/tasks-model.js";
import { onTaskCounts } from "./lib/task-counts.js";
import { CloudPairingLogin } from "./components/cloud-pairing-login.js";
import { WaitingApprovals } from "./components/waiting-approvals.js";
import { TelemetryNotice } from "./components/telemetry.js";
import { waitingKinds, waitingSummary } from "./lib/attention.js";
import { formatNumber } from "./lib/locale-format.js";
import { useAttention } from "./lib/use-attention.js";

const DocumentView = lazy(() => import("./views/document.js").then((m) => m.DocumentView));
const DocumentAccessView = lazy(() => import("./views/document-access.js").then((m) => m.DocumentAccessView));
const PeopleView = lazy(() => import("./views/people.js").then((m) => m.PeopleView));
const SourcesView = lazy(() => import("./views/sources.js").then((m) => m.SourcesView));
const AddSourcePage = lazy(() => import("./views/add-source.js").then((m) => m.AddSourcePage));
const SourceRecentView = lazy(() => import("./views/source-recent.js").then((m) => m.SourceRecentView));
const SettingsView = lazy(() => import("./views/settings.js").then((m) => m.SettingsView));
// Reached only by the OAuth consent redirect, which renders the grant decision
// on its own rather than inside the Settings shell.
const AccessView = lazy(() => import("./views/access.js").then((m) => m.AccessView));
const DebugView = lazy(() => import("./views/debug.js").then((m) => m.DebugView));
const ApprovalsView = lazy(() => import("./views/approvals.js").then((m) => m.ApprovalsView));
const PrivacyView = lazy(() => import("./views/privacy.js").then((m) => m.PrivacyView));
const WatchesView = lazy(() => import("./views/watches.js").then((m) => m.WatchesView));
const RecordingsView = lazy(() => import("./views/recordings.js").then((m) => m.RecordingsView));
const AgentView = lazy(() => import("./views/agent.js").then((m) => m.AgentView));
const BrowserNotesApprovalView = lazy(() => import("./views/browser-notes.js").then((m) => m.BrowserNotesApprovalView));
const CaptureView = lazy(() => import("./views/capture.js").then((m) => m.CaptureView));
const TasksView = lazy(() => import("./views/tasks.js").then((m) => m.TasksView));

const CONVERSATION_PAGE_SIZE = 50;
// How often a visible tab re-reads the conversation list, so a conversation
// that went unread elsewhere grows its dot without the operator navigating.
const CONVERSATION_POLL_MS = 60_000;
// Fallback pace for re-marking a conversation on screen, used until /status
// reports the window the gateway actually enforces.
const DEFAULT_SEEN_REFRESH_MS = 45_000;
// `/status` is cache-backed and this keeps a release found by the gateway
// visible without requiring the operator to reload the portal.
const RELEASE_STATUS_POLL_MS = 60_000;
// How often a visible tab re-counts today's open tasks for the nav, so a task
// added by voice or by the agent shows without the operator navigating.
const TASK_COUNT_POLL_MS = 60_000;

/**
 * Top-level error boundary. Preact 10 doesn't ship a dedicated
 * `ErrorBoundary` primitive, but the `componentDidCatch` lifecycle
 * still runs on class components — that's enough to keep a single
 * unmounted view (e.g. a thrown exception inside a lazy module) from
 * blanking out the whole portal. We render a simple fallback with a
 * Reload button so the user has a way out without opening the
 * dev-tools console.
 */
class ErrorBoundary extends Component {
  state = { error: null };

  componentDidCatch(error) {
    this.setState({ error });
    console.error("[ErrorBoundary]", error);
  }

  render() {
    if (this.state.error) {
      return html`
        <div class="error-card" role="alert">
          <h2>${t("shell.error.title")}</h2>
          <p>${this.state.error.message ?? String(this.state.error)}</p>
          <button class="sql-run-btn" onClick=${() => location.reload()}>${t("shell.error.reload")}</button>
        </div>
      `;
    }
    return this.props.children;
  }
}

// Surface unhandled promise rejections in the browser devtools.
// Without this listener, async errors that escape any `.catch` (e.g. a
// background fetch firing post-unmount) get swallowed silently — the
// console.error here makes them at least visible during debugging.
if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (event) => {
    console.error("[unhandledrejection]", event.reason);
  });
}

// Omnesis account sign-in appears once the gateway offers it, which takes a linked account. Then it
// comes first and the token or pairing-code form waits behind a quiet link.
function LoginView({ reason } = {}) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [accountSignIn, setAccountSignIn] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const collapsed = accountSignIn && !showForm;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!token.trim()) return;
    setLoading(true);
    setError("");
    try {
      const result = await login(token.trim());
      if (result.ok) {
        window.location.reload();
      } else {
        setError(result.error || t("shell.login.invalidToken"));
      }
    } catch {
      setError(t("shell.login.failedConnect"));
    }
    setLoading(false);
  };

  return html`
    <div class="login-container">
      <div class="login-card">
        <span class="login-logo omnesis-mark" style="width:72px;height:72px" role="img" aria-label=${t("shell.login.logoLabel")}></span>
        <h1 class="login-title">Omnesis</h1>
        ${reason
          ? html`<p class="login-subtitle login-reason">${reason}</p>`
          : !collapsed && html`<p class="login-subtitle">${t("shell.login.subtitle")}</p>`}
        ${!collapsed && html`<form onSubmit=${handleSubmit}>
          <input
            type="password"
            class="login-input"
            placeholder=${t("shell.login.tokenPlaceholder")}
            aria-label=${t("shell.login.tokenLabel")}
            value=${token}
            onInput=${(e) => setToken(e.target.value)}
            autofocus
            disabled=${loading}
          />
          ${error && html`<p class="login-error">${error}</p>`}
          <button type="submit" class="login-button" disabled=${loading || !token.trim()}>
            ${loading ? t("shell.login.authenticating") : t("shell.login.submit")}
          </button>
        </form>`}
        <${CloudPairingLogin} onReady=${() => setAccountSignIn(true)} />
        ${collapsed
          ? html`<button type="button" class="cloud-pairing-quiet" onClick=${() => setShowForm(true)}>
              ${t("shell.login.hasPairingCode")}
            </button>`
          : html`<p class="login-hint">
              ${tRich("shell.login.hint", {
                tokenPath: html`<code>~/.config/omnesis/token</code>`,
                pairCommand: html`<code>omnesis devices pair</code>`,
                kindFlag: html`<code>kind=portal</code>`,
              })}
            </p>`}
      </div>
    </div>
  `;
}

// A destination that belongs to an Omnesis Lab feature (`lab`) appears only
// while /status reports that feature on, which also needs experimental mode;
// an operator who has not opted in sees nothing of it. Privacy is a standard control surface because an Answer
// integration can require an operator decision in normal operation. Tasks
// appear once /status says the gateway serves them (`tasks.available`).
const NAV_ITEMS = [
  { view: "agent", href: "/portal/agent", labelKey: "shell.nav.agent", icon: "agent", isNewConvo: true },
  { view: "search", href: "/portal/search", labelKey: "shell.nav.search", icon: "search" },
  { view: "sources", href: "/portal/sources", labelKey: "shell.nav.sources", icon: "sources" },
  { view: "people", href: "/portal/people", labelKey: "shell.nav.people", icon: "people" },
  { view: "capture", href: "/portal/capture", labelKey: "shell.nav.capture", icon: "capture" },
  { view: "recordings", href: "/portal/recordings", labelKey: "shell.nav.recordings", icon: "recordings", lab: "recordings" },
  { view: "tasks", href: "/portal/tasks", labelKey: "shell.nav.tasks", icon: "tasks", requiresTasks: true },
  { view: "watches", href: "/portal/watches", labelKey: "shell.nav.watches", icon: "watches", lab: "watches" },
  { view: "privacy", href: "/portal/audit", labelKey: "shell.nav.privacy", icon: "privacy" },
  { view: "debug", href: "/portal/debug", labelKey: "shell.nav.debug", icon: "debug" },
  { view: "settings", href: "/portal/settings", labelKey: "shell.nav.settings", icon: "settings" },
];

// Sidebar nav icons. Each one is decorative — the adjacent
// `.sidebar-label` already names the link — so we mark every SVG
// `aria-hidden="true"` to keep screen readers from announcing
// "search image" / "people image" before the actual label.
const ICONS = {
  // Approvals waiting — an inbox (Lucide `inbox`).
  approvals: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
  search: html`<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="5"/><path d="M14 14l-3.5-3.5"/></svg>`,
  people: html`<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2.5"/><path d="M2 14c0-2.5 2-4 4-4s4 1.5 4 4"/><circle cx="11.5" cy="6" r="2"/><path d="M10 13.5c0-1.6 1.3-2.8 3-2.8"/></svg>`,
  // Sources = the grid of connected integrations (one tile per source). The
  // 2×2 tile grid (Lucide `layout-grid`) matches the iOS (`square.grid.2x2`)
  // and Android (`GridView`) Sources glyph.
  sources: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>`,
  // Settings = the gear, the universal "configure this thing" glyph. It covers
  // the whole page — the config file, the models, and the paired devices.
  settings: html`<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3.1 3.1l1.4 1.4M11.5 11.5l1.4 1.4M3.1 12.9l1.4-1.4M11.5 4.5l1.4-1.4"/></svg>`,
  privacy: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>`,
  // "Tell Omnesis" — a microphone (Lucide `mic`), the glyph the iOS
  // (`mic.fill`) and Android capture rows wear. The portal captures typed
  // text only, but the row is the same destination on every client.
  // Recorded conversations: Lucide `audio-lines`, a waveform, apart from the
  // microphone that Tell Omnesis already uses.
  recordings: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg>`,
  capture: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`,
  watches: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`,
  // "New conversation" — a compose glyph (Lucide `square-pen`), matching the
  // iOS (`square.and.pencil`) and Android (`Edit`) New-conversation rows. The
  // pencil-on-document is the universal "start a new chat" affordance.
  agent: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.874a2 2 0 0 1 .506-.852z"/></svg>`,
  // Tasks — a checklist (Lucide `list-checks`).
  tasks: html`<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/></svg>`,
  debug: html`<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v4M3 4l2.5 2.5M13 4l-2.5 2.5"/><rect x="4" y="6" width="8" height="7" rx="2"/><path d="M2 9h2M12 9h2M2 12h2M12 12h2"/></svg>`,
};

// Pushpin glyph (Lucide "pin"), reused for the pinned-row marker and the
// Pin/Unpin menu item.
const PIN_ICON = html`<svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;

function App() {
  const [route, setRoute] = useState(parseRoute());
  const mainRef = useRef(null);
  const destinationRef = useRef(routeDestination(route));
  const focusDestination = useRef(false);
  useLayoutEffect(() => {
    document.title = `${routeLabel(route)} · Omnesis`;
    if (focusDestination.current) {
      const activeDialog = document.activeElement?.closest?.('[role="dialog"], [role="alertdialog"]');
      if (!activeDialog) mainRef.current?.focus({ preventScroll: true });
      focusDestination.current = false;
    }
  }, [route]);
  const [, setSourceMetaReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    // The shell renders with generic labels/icons while metadata loads. A
    // parent update refreshes the current view without remounting its state.
    loadSourceMeta().catch(() => {}).finally(() => {
      if (mounted) setSourceMetaReady(true);
    });
    return () => { mounted = false; };
  }, []);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const mobileNavigationButton = useRef(null);
  useLayoutEffect(() => {
    if (!mobileNavigationOpen) return;
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const nestedWidget = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"]';
      if (event.target?.closest?.(nestedWidget) || document.activeElement?.closest?.(nestedWidget)) return;
      setMobileNavigationOpen(false);
      mobileNavigationButton.current?.focus();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavigationOpen]);
  const [sessionExpired, setSessionExpired] = useState(false);
  // What the operator typed in the sidebar's search field, and the query the
  // list shows, which follows the input once typing pauses.
  const [conversationSearchInput, setConversationSearchInput] = useState("");
  const [conversationQuery, setConversationQuery] = useState("");
  useEffect(() => {
    const next = normalizeConversationQuery(conversationSearchInput);
    if (next === conversationQuery) return undefined;
    // Clearing the field returns to the plain list at once.
    if (!next) {
      setConversationQuery("");
      return undefined;
    }
    const timer = setTimeout(() => setConversationQuery(next), CONVERSATION_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [conversationSearchInput, conversationQuery]);
  const conversationPage = useCursorPage({
    resetKey: `sidebar-conversations:${conversationQuery}`,
    pageSize: CONVERSATION_PAGE_SIZE,
    loadPage: async ({ limit, cursor }) => {
      const path = conversationListPath({ limit, cursor, query: conversationQuery });
      const res = await apiFetch(path, { cache: "no-store" });
      if (!res.ok) throw new Error(t("shell.convos.unavailable"));
      const body = await res.json();
      return {
        items: body?.conversations ?? [],
        nextCursor: body?.nextCursor ?? null,
      };
    },
  });
  const conversations = conversationPage.items;
  const setConversations = conversationPage.setItems;
  // Active conversation ID for the sidebar highlight. We can't rely on
  // `route.convoId` alone — the agent view's auto-resume path uses
  // `replaceUrl` (silent), so the URL has an id but the parsed route
  // doesn't. The agent view dispatches `omnesis:agent-active-convo`
  // every time it loads a conversation so we always know what's open.
  const [activeConvoId, setActiveConvoId] = useState(route.convoId ?? null);
  const workingIds = useWorkingConversations({
    read: apiFetch,
    openId: activeConvoId,
    onEnded: conversationPage.refresh,
  });
  // Which sidebar convo row currently has its action menu open. null when
  // no menu is open. Mirrors ChatGPT's per-row "…" overflow menu.
  const [menuOpenId, setMenuOpenId] = useState(null);
  // Settings reflects both the browser-local preference and its resolved palette.
  const [theme, setThemeState] = useState(getTheme());
  const [themePreference, setThemePreference] = useState(getThemePreference());
  useEffect(() => {
    const changed = () => {
      setThemeState(getTheme());
      setThemePreference(getThemePreference());
    };
    window.addEventListener("omnesis:themechange", changed);
    const stop = observeThemePreference();
    return () => {
      window.removeEventListener("omnesis:themechange", changed);
      stop();
    };
  }, []);
  // The interface language: re-render the whole shell when it changes, so
  // every `t()` reads the new catalog.
  const [locale, setLocale] = useState(getLocale());
  const [localePreference, setLocalePreferenceState] = useState(getLocalePreference());
  useEffect(() => {
    const changed = () => {
      setLocale(getLocale());
      setLocalePreferenceState(getLocalePreference());
    };
    window.addEventListener(LOCALE_CHANGE_EVENT, changed);
    const stop = observeLocalePreference();
    return () => {
      window.removeEventListener(LOCALE_CHANGE_EVENT, changed);
      stop();
    };
  }, []);
  // Whether the gateway runs in experimental mode (OMNESIS_EXPERIMENTAL=1).
  // Gates discovery of the experimental surfaces. Read from /status; stays
  // false until the first successful response, so experimental features never
  // flash in by default. The same lightweight poll also carries the passive
  // release result.
  const [experimental, setExperimental] = useState(false);
  const [labAvailable, setLabAvailable] = useState(false);
  const [lab, setLab] = useState({ brain: false, tasks: false, watches: false, recordings: false });
  // Whether the gateway has its own Tailscale device: its installation includes the helper program.
  const [tailscaleEmbed, setTailscaleEmbed] = useState(false);

  // Whether the gateway runs in developer mode (OMNESIS_DEV_MODE=1). Separate
  // from experimental; reveals the floating developer-annotation button. Stays
  // false until the /status read resolves, so the affordance never flashes in.
  const [developer, setDeveloper] = useState(false);
  const [testInstance, setTestInstance] = useState(null);
  // Whether the gateway serves Tasks (`/status` → `tasks.available`).
  const [tasksAvailable, setTasksAvailable] = useState(false);
  const [taskConversations, setTaskConversations] = useState(false);
  // Withhold demo-sensitive cards until the gateway has declared its mode.
  const [demo, setDemo] = useState(null);
  // A passive, gateway-owned release result. Null before the first successful
  // check, on malformed data, or when this install is current.
  const [releaseUpdate, setReleaseUpdate] = useState(null);
  const statusRequestGeneration = useRef(0);
  const [modelHealth, setModelHealth] = useState({ warnings: [] });
  const [storagePressure, setStoragePressure] = useState(null);

  // Half the window the gateway believes a viewing mark for, so a refresh
  // always lands well inside it. Derived rather than hardcoded: the two
  // numbers must stay in a fixed relationship, and only the gateway knows
  // its own.
  const [seenRefreshMs, setSeenRefreshMs] = useState(DEFAULT_SEEN_REFRESH_MS);

  // What waits for the owner's decision — devices, agent access, held
  // answers, watch requests — kept current by the gateway's signals: the
  // sidebar's row, the page it opens and every attention mark show this one answer.
  const attention = useAttention({ tailscaleEmbed, watches: lab.watches });
  const waitingApprovals = waitingSummary(waitingKinds(attention));

  // Today's open tasks, shown on the Tasks nav item as "Tasks (n)". Read
  // from `/tasks/counts` on arrival, on every navigation and on an interval;
  // the Tasks view also hands over the counts each of its reads returns, so
  // completing a task there moves the number at once.
  const [openTasksToday, setOpenTasksToday] = useState(0);
  const taskCountGeneration = useRef(0);

  async function refreshTaskCount() {
    if (!tasksAvailable) return;
    const generation = ++taskCountGeneration.current;
    try {
      const result = await getTaskCounts(localDay());
      if (generation !== taskCountGeneration.current) return;
      setOpenTasksToday(result?.counts?.today ?? 0);
    } catch {
      // A count is not worth surfacing an error over; the next tick retries.
    }
  }

  useEffect(() => { refreshTaskCount(); }, [tasksAvailable, route.view, route.taskView]);
  useVisiblePoll(refreshTaskCount, TASK_COUNT_POLL_MS, { enabled: tasksAvailable });
  useEffect(
    () =>
      onTaskCounts((counts) => {
        // A view's own read is newer than any count request still in flight.
        taskCountGeneration.current += 1;
        setOpenTasksToday(counts.today ?? 0);
      }),
    [],
  );

  async function refreshGatewayStatus() {
    const generation = ++statusRequestGeneration.current;
    try {
      const status = await getStatus();
      if (generation !== statusRequestGeneration.current) return;
      setModelHealth(status?.modelHealth ?? { warnings: [] });
      applyGatewayLocale(status?.locale);
      setStoragePressure(status?.storagePressure ?? null);
      setExperimental(status?.experimental === true);
      setLabAvailable(status?.labAvailable === true);
      setLab({
        brain: status?.lab?.brain === true,
        tasks: status?.lab?.tasks === true,
        watches: status?.lab?.watches === true,
        recordings: status?.lab?.recordings === true,
      });
      setTailscaleEmbed(status?.tailscaleEmbed === true);
      setImageUnderstanding(status?.lab?.imageUnderstanding === true);
      setManagedInstallation(status?.managed ?? null);
      setDeveloper(status?.developer === true);
      setDemo(status?.demo === true);
      setTestInstance(status?.testInstance ?? null);
      setTasksAvailable(status?.lab?.tasks === true && status?.tasks?.available === true);
      setTaskConversations(supportsTaskConversations(status?.capabilities));
      const nextReleaseUpdate = releaseUpdateFromStatus(status);
      setReleaseUpdate((current) =>
        current?.packageManaged === nextReleaseUpdate?.packageManaged &&
        current?.currentVersion === nextReleaseUpdate?.currentVersion &&
        current?.latestVersion === nextReleaseUpdate?.latestVersion
          ? current
          : nextReleaseUpdate,
      );
      const ttlMs = status?.conversationViewingTtlMs;
      if (typeof ttlMs === "number" && ttlMs > 0) {
        setSeenRefreshMs(Math.max(5_000, Math.floor(ttlMs / 2)));
      }
    } catch {
      // Best-effort — retain the last successful status snapshot.
      imageUnderstandingUnreadable();
    }
  }

  useEffect(() => {
    refreshGatewayStatus();
    return () => {
      statusRequestGeneration.current += 1;
    };
  }, []);
  useVisiblePoll(refreshGatewayStatus, RELEASE_STATUS_POLL_MS);

  useEffect(() => {
    return onRouteChange(() => {
      setMobileNavigationOpen(false);
      const next = parseRoute();
      const destination = routeDestination(next);
      focusDestination.current = destination !== destinationRef.current;
      destinationRef.current = destination;
      setRoute(next);
    });
  }, []);

  // A route the parser resolved from a retired path renders its current view
  // straight away and rewrites the address bar to match. `replaceUrl` rather
  // than `navigate` so Back leaves the portal instead of bouncing between the
  // old and new spelling of the same page.
  useEffect(() => {
    if (route.redirectTo) replaceUrl(route.redirectTo);
  }, [route.redirectTo]);

  useEffect(() => {
    // Mirror the URL into activeConvoId on any explicit navigation.
    if (route.view === "agent" && route.convoId) setActiveConvoId(route.convoId);
    if (route.view !== "agent") setActiveConvoId(null);
  }, [route.view, route.convoId]);

  useEffect(() => {
    const onActive = (e) => setActiveConvoId(e.detail?.id ?? null);
    window.addEventListener("omnesis:agent-active-convo", onActive);
    return () => window.removeEventListener("omnesis:agent-active-convo", onActive);
  }, []);

  // Tell the gateway which conversation is actually on screen, so it clears
  // that conversation's unread marker on every surface and knows not to treat
  // an answer arriving here as something the operator missed. `activeConvoId`
  // is the shell's own answer to "what is being rendered", so this is the one
  // place that has to say it.
  //
  // The mark is repeated while the tab is visible: the gateway stops believing
  // an unrefreshed mark after a couple of minutes, which is what makes a
  // killed browser stop suppressing notifications. Leaving the conversation —
  // navigating away, hiding the tab, closing it — withdraws the mark straight
  // away rather than waiting for that timeout.
  useEffect(() => {
    if (!activeConvoId) return undefined;
    const id = activeConvoId;
    const mark = (viewing) => {
      apiFetch(`/agent/conversations/${encodeURIComponent(id)}/seen`, {
        method: "POST",
        body: JSON.stringify({ viewing }),
        // A withdrawal is often the last thing a closing tab does; let it
        // outlive the page rather than being cancelled on unload.
        keepalive: !viewing,
      }).catch(() => {
        // A badge is not worth surfacing an error over; the next mark retries.
      });
    };
    // Only a tab the operator can actually see is reading anything. A shell
    // that mounts hidden — a restored session, a background reload, a
    // cmd-clicked link — must not clear a dot for a conversation nobody has
    // looked at; the visibility listener marks it the moment the tab surfaces.
    if (!document.hidden) mark(true);
    const timer = setInterval(() => {
      if (!document.hidden) mark(true);
    }, seenRefreshMs);
    const onVisibility = () => mark(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      mark(false);
    };
  }, [activeConvoId, seenRefreshMs]);

  // Nothing else tells the shell that a conversation went unread: the agent
  // view's change event only fires for the session this tab is streaming, and
  // the sidebar holds no socket of its own. Without this poll the headline
  // case — the agent opening a thread on its own while the operator is on
  // another page — would show no dot until they navigated to the agent view.
  // Only while the tab is visible, and re-checked the moment it surfaces.
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) conversationPage.reload();
    };
    const timer = setInterval(refresh, CONVERSATION_POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [conversationPage.reload]);

  useEffect(() => {
    // Single-source signal from `apiFetch` — any 401 from any view's
    // polling timer flips this once and the app overlays a re-login
    // banner instead of letting every banner show "Foo failed: 401".
    const onExpired = () => setSessionExpired(true);
    window.addEventListener("omnesis:session-expired", onExpired);
    return () => window.removeEventListener("omnesis:session-expired", onExpired);
  }, []);

  // App-level conversations list — surfaced in the sidebar so the user can
  // jump between past agent conversations from any page. Cursor ownership,
  // stale-response rejection and row de-duplication live in useCursorPage.
  // The agent view dispatches `omnesis:conversations-changed` after creating,
  // deleting, or completing a turn so the page resets to a fresh snapshot.
  //
  // We hit `/agent/conversations` directly via `apiFetch` rather than
  // instantiating a second `createAgentClient()` — that helper opens a
  // shared SSE connection to `/agent/events`, and running two clients
  // (one here, one in the agent view) made event delivery flaky.
  useEffect(() => {
    const onChange = () => conversationPage.reload();
    window.addEventListener("omnesis:conversations-changed", onChange);
    return () => window.removeEventListener("omnesis:conversations-changed", onChange);
  }, [conversationPage.reload]);

  const handleDeleteConvo = async (id) => {
    setMenuOpenId(null);
    if (!confirm(t("shell.convos.deleteConfirm"))) return;
    const removedIndex = conversationPage.items.findIndex((conversation) => conversation.id === id);
    const removedConversation = conversationPage.items[removedIndex];
    try {
      await deleteSidebarConversation({
        id,
        activeConversationId: activeConvoId,
        request: apiFetch,
        removeConversation: conversationPage.removeItem,
        restoreConversation: (deletedId) => {
          if (removedConversation) {
            conversationPage.restoreItem(deletedId, removedConversation, removedIndex);
          }
        },
        onActiveDeleted: () => {
          setActiveConvoId(null);
          navigate("/portal/agent");
        },
      });
    } catch (err) {
      console.error("[portal] failed to delete conversation", err);
      alert(t("shell.convos.deleteError", { error: err.message ?? String(err) }));
    }
  };

  const handleTogglePin = async (id, pinned) => {
    setMenuOpenId(null);
    try {
      const res = await apiFetch(`/agent/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ pinned }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error("[portal] failed to update conversation pin", err);
      alert(t(pinned ? "shell.convos.pinError" : "shell.convos.unpinError", { error: err.message ?? String(err) }));
      return;
    }
    // Optimistically reflect the new pin state; the broadcast then triggers
    // the canonical refetch, which returns the list re-sorted pinned-first.
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, pinned } : c)));
    window.dispatchEvent(new Event("omnesis:conversations-changed"));
  };

  const handleThemeChange = (preference) => {
    setThemeState(applyTheme(preference));
    setThemePreference(getThemePreference());
  };
  const handleLocaleChange = async (preference) => {
    await setLocalePreference(preference);
    setLocale(getLocale());
    setLocalePreferenceState(getLocalePreference());
  };
  const handleThemeToggle = () => {
    setThemeState(toggleTheme());
  };

  const handleLogout = async () => {
    await logout();
    // Wipe per-user caches (search results, SQL history, …) before the
    // login form re-renders, so the next sign-in on this machine starts
    // from a clean slate.
    clearOmnesisStorage();
    clearCaptureDraft();
    window.location.reload();
  };

  if (sessionExpired) {
    return html`<${LoginView} reason=${t("shell.login.sessionExpired")} />`;
  }

  // A client opened this window to ask one question, so it gets one question.
  // `completion=portal` is set only by the OAuth consent redirect — reaching
  // the same request from the Access list carries no such flag and keeps the
  // whole portal, because that reader is browsing rather than deciding.
  if (route.view === "settings" && route.accessAuthorizationId && route.completeAccessInPortal) {
    return html`
      <div class="consent-layout">
        <div class="consent-brand">
          <span class="omnesis-mark" style="width:28px;height:28px" aria-hidden="true"></span>
          <span>${t("shell.brand.name")}</span>
        </div>
        <main class="consent-main">
          <${AccessView}
            authorizationId=${route.accessAuthorizationId}
            completeInPortal
            offerWatches=${lab.watches}
          />
        </main>
      </div>
    `;
  }

  return html`
    <div class="app-layout portal-mobile-shell">
      <a class="skip-link" href="#portal-main">${t("shell.skipToMain")}</a>
      <aside class="app-sidebar">
        <a class="sidebar-brand" aria-label=${t("shell.brand.home")} href="/portal/" onClick=${(e) => { if (isPlainNavigation(e)) { e.preventDefault(); navigate("/portal/"); } }}>
          <span class="omnesis-mark" style="width:32px;height:32px" aria-hidden="true"></span>
          <div class="sidebar-brand-text">
            <span class="sidebar-brand-name">${t("shell.brand.name")}</span>
            <span class="sidebar-brand-sub">${t("shell.brand.sub")}</span>
          </div>
        </a>

        <div class="mobile-location" aria-hidden="true">${routeLabel(route)}</div>
        <button
          class="debug-mobile-navigation-toggle"
          ref=${mobileNavigationButton}
          type="button"
          aria-label=${mobileNavigationOpen ? t("shell.nav.close") : t("shell.nav.open")}
          aria-expanded=${mobileNavigationOpen}
          aria-controls="global-navigation-panel"
          onClick=${() => setMobileNavigationOpen((open) => !open)}
        ><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
          ${mobileNavigationOpen ? html`<path d="M4 4l8 8M12 4l-8 8"/>` : html`<path d="M2 4h12M2 8h12M2 12h12"/>`}
        </svg> ${t("shell.nav.menu")}</button>
        <div id="global-navigation-panel" class=${`global-navigation-panel${mobileNavigationOpen ? " is-open" : ""}`}>
        ${demo === false && html`<${TestInstanceCard} instance=${testInstance} />`}

        <nav class="sidebar-nav" aria-label=${t("shell.nav.label")}>
          ${waitingApprovals && html`<a
            key="approvals"
            class=${`sidebar-item sidebar-approvals${route.view === "approvals" ? " active" : ""}`}
            href=${waitingApprovals.href}
            title=${waitingApprovals.text}
            aria-current=${route.view === "approvals" ? "page" : undefined}
            onClick=${plainNavigation(waitingApprovals.href)}
          >
            <span class="sidebar-icon">${ICONS.approvals}</span>
            <span class="sidebar-label">${t("shell.nav.approvals")}</span>
            <span class="approvals-count">${formatNumber(waitingApprovals.count)}</span>
          </a>`}
          ${NAV_ITEMS.filter(
            (item) => (!item.lab || lab[item.lab]) && (!item.requiresTasks || tasksAvailable),
          ).map((item) => {
            // "Ask" (the agent landing) is special: it navigates AND
            // dispatches the fresh-session event, so clicking it from
            // inside an existing conversation drops back to a hero
            // composer (and clicking it while already on the hero resets
            // to a brand-new empty session).
            const isActive = route.view === item.view && !(item.isNewConvo && activeConvoId);
            const modelWarning = item.view === "settings" && modelHealth.warnings.length > 0;
            const storageWarning = item.view === "settings" && storagePressure && storagePressure.state !== "normal";
            const href = storageWarning ? "/portal/settings/storage" : modelWarning ? "/portal/settings/models" : item.href;
            return html`
              <a
                key=${item.view}
                class=${isActive ? "sidebar-item active" : "sidebar-item"}
                href=${href}
                aria-current=${isActive ? "page" : undefined}
                onClick=${(e) => {
                  if (!isPlainNavigation(e)) return;
                  e.preventDefault();
                  if (navigate(href) === false) return;
                  if (item.isNewConvo) {
                    window.dispatchEvent(new CustomEvent("omnesis:new-conversation"));
                  }
                }}
              >
                <span class="sidebar-icon">${ICONS[item.icon]}</span>
                <span class="sidebar-label"
                  >${item.view === "tasks" ? countLabel(t(item.labelKey), openTasksToday) : t(item.labelKey)}</span
                >
                ${storageWarning ? html`<${WarningTriangle} label=${t("shell.attention.storage")} />` : modelWarning && html`<${WarningTriangle} label=${t("shell.attention.models")} />`}
              </a>
            `;
          })}
        </nav>

        ${demo === false && html`<${FleetHostUpdate} releaseUpdate=${releaseUpdate} />`}

        <div class="sidebar-convos">
          <label class="sidebar-convos-search">
            <span class="sidebar-convos-search-icon">${ICONS.search}</span>
            <input
            type="search"
            placeholder=${t("shell.convos.searchPlaceholder")}
            aria-label=${t("shell.convos.searchLabel")}
            maxlength=${MAX_CONVERSATION_QUERY_LENGTH}
            value=${conversationSearchInput}
            onInput=${(e) => setConversationSearchInput(e.currentTarget.value)}
            onKeyDown=${(e) => {
              if (e.key === "Escape" && conversationSearchInput) {
                e.stopPropagation();
                setConversationSearchInput("");
              }
            }}
            />
          </label>
          <div class="sidebar-convos-list">
            ${conversations.length === 0 && !conversationPage.error
              ? html`<div class="sidebar-convos-empty">
                  ${conversationPage.loading
                    ? html`<${Loading} variant="compact" label=${conversationQuery ? t("shell.convos.searching") : t("shell.convos.loading")} />`
                    : conversationQuery ? t("shell.convos.noMatch") : t("shell.convos.empty")}
                </div>`
              : orderSidebarConversations(conversations, conversationQuery).map((c) => {
                const isActive = activeConvoId === c.id;
                const isMenuOpen = menuOpenId === c.id;
                // The conversation on screen has been read by definition, so
                // it drops its dot immediately rather than waiting for the
                // next list refetch to say what the gateway already knows.
                const isUnread = c.unread === true && !isActive;
                const isWorking = workingIds.has(c.id);
                return html`
                  <div
                    key=${c.id}
                    class=${`sidebar-convo-row${isActive ? " active" : ""}${isMenuOpen ? " menu-open" : ""}${c.pinned ? " pinned" : ""}${c.match?.snippet ? " has-snippet" : ""}`}
                  >
                    <a
                      class="sidebar-convo-item"
                      href=${`/portal/agent/${encodeURIComponent(c.id)}`}
                      aria-current=${isActive ? "page" : undefined}
                      onClick=${(e) => { if (isPlainNavigation(e)) { e.preventDefault(); navigate(`/portal/agent/${encodeURIComponent(c.id)}`); } }}
                      title=${c.title || t("shell.convos.untitled")}
                    >
                      ${isWorking
                        ? html`<span class="sidebar-convo-working" aria-hidden="true"></span
                            ><span class="sr-only">${t("shell.convos.workingSr")}</span>`
                        : isUnread
                        ? html`<span class="sidebar-convo-unread" aria-hidden="true"></span
                            ><span class="sr-only">${t("shell.convos.unreadSr")}</span>`
                        : null}
                      ${c.pinned
                        ? html`<span class="sidebar-convo-pin" aria-label=${t("shell.convos.pinned")} title=${t("shell.convos.pinned")}>${PIN_ICON}</span>`
                        : null}
                      <span class=${`sidebar-convo-title${isUnread ? " unread" : ""}`}>${c.title || t("shell.convos.untitled")}</span>
                      ${c.match?.snippet
                        ? html`<span class="sidebar-convo-snippet">${c.match.snippet}</span>`
                        : null}
                    </a>
                    <${RowActionMenu}
                      label=${t("shell.convos.options")}
                      className="sidebar-convo-menu-wrap"
                      triggerClass="sidebar-convo-actions"
                      popoverClass="sidebar-convo-menu row-action-popover"
                      itemClass="sidebar-convo-menu-item row-action-item"
                      onOpenChange=${(open) => setMenuOpenId((current) => open ? c.id : current === c.id ? null : current)}
                      items=${[
                        { label: html`${PIN_ICON}<span>${c.pinned ? t("shell.convos.unpin") : t("shell.convos.pin")}</span>`, onSelect: () => handleTogglePin(c.id, !c.pinned) },
                        ...(canDeleteConversation(c) ? [{
                          label: html`<svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M3 4h10M5 4V2.5h6V4M4.5 4l.5 9.5h6l.5-9.5M6.5 6.5v5M9.5 6.5v5"/>
                          </svg><span>${t("shell.convos.delete")}</span>`,
                          danger: true,
                          onSelect: () => handleDeleteConvo(c.id),
                        }] : []),
                      ]}
                    />
                  </div>
                `;
              })}
            <${LoadMore}
              hasMore=${conversationPage.hasMore || Boolean(conversationPage.error)}
              loading=${conversationPage.loading || conversationPage.loadingMore}
              error=${conversationPage.loadMoreError ?? conversationPage.error}
              onLoadMore=${conversationPage.error
                ? conversationPage.reload
                : conversationPage.loadMore}
              label=${t("shell.convos.loadOlder")}
              className="sidebar-convos-pager"
            />
          </div>
        </div>

        </div>
      </aside>

      <main class="app-main" id="portal-main" tabindex="-1" ref=${mainRef} aria-label=${routeLabel(route)}>
        <${RecordingRestoreReview} refreshKey=${`${route.view}:${route.tab ?? ""}`} />
        <${WaitingApprovals} attention=${attention} route=${route} />
        ${route.view === "document"
          ? html`<${DocumentView} id=${route.id} itemId=${route.itemId} brain=${experimental && lab.brain} />`
          : route.view === "document-access"
          ? html`<${DocumentAccessView} id=${route.id} />`
          : route.view === "people"
          ? html`<${PeopleView} personId=${route.personId} tab=${route.tab} initialQuery=${route.query} experimental=${experimental} />`
          : route.view === "sources" && route.addSource
          ? html`<${AddSourcePage}
              sourceType=${route.sourceType}
              sourceId=${route.sourceId}
              accounts=${route.accounts}
            />`
          : route.view === "sources"
          ? html`<${SourcesView} demo=${demo} />`
          : route.view === "source-recent"
          ? html`<${SourceRecentView} sourceId=${route.sourceId} />`
          : route.view === "settings"
          ? html`<${SettingsView}
              tab=${route.tab}
              modelsSection=${route.modelsSection}
              modelHealth=${modelHealth}
              storagePressure=${storagePressure}
              onStorageRefresh=${refreshGatewayStatus}
              onModelsRefresh=${refreshGatewayStatus}
              onLabChange=${refreshGatewayStatus}
              accessAuthorizationId=${route.accessAuthorizationId}
              accessLevelId=${route.accessLevelId}
              accessNewLevel=${route.accessNewLevel}
              accessConnect=${route.accessConnect}
              accessApprovalHook=${route.accessApprovalHook}
              pair=${route.pair ?? null}
              device=${route.device ?? null}
              deviceAction=${route.deviceAction ?? null}
              policyId=${route.policyId}
              completeAccessInPortal=${route.completeAccessInPortal}
              tailscaleEmbed=${tailscaleEmbed}
              attention=${attention}
              experimental=${experimental}
              lab=${lab}
              labAvailable=${labAvailable}
              theme=${theme}
              themePreference=${themePreference}
              onThemeChange=${handleThemeChange}
              onThemeToggle=${handleThemeToggle}
              locale=${locale}
              localePreference=${localePreference}
              onLocaleChange=${handleLocaleChange}
              onLogout=${handleLogout}
            />`
          : route.view === "browser-find"
          ? html`<${BrowserNotesApprovalView} requestId=${route.requestId} feature="find" />`
          : route.view === "browser-notes"
          ? html`<${BrowserNotesApprovalView} requestId=${route.requestId} />`
          : route.view === "tasks" && tasksAvailable
          ? html`<${TasksView} taskView=${route.taskView} focusTaskId=${route.focusTaskId ?? null} experimental=${lab.brain} chatAvailable=${taskConversations} />`
          : route.view === "capture"
          ? html`<${CaptureView} day=${route.day ?? null} experimental=${experimental} />`
          : route.view === "approvals"
          ? html`<${ApprovalsView} attention=${attention} />`
          : route.view === "privacy"
          ? html`<${PrivacyView}
              approvalId=${route.approvalId}
              conversationId=${route.conversationId}
              taskId=${route.taskId}
              directTab=${route.directTab ?? false}
              watchesTab=${route.watchesTab ?? false}
              watchesAvailable=${lab.watches === true}
              directSessionId=${route.directSessionId ?? null}
              watchReviewId=${route.watchReviewId ?? null}
              auditWatchId=${route.auditWatchId ?? null}
            />`
          : route.view === "recordings" && lab.recordings
          ? html`<${RecordingsView} recordingId=${route.recordingId ?? null} />`
          : route.view === "watches" && lab.watches
          ? html`<${WatchesView}
              watchApprovalId=${route.watchApprovalId}
              watchId=${route.watchId}
              watchFiringId=${route.watchFiringId}
              watchRecordId=${route.watchRecordId ?? null}
              watchCompileId=${route.watchCompileId ?? null}
              watchTab=${route.watchTab ?? "activity"}
              watchSeq=${route.watchSeq ?? null}
            />`
          : route.view === "debug"
          ? html`<${DebugView} tab=${route.tab} graphParams=${route.graph} dataParams=${route.data} sqlParams=${route.sql} experimental=${experimental} lab=${lab} developer=${developer} cognitionTab=${route.cognitionTab} cognitionId=${route.cognitionId} calendarId=${route.calendarId} />`
          : route.view === "agent"
          ? html`<${AgentView} convoId=${route.convoId} experimental=${experimental} developer=${developer} />`
          : html`<${SearchView} initialQuery=${route.query || ""} initialImagesOnly=${route.imagesOnly === true} />`
        }
      </main>
      <${DevAnnotationButton} route=${route} developer=${developer} activeConvoId=${activeConvoId} />
      <${TelemetryNotice} />
      ${developer ? html`<${DevAnnotationComposer} />` : null}
    </div>
  `;
}

// One-click sign-in via `?token=…` query param. Used by the demo gateway
// boot script so opening the printed URL drops you straight into the portal
// (no pairing code copy-paste). The param is consumed and stripped from the
// URL via history.replaceState so it doesn't leak via reload or share.
async function consumeUrlToken() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (!token) return;
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.toString());
  try {
    await login(token);
  } catch {
    // Fall through — checkSession() will then surface the login view and
    // the user can paste the token by hand.
  }
}

// Authenticate before rendering. Source metadata loads after the shell mounts.
async function init() {
  await loadLocale();
  await consumeUrlToken();
  let session = await checkSession();
  // A signed-in portal on another address opened this one: sign in with what it handed over.
  // A browser already signed in here doesn't need it.
  const handoff = takePortalHandoff();
  let handoffReason;
  if (handoff && !session.authenticated) {
    if (await redeemPortalHandoff(handoff)) session = await checkSession();
    else
      handoffReason =
        t("content.app.handoffExpired");
  }

  // Only the sign-in view can use a handed-over sign-in; a signed-in portal drops it.
  if (session.authenticated) takeAccountSignIn();
  // Approving a device with a passkey needs no portal login: the passkey is the credential.
  if (window.location.pathname === "/portal/approve") {
    const { ApproveView } = await import("./views/approve.js");
    render(html`<${ErrorBoundary}><${ApproveView} /></${ErrorBoundary}>`, document.getElementById("app"));
    return;
  }
  // Nor does an approval an agent's client linked to: the passkey, or a session, decides it.
  if (window.location.pathname === "/portal/approval-link") {
    const { ApprovalLinkView } = await import("./views/approval-link.js");
    render(html`<${ErrorBoundary}><${ApprovalLinkView} /></${ErrorBoundary}>`, document.getElementById("app"));
    return;
  }
  // Nor does confirming an app's change: the app opened this page and collects the result itself.
  if (window.location.pathname === "/portal/step-up") {
    const { StepUpView } = await import("./views/step-up.js");
    render(html`<${ErrorBoundary}><${StepUpView} /></${ErrorBoundary}>`, document.getElementById("app"));
    return;
  }
  if (session.authenticated) {
    render(html`<${ErrorBoundary}><${App} /></${ErrorBoundary}>`, document.getElementById("app"));
  } else {
    render(html`<${ErrorBoundary}><${LoginView} reason=${handoffReason} /></${ErrorBoundary}>`, document.getElementById("app"));
  }
}

init();
