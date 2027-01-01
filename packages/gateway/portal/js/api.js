// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { t } from "./lib/i18n.js";
import { offeredContents, offeredModes } from "./lib/resync-options.js";
import { clearScopeLabels } from "./components/source-filter-labels.js";

import { portalDeviceName, portalInstallId } from "./lib/storage.js";
import { NOTES_HISTORY_PAGE_SIZE } from "./lib/notes.js";

// Session state
let _authenticated = false;
let _scope = null;
let _csrfToken = null;

/**
 * 401 (session expired) handling — every API call funnels through
 * `apiFetch` (called inside `request` below). When the gateway returns
 * 401 we clear local auth state and dispatch a `omnesis:session-expired`
 * CustomEvent on `window` so app.js can swap in the login view (instead
 * of letting every polling timer push a stream of identical-looking
 * errors). Callers still get the Response back and their normal `!res.ok`
 * paths run — the one-shot side effect is in addition to, not in place
 * of, the existing error envelope.
 */
const SESSION_EXPIRED_EVENT = "omnesis:session-expired";
let _sessionExpiredFired = false;

function fireSessionExpired() {
  if (_sessionExpiredFired) return;
  _sessionExpiredFired = true;
  _authenticated = false;
  _scope = null;
  _csrfToken = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }
}

function resetSessionExpired() {
  _sessionExpiredFired = false;
}

/**
 * Single fetch wrapper for every portal API call. Adds
 * `credentials: same-origin` by default, sets the JSON content-type
 * unless overridden or the body labels itself (a form, a file), and detects 401 to dispatch the session-expired
 * event. Callers continue to inspect `res.ok` and parse the body
 * themselves — this is the layer underneath `request()` below, used
 * directly by the few view-local fetches (e.g. `search` with its
 * custom error-message extraction) that opt out of the consolidated
 * helper.
 */
export async function apiFetch(input, options = {}) {
  // `stepUpAnnounced`: the button already said it asks for the passkey, so no extra sheet before it.
  const { stepUpAnnounced = false, ...init } = options;
  const method = String(init.method || "GET").toUpperCase();
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
  const headers = {
    ...(sendsOwnContentType(init.body) ? {} : { "Content-Type": "application/json" }),
    ...(init.headers || {}),
  };
  if (_csrfToken && unsafe && isSameOriginInput(input)) {
    headers["X-Omnesis-CSRF"] = _csrfToken;
  }
  const merged = {
    credentials: "same-origin",
    ...init,
    headers,
  };
  const res = await fetch(input, merged);
  if (res.status === 401) fireSessionExpired();
  if ((res.status === 428 || res.status === 403) && unsafe && isSameOriginInput(input))
    return stepUpAndRetry(input, init, res, headers, stepUpAnnounced);
  return res;
}

/**
 * A body the browser labels itself: a form carries its multipart boundary in the Content-Type
 * fetch derives from it, which a default JSON type would replace.
 */
function sendsOwnContentType(body) {
  return body instanceof FormData || body instanceof Blob || body instanceof URLSearchParams;
}

// What a person reads when a step-up can't go ahead. Never the gateway's own wording.
const STEP_UP_REFUSED =
  "That passkey can't approve changes here. Use the passkey you set up for this gateway.";
const SECURITY_LOCK =
  "Security lock is on. This change can only be made on the computer running Omnesis right now.";
const STEP_UP_UNAVAILABLE_HERE =
  "Passkeys can't be used on this gateway right now. Make this change on the computer running Omnesis.";
const STEP_UP_CANCELLED = "Nothing changed.";

/** A step-up error a page shows as it is (`stepUp`), whatever error codes it otherwise maps. */
function stepUpError(GatewayPasskeyError, message) {
  return Object.assign(new GatewayPasskeyError(message), { stepUp: true });
}

/**
 * Some administrative actions need the owner's passkey on this gateway's page first (a
 * "step-up", see packages/gateway/src/http/step-up.ts). The gateway says so with 428
 * `STEP_UP_REQUIRED`; this runs the passkey prompt for that one request and sends it again,
 * once. While no step-up can start it answers 403 `STEP_UP_UNAVAILABLE`, which becomes an error
 * a person can act on. Any other answer goes back to the caller unchanged.
 *
 * Unless the button already said so (`announced`), a small sheet says why the passkey prompt is coming
 * before the browser asks. The sheet only explains: the step-up itself stays bound to this one
 * request, as the gateway issues it.
 */
async function stepUpAndRetry(input, init, res, headers, announced = false) {
  if (Object.keys(headers).some((name) => name.toLowerCase() === "x-omnesis-step-up")) return res;
  let refusal;
  try {
    refusal = await res.clone().json();
  } catch {
    return res;
  }
  if (refusal?.code === "STEP_UP_UNAVAILABLE") {
    const { GatewayPasskeyError } = await import("./lib/gateway-passkey.js");
    throw stepUpError(
      GatewayPasskeyError,
      refusal.detail?.reason === "security-lock" ? SECURITY_LOCK : STEP_UP_UNAVAILABLE_HERE,
    );
  }
  if (res.status !== 428 || refusal?.code !== "STEP_UP_REQUIRED") return res;
  const { stepUp, STEP_UP_HEADER, GatewayPasskeyError } = await import("./lib/gateway-passkey.js");
  if (!announced) {
    const { confirmStepUp } = await import("./lib/step-up-sheet.js");
    if (!(await confirmStepUp({ signal: init.signal })))
      throw stepUpError(GatewayPasskeyError, STEP_UP_CANCELLED);
  }
  let stepUpId;
  try {
    stepUpId = await stepUp(refusal.detail, {
      post: async (path, body, signal) => {
        const response = await apiFetch(path, {
          method: "POST",
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });
        if (path === "/admin/step-up" && response.status === 403)
          throw stepUpError(GatewayPasskeyError, STEP_UP_REFUSED);
        return response;
      },
      ...(init.signal ? { signal: init.signal } : {}),
    });
  } catch (error) {
    if (error instanceof GatewayPasskeyError) error.stepUp = true;
    throw error;
  }
  return apiFetch(input, { ...init, headers: { ...(init.headers || {}), [STEP_UP_HEADER]: stepUpId } });
}

function isSameOriginInput(input) {
  const raw = typeof input === "string" ? input : input?.url;
  if (!raw) return false;
  if (typeof window === "undefined") return raw.startsWith("/") && !raw.startsWith("//");
  try {
    return new URL(raw, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Check if the portal has an active session.
 * Returns { authenticated, scope }
 */
export async function checkSession() {
  // The 401 path on /portal/api/session is "no session" — that's
  // expected on first paint, not a session that just expired. Use raw
  // fetch so we don't trip the session-expired event before the user
  // has even logged in.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch("/portal/api/session", { credentials: "same-origin", signal: controller.signal });
    const data = await res.json();
    if (!data.authenticated || _csrfToken !== (data.csrfToken ?? null)) clearScopeLabels();
    _authenticated = data.authenticated;
    _scope = data.scope ?? data.scopes ?? null;
    _csrfToken = data.authenticated ? (data.csrfToken ?? null) : null;
    if (data.authenticated) resetSessionExpired();
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Log in with an API token.
 * Returns { ok, scope } on success, { error } on failure.
 */
export async function login(token) {
  const res = await fetch("/portal/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    // `deviceName` gives a nameless portal pairing a stable per-browser device
    // identity so two browsers don't collapse onto one `portal` row and evict
    // each other's session. Ignored for token logins / admin-named codes.
    body: JSON.stringify({
      token,
      deviceName: portalDeviceName(),
      installId: portalInstallId() ?? undefined,
    }),
  });
  const data = await res.json();
  if (data.ok) {
    clearScopeLabels();
    _authenticated = true;
    _scope = data.scope ?? data.scopes ?? null;
    _csrfToken = data.csrfToken ?? null;
    resetSessionExpired();
  }
  return data;
}

/**
 * Log out (clear session cookie).
 */
export async function logout() {
  clearScopeLabels();
  await fetch("/portal/api/logout", {
    method: "POST",
    credentials: "same-origin",
  });
  _authenticated = false;
  _scope = null;
  _csrfToken = null;
}

export function isAuthenticated() {
  return _authenticated;
}

/** Cached session scope(s) only; protected requests are always authorized by the gateway. */
export function getScope() {
  return _scope;
}

// --- API calls (use cookies for auth) ---

const fetchOpts = (init = {}) => ({ credentials: "same-origin", ...init });

/**
 * Generic JSON request helper. Most named exports below are one-liners
 * that delegate here — they exist for type/autocomplete affordance and
 * to keep view code path-free.
 *
 * - `opts.body` is JSON-encoded automatically; the Content-Type header
 *   is set when a body is present.
 * - `opts.query` is a `Record<string, string | number | boolean>` that
 *   gets URL-encoded and appended as `?k=v&...`. `null` / `undefined`
 *   entries are skipped so callers can pass optional filters straight
 *   through.
 * - `opts.raw` returns the `Response` itself instead of `.json()` —
 *   used by `getAdminConfigRaw()` which wants `.text()`.
 * - `opts.csrf` also sends the portal synchronizer token on a safe request.
 *   This is reserved for boundaries that require proof of a browser session
 *   even for their read/plan endpoint.
 *
 * On non-2xx the helper throws an Error with:
 *   - `.status`     — the HTTP status code, for callers that branch on
 *                     401 vs 5xx (e.g. session redirect logic).
 *   - `.requestId`  — the gateway's `X-Request-Id` correlation id, so
 *                     view-level error banners can surface it for
 *                     bug reports / log lookups.
 *   - `.code`       — the gateway's machine-readable refusal code, when
 *                     the body is a `{ error, code }` envelope.
 *   - `.serverMessage` — the envelope's `error` sentence, for surfaces
 *                     that show the operator what went wrong rather than
 *                     the request line (absent on a non-JSON body).
 *   - error message — `"<METHOD> <PATH> → <status>: <body-preview>"`
 *                     (body capped at 200 chars so the toast stays
 *                     readable).
 */
async function request(method, path, opts = {}) {
  const init = {
    method,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.cache ? { cache: opts.cache } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    headers:
      opts.body !== undefined || (opts.csrf && _csrfToken)
        ? {
            ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(opts.csrf && _csrfToken ? { "X-Omnesis-CSRF": _csrfToken } : {}),
          }
        : undefined,
    // A FormData body sets its own multipart Content-Type, boundary included.
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  };
  let url = path;
  if (opts.query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) {
      if (v === undefined || v === null) continue;
      params.set(k, String(v));
    }
    const qs = params.toString();
    if (qs) url = `${path}?${qs}`;
  }
  // Route through `apiFetch` (not raw `fetch`) so the centralised 401
  // → session-expired event still fires for every consolidated call.
  const res = await apiFetch(url, opts.stepUpAnnounced ? { ...init, stepUpAnnounced: true } : init);
  if (!res.ok) {
    let detail = "";
    try { detail = await res.text(); } catch { /* ignore — non-JSON / consumed body */ }
    const err = new Error(`${method} ${path} → ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    err.status = res.status;
    err.requestId = res.headers.get("X-Request-Id") || undefined;
    try {
      const envelope = JSON.parse(detail);
      if (typeof envelope?.code === "string") err.code = envelope.code;
      // The gateway's own sentence about what went wrong, for surfaces that
      // show the operator a message rather than the request line.
      if (typeof envelope?.error === "string") err.serverMessage = envelope.error;
      // Structured validation diagnostics when a route refuses a definition.
      if (Array.isArray(envelope?.diagnostics)) err.diagnostics = envelope.diagnostics;
      // A sentence that goes with that code, e.g. why a refused level save was refused.
      if (typeof envelope?.message === "string") err.serverDetail = envelope.message;
    } catch {
      // Non-JSON error bodies still use the status/message contract above.
    }
    throw err;
  }
  if (opts.raw) return res;
  // A 204 carries no body by definition — res.json() would throw on the
  // empty stream and turn a success (e.g. note delete) into a reported
  // failure. Every other 2xx carries the JSON envelope as before.
  if (res.status === 204) return null;
  return res.json();
}

/**
 * Search has a custom error policy: the gateway returns
 * `{ error, message? }` on 4xx/5xx, and the user wants to see
 * "embedQuery timed out after 30000ms" in the UI rather than a bare
 * "POST /search → 500". Hand-rolled so we can pull `.message` /
 * `.error` out of the JSON body before throwing.
 */
export async function search(text, { verbose = false, limit = 30, imagesOnly = false } = {}) {
  // The browser's zone, so "yesterday" or "last week" in a query is the user's.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const body = { text, verbose, limit, ...(timeZone ? { timeZone } : {}), ...(imagesOnly ? { imagesOnly } : {}) };
  const res = await fetch("/search", {
    method: "POST",
    ...fetchOpts(),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      detail = body?.message || body?.error || "";
    } catch { /* non-JSON body — fall through */ }
    const err = new Error(detail ? `${detail} (HTTP ${res.status})` : `Search failed: ${res.status}`);
    err.status = res.status;
    err.requestId = res.headers.get("X-Request-Id") || undefined;
    throw err;
  }
  return res.json();
}

/**
 * GET /search/readiness — indexer worker status.
 * Returned shape: `{ indexer: { status, reason?, message? } }`.
 * Used by the Search view to render a "warming up" banner while the
 * embedder loads, so a search started during the ~15s cold-start
 * window doesn't silently fall back to BM25-only.
 */
export const getSearchReadiness = () => request("GET", "/search/readiness");

/** Supplemental operator diagnostics; ordinary search remains authoritative. */
export const searchAgentContext = (text, limit = 30) =>
  request("POST", "/admin/search/agent-context", { body: { text, limit } });

/**
 * GET /status — system-wide snapshot (document counts per source, index
 * status, DB size, uptime, etc.). Used by the search view to pick a
 * real source ID for the syntax-help examples — without a corpus-aware
 * anchor the help reads "from:alice@example.com" forever, which the
 * user explicitly didn't want.
 */
export const getLab = () => request("GET", "/admin/lab");
export const setLabFeature = (id, enabled) => request("PUT", `/admin/lab/${encodeURIComponent(id)}`, { body: { enabled } });

export const getStatus = () => request("GET", "/status");

export const getDocument = (id) => request("GET", `/documents/${encodeURIComponent(id)}`);

// The browser capture policy every paired browser enforces. The portal reads
// it and flips the shared page-screenshot switch; the rest is edited from the
// extension.
export const getWebCapturePolicy = () => request("GET", "/web-capture-policy", { cache: "no-store" });
export const setWebCaptureScreenshots = (enabled) =>
  request("PUT", "/web-capture-policy/screenshots", { body: { enabled } });

// Delete a single document from the corpus for privacy. The gateway
// also removes its attachment children. By default it writes a durable
// tombstone so a re-sync / re-capture can't bring the document back; with
// `keepCopy` only this copy goes and the source may bring it back.
export const deleteDocument = (id, { keepCopy = false } = {}) =>
  request(
    "DELETE",
    `/documents/${encodeURIComponent(id)}${keepCopy ? "?tombstone=0" : ""}`,
  );

// Quick capture ("Tell Omnesis"): one note into the built-in Omnesis Notes
// source. Always mounted on the gateway — capture needs neither an agent
// model nor experimental mode. The body is built by `views/capture.js`.
export const createNote = (body) => request("POST", "/notes", { body });

// Newest-first note history for the Tell Omnesis manager
// (`GET /notes/history`): bounded server pages over a stable
// (`captured_at`, id) order. `day` seeds the first page at that day so a
// Manage-notes link from an old daily document lands on relevant notes.
export const getNotesHistory = ({ limit = NOTES_HISTORY_PAGE_SIZE, cursor, day } = {}) =>
  request("GET", "/notes/history", { query: { limit, cursor, day } });

export const getSharedItems = (id) =>
  request("GET", `/notes/share/${encodeURIComponent(id)}?summary=1`, { cache: "no-store" });
export const enrichSharedItem = (id, index) =>
  request("POST", `/notes/share/${encodeURIComponent(id)}/enrich`, { body: { index, enrich: "full" } });

// Refresh pending entries from a known day, including older loaded history pages.
export const getNotesForDay = (day) => request("GET", "/notes", { query: { day } });

// References backed by one day's combined note document. Dates recognised in
// the text are always available; the gateway gates Brain artifacts.
export const getNotesProvenance = (day, timeZone) =>
  request("GET", "/notes/provenance", { query: { day, timeZone } });

// Amend / remove one original note. The day's generated search document
// rebuilds from the remaining entries (or is dropped when empty).
export const patchNoteEntry = (id, text) =>
  request("PATCH", `/notes/${encodeURIComponent(id)}`, { body: { text } });
export const deleteNoteEntry = (id) =>
  request("DELETE", `/notes/${encodeURIComponent(id)}`);

// Tasks: the bullet-journal view of the user's own tasks and the Brain's
// suggestions. Always mounted (no model or experimental mode needed).
// `date` is the viewer's local day (YYYY-MM-DD) the view is read for. Every
// mutation answers `{ task, receipt: { text, undoSeq } }`; `undoTask(seq)`
// reverts the change a receipt names.
export const listTasks = (view, date, query = {}) =>
  request("GET", "/tasks", { query: { view, date, ...query } });
export const getTask = (id) => request("GET", `/tasks/${encodeURIComponent(id)}`);
// The journal's counts alone — open tasks per view on `date` — for the nav.
export const getTaskCounts = (date) => request("GET", "/tasks/counts", { query: { date } });
export const taskAction = (id, body) =>
  request("POST", `/tasks/${encodeURIComponent(id)}/actions`, { body });
export const undoTask = (seq) => request("POST", "/tasks/undo", { body: { seq } });
// "Chat about this": opens a new, empty conversation about the task and
// answers `{ conversation }`, the conversation's summary. Offered only when
// `/status` advertises `capabilities.taskConversations`.
export const openTaskConversation = (id) =>
  request("POST", `/tasks/${encodeURIComponent(id)}/conversation`, { body: {} });

// Developer annotations (gateway OMNESIS_DEV_MODE). The route 404s when dev
// mode is off; the floating capture button is only shown when /status reports
// `developer`, so this is reached only in developer mode. Reads happen via the
// `omnesis dev-annotations` CLI, so the portal only writes.
export const createDevAnnotation = (body) => request("POST", "/dev/annotations", { body });

export const querySqlite = (sql) => request("POST", "/sql", { body: { sql } });

export const queryDuckdb = (sql) => request("POST", "/analytics/sql", { body: { sql } });

export const getDocumentRefs = (id) => request("GET", `/documents/${encodeURIComponent(id)}/refs`);
export const getDocumentInboundRefs = (id, { limit = 25, cursor } = {}) =>
  request("GET", `/documents/${encodeURIComponent(id)}/refs/inbound`, {
    query: { limit, cursor },
  });
export const getDocumentOutboundRefs = (id, { limit = 25, cursor } = {}) =>
  request("GET", `/documents/${encodeURIComponent(id)}/refs/outbound`, {
    query: { limit, cursor },
  });

/**
 * Resolve source URLs to internal document ids via the gateway's
 * canonicalizer. Mirrors what `omnesis lookup <url>` does on the CLI.
 * Returns `{ matches: Record<url, documentId[]> }` — each input URL is
 * a key and the value is the list of documents whose canonical
 * `metadata.sourceUrl` matches (usually 0 or 1, occasionally more
 * when the same URL is shared by an email + its forwarded copy).
 */
export const lookupDocumentsByUrl = (urls) =>
  request("POST", "/documents/by-url", { body: { urls } });

/**
 * Multi-edge-type subgraph around one document — feeds the portal's
 * graph-debug page (`/portal/debug/graph`) and the document-detail
 * timeline tab. Walks every edge in
 * `document_links`, `near_dup_edges`, and `document_people` regardless
 * of type / role, capped by `depth` (default 10 server-side).
 */
export const getDocumentGraph = (seedIds, depth, fanoutCap) => {
  // The route's path `:id` is always the first seed; extras travel via
  // `?seeds=…` (comma-joined). A single-seed call sends no `seeds=`
  // param and matches the legacy single-seed URL shape exactly.
  const [first, ...rest] = seedIds;
  return request("GET", `/documents/${encodeURIComponent(first)}/graph`, {
    query: {
      ...(rest.length > 0 ? { seeds: rest.join(",") } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(fanoutCap !== undefined ? { fanoutCap } : {}),
    },
  });
};

/** People payload is non-load-bearing: failure → empty list, no throw. */
export const getDocumentPeople = (id) =>
  request("GET", `/documents/${encodeURIComponent(id)}/people`).catch(() => ({ people: [] }));

/** Same defensive shape as getDocumentPeople — empty list on failure. */
export const getDocumentAttachments = (id) =>
  request("GET", `/documents/${encodeURIComponent(id)}/attachments`).catch(() => ({ attachments: [] }));

/**
 * Omnesis-derived dates extracted from a document's text, resolved against its
 * emission date (experimental). Non-load-bearing: failure → empty list, no throw.
 */
export const getDocumentDates = (id) =>
  request("GET", `/documents/${encodeURIComponent(id)}/dates`).catch(() => ({ dates: [] }));

/**
 * The background agent's durable LLM-derived observations about a document
 * (experimental). Non-load-bearing: failure → empty list, no throw.
 */
export const getDocumentAnnotations = (
  id,
  { limit = 20, cursor, includeDependents = false } = {},
) =>
  request("GET", `/documents/${encodeURIComponent(id)}/annotations`, {
    query: { limit, cursor, includeDependents: includeDependents ? "1" : "0" },
  }).catch((error) => {
    // The optional enrichment may be absent on an older gateway, but once a
    // cursor exists a failure is a real load-more error. Preserve it so the
    // paging footer can offer a retry instead of silently truncating history.
    if (cursor) throw error;
    return {
      annotations: [],
      pageInfo: { hasMore: false, limit },
    };
  });

/**
 * The background agent's durable LLM-derived observations about a PERSON
 * (experimental) — the self person's are the user's own "profile". Non-load-
 * bearing: failure → empty list, no throw.
 */
export const getPersonAnnotations = (
  id,
  { limit = 20, cursor, includeDependents = false } = {},
) =>
  request("GET", `/people/${encodeURIComponent(id)}/annotations`, {
    query: { limit, cursor, includeDependents: includeDependents ? "1" : "0" },
  }).catch((error) => {
    if (cursor) throw error;
    return {
      annotations: [],
      pageInfo: { hasMore: false, limit },
    };
  });

export const getAnnotationDependents = (
  store,
  id,
  { limit = 25, cursor } = {},
) =>
  request(
    "GET",
    `/admin/cognition/annotations/${encodeURIComponent(store)}/${encodeURIComponent(id)}/dependents`,
    { query: { limit, cursor } },
  );

/**
 * Near-duplicate edges for one document — feeds the "Similar" section
 * of the graph card. Same defensive shape: failure → empty list, never
 * surfaces as a thrown error since the section is optional.
 */
export const getDocumentNearDupes = (id, { limit = 20, cursor } = {}) =>
  request("GET", `/documents/${encodeURIComponent(id)}/near-dupes`, {
    query: { limit, ...(cursor ? { after: cursor } : {}) },
  }).catch((error) => {
    if (cursor) throw error;
    return {
      edges: [],
      nextCursor: null,
    };
  });

/**
 * Bulk lightweight resolved-people lookup, one round-trip for a list
 * of doc IDs (max 200). Returns { docs: { [docId]: { people, total } } }.
 * Used to render <PeopleBubbles> on document-list views without an
 * N+1 fetch storm. Failures (partial outage, oversized batch) are
 * swallowed into an empty map — the bubbles are a nice-to-have, not
 * load-bearing for the rest of the row.
 *
 * Hand-rolled because it auto-batches at 200 (the server's cap) and
 * swallows per-batch errors.
 */
export async function getDocumentsPeopleBulk(ids) {
  if (!ids || ids.length === 0) return { docs: {} };
  const out = { docs: {} };
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    try {
      const data = await request("POST", "/documents/people-bulk", { body: { ids: batch } });
      Object.assign(out.docs, data.docs ?? {});
    } catch { /* ignore — bubbles are optional */ }
  }
  return out;
}

/**
 * Bulk single-document fetch, one round-trip per 100-id batch (the
 * server caps at 100). Returns `{ docs: { [docId]: doc } }` — missing
 * IDs are simply absent from the map. Caller-decided whether to
 * surface partial failures; we do NOT swallow errors here.
 *
 * Used by PersonDetail to replace what was N parallel /documents/:id
 * round-trips per page.
 */
export async function getDocumentsBulk(ids) {
  if (!ids || ids.length === 0) return { docs: {} };
  const out = { docs: {} };
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const data = await request("POST", "/documents/bulk", { body: { ids: batch } });
    Object.assign(out.docs, data.docs ?? {});
  }
  return out;
}

/** Lightweight linked-document hydration: title + source identity, never body/metadata. */
export async function getDocumentSummariesBulk(ids, signal) {
  if (!ids || ids.length === 0) return { docs: {} };
  const out = { docs: {} };
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const data = await request("POST", "/documents/bulk", { body: { ids: batch, summary: true }, signal });
    Object.assign(out.docs, data.docs ?? {});
  }
  return out;
}

/**
 * People list — the server returns `Page<T>` (`{items, pageInfo}`).
 * Tolerate both shapes during the cutover so the portal works against
 * either, then settle on `items` once the migration is complete.
 */
export async function getPeople(query = "", limit = 100, cursor, sort) {
  const data = await request("GET", "/people", {
    query: {
      limit,
      cursor,
      ...(query ? { q: query } : {}),
      ...(sort ? { sort } : {}),
    },
  });
  return { people: data.items ?? data.people ?? [], pageInfo: data.pageInfo };
}

export const getPerson = (id) => request("GET", `/people/${encodeURIComponent(id)}`);

/**
 * Server returns Page<{ id, roles[] }> — `{ items, pageInfo }` post
 * The cursor is opaque to the client even though the current gateway encodes
 * an offset in it.
 */
export const getPersonDocuments = (id, limit = 20, cursor = null) =>
  request("GET", `/people/${encodeURIComponent(id)}/documents`, {
    query: { limit, ...(cursor ? { cursor: String(cursor) } : {}) },
  });

export const getPeopleStats = () => request("GET", "/people/stats");

// --- Merge rules ---

/** Get merge rules touching a given person (active, both kinds). */
export const getMergeRulesForPerson = (id, query) =>
  request("GET", `/people/${encodeURIComponent(id)}/merge-rules`, { query });

/** List all merge rules with optional filters. resolve=true augments
 *  each rule with `resolvedSideA` / `resolvedSideB` person arrays so
 *  the portal can render clickable links to each side. details=true
 *  also fills `aliases` + `sourceIds` per resolved person — same
 *  rich payload the merge-candidates view consumes. preMerge=true
 *  resolves each side to the row that originally carried the alias
 *  (no merged_into walk), which is the right view for the rules page
 *  — the merge has already happened, so the canonical view collapses
 *  both sides to the same row. */
export function listMergeRules({ active, kind, resolve = false, details = false, preMerge = false } = {}) {
  const query = {};
  if (active !== undefined) query.active = active ? "1" : "0";
  if (kind) query.kind = kind;
  if (resolve) query.resolve = "1";
  if (details) query.details = "1";
  if (preMerge) query.preMerge = "1";
  return request("GET", "/people/merge-rules", { query });
}

/** Group-aware merge audit used by the paginated People > Rules surface. */
export const listMergeRuleGroups = ({ limit = 25, cursor, q, kind } = {}) =>
  request("GET", "/people/merge-rule-groups", {
    query: { limit, cursor, ...(q ? { q } : {}), ...(kind ? { kind } : {}) },
  });

/** Create a user merge rule. Returns { rule, created }. */
export const createMergeRule = ({ sideA, sideB, winnerSide, reason }) =>
  request("POST", "/people/merge-rules", { body: { sideA, sideB, winnerSide, reason } });

/** Permanently delete a merge rule by id. Returns { deleted }. */
export const deleteMergeRule = (id) =>
  request("DELETE", `/people/merge-rules/${encodeURIComponent(id)}`);

/** Undo a whole cluster merge: delete every rule sharing a group id.
 *  Returns { deleted } (rule count). */
export const deleteMergeRuleGroup = (groupId) =>
  request("DELETE", `/people/merge-rules/group/${encodeURIComponent(groupId)}`);

// --- Merge candidates ---

/** List merge candidates. status defaults to "pending". Returns
 *  { items: [...], pageInfo, counts: { pending, accepted, denied } }.
 *  Each candidate carries `resolvedSideA` / `resolvedSideB` for UI. */
export const listMergeCandidates = ({
  status = "pending",
  limit,
  clusterLimit,
  cursor,
  q,
} = {}) =>
  request("GET", "/people/merge-candidates", {
    query: {
      status,
      ...(limit !== undefined ? { limit } : {}),
      ...(clusterLimit !== undefined ? { clusterLimit } : {}),
      cursor,
      ...(q ? { q } : {}),
    },
  });

/** The request and answer behind one merge-judge verdict (its decision card's inspection). */
export const getMergeJudgeDecision = (id) =>
  request("GET", `/people/merge-judge/decisions/${encodeURIComponent(id)}`);

/** Deny a candidate. Idempotent. */
export const denyMergeCandidate = (id) =>
  request("POST", `/people/merge-candidates/${encodeURIComponent(id)}/deny`);

/** Merge a whole cluster: unify the given people via N-1 user rules.
 *  Body { personIds: string[], reason? }. */
export const mergeCluster = (personIds, { reason } = {}) =>
  request("POST", "/people/merge-candidates/merge-cluster", { body: { personIds, reason } });

// --- Catalog + activity (Debug page, Data tab) ---

export const getSqliteCatalog = () => request("GET", "/sqlite/catalog");
export const getSqliteTableInfo = (table) => request("GET", `/sqlite/catalog/${encodeURIComponent(table)}`);
export const getSqliteActivity = (table, days = 14) =>
  request("GET", `/sqlite/activity/${encodeURIComponent(table)}`, { query: { days } });

export const getAnalyticsCatalog = () => request("GET", "/analytics/catalog");
export const getAnalyticsTableInfo = (table) => request("GET", `/analytics/catalog/${encodeURIComponent(table)}`);
export const getAnalyticsActivity = (table, days = 14) =>
  request("GET", `/analytics/activity/${encodeURIComponent(table)}`, { query: { days } });

// --- Debug / metrics ---

/**
 * Pull the in-memory request + writer-queue metrics. Used by the
 * Debug view to render per-(route,caller) p50/p95/p99 plus current
 * writer-worker queue depth + a sparkline. `windowSeconds` selects
 * the trailing window (default 300 = 5 min, max 3600 = 1 h).
 */
export const getMetrics = (windowSeconds = 300) =>
  request("GET", "/admin/metrics", { query: { window: windowSeconds } });

/**
 * Pull the Scheduler snapshot — per-task p50/p95/p99/max execMs,
 * per-runner queue depth/age by priority, and the user-priority SLA
 * tracker (p50/p95/p99/p999, violations, count, budgetMs). Same
 * `windowSeconds` semantics as `getMetrics`.
 */
export const getSchedulerMetrics = (windowSeconds = 300) =>
  request("GET", "/admin/scheduler-metrics", { query: { window: windowSeconds } });

export const getProcessVitals = (windowSeconds = 300) =>
  request("GET", "/admin/process-vitals", { query: { window: windowSeconds } });

/**
 * Pull the BackgroundJobs snapshot — every long-running loop in the
 * gateway with its current state, progress, and last-tick stats. The
 * gateway observes the jobs at most once per 2s however often this is
 * called.
 */
export const getBackgroundJobs = () => request("GET", "/admin/background-jobs");

/**
 * Run the gateway's self-diagnosis — the same report `omnesis doctor`
 * prints, in the same shape (`{ ok, summary, checks }`). The gateway folds
 * the check inputs from in-process state and runs the shared evaluator, so
 * this and the CLI agree by construction. Not free to poll: it walks the
 * config tree in a worker, so the Doctor tab loads it on demand.
 */
export const getDoctorReport = () => request("GET", "/admin/doctor");

// --- Cognition (read-only Brain debug surface) ---
// Every one of these is a GET against the `/admin/brain/*` read surface —
// the Cognition debug tab is strictly read-only, so there is no mutating
// counterpart here (no dismiss/wipe). Stored history remains readable
// when the Brain is enabled in Lab but has no usable model.

export const getCognitionLoops = (query) => request("GET", "/admin/brain/loops", { query });
export const getCognitionPulse = () => request("GET", "/admin/brain/pulse?view=activity");
export const getCognitionLoop = (id, { includeChildren = true } = {}) =>
  request("GET", `/admin/brain/loops/${encodeURIComponent(id)}`, {
    query: includeChildren ? {} : { includeChildren: "0" },
  });
export const getCognitionLoopLedger = (id, query) =>
  request("GET", `/admin/brain/loops/${encodeURIComponent(id)}/ledger`, { query });
export const getCognitionLoopObservations = (id, query) =>
  request("GET", `/admin/brain/loops/${encodeURIComponent(id)}/observations`, { query });
export const getCognitionLoopScheduled = (id, query) =>
  request("GET", `/admin/brain/loops/${encodeURIComponent(id)}/scheduled`, { query });
export const getCognitionRunKinds = () => request("GET", "/admin/brain/run-kinds");
export const getCognitionRuns = (query) => request("GET", "/admin/brain/runs", { query });
export const getCognitionRun = (id) =>
  request("GET", `/admin/brain/runs/${encodeURIComponent(id)}`);
export const getCognitionTranscript = (fileName) =>
  request("GET", `/admin/brain/transcripts/${encodeURIComponent(fileName)}`);
// Observations: what agent runs noted for a morning brief, with the
// decision model's scores and why each one shipped, waits or closed.
// `state` filters to live | held | shipped | dropped, or `open` (live + held).
export const getCognitionObservations = (query) =>
  request("GET", "/admin/brain/observations", { query });
export const getCognitionObservation = (id) =>
  request("GET", `/admin/brain/observations/${encodeURIComponent(id)}`);
// Observations whose noted scores would have earned a same-day push.
export const getCognitionWouldPush = (query) =>
  request("GET", "/admin/brain/observations/would-push", { query });
// One day's sent morning brief (`day` = YYYY-MM-DD; the latest when omitted)
// with its ranked observation items.
export const getCognitionMorningBrief = (day) =>
  request("GET", "/admin/brain/morning-brief", { query: day ? { day } : {} });
// The interest ledger: the owner's reactions as signed examples, whether each
// has its vector, and the suggestion-gate verdicts they fed.
export const getBrainInterest = (query = {}) => request("GET", "/admin/brain/interest", { query });
// One lookup the way a decision gate runs it: the past reactions that
// resemble `text`, or a null result when nothing does.
export const probeBrainInterest = (text) =>
  request("GET", "/admin/brain/interest/lookup", { query: { text } });
export const getCognitionNotes = () => request("GET", "/admin/brain/notes");
export const getKnowledgeNodes = (query) => request("GET", "/admin/brain/knowledge", { query });
export const getKnowledgeNode = (id) => request("GET", `/admin/brain/knowledge/${encodeURIComponent(id)}`, { query: { editing: "1" } });
export const getKnowledgeConnections = (id, query = {}) => request("GET", `/admin/brain/knowledge/${encodeURIComponent(id)}/connections`, { query });
export const getKnowledgeHistory = (id, beforeRevision) => request("GET", `/admin/brain/knowledge/${encodeURIComponent(id)}/history`, { query: { beforeRevision } });
export const getKnowledgeStatus = () => request("GET", "/admin/brain/knowledge/status?view=maintenance");
export const getKnowledgeCoverage = (signal) => request("GET", "/admin/brain/knowledge/status", { signal, cache: "no-store" });
export const getReviewPreview = (signal) => request("GET", "/admin/brain/inspection/review-preview", { signal, cache: "no-store", csrf: true });
export const getChatContext = (timeZone, signal) => request("GET", "/admin/brain/inspection/chat-context", { query: { timeZone }, signal, cache: "no-store", csrf: true });
export const inspectNextChat = (signal) => request("POST", "/admin/brain/inspection/chat-context/next", { signal, cache: "no-store", csrf: true });
export const getAnswerChecks = (id, cursor, signal) => request("GET", `/admin/brain/inspection/${encodeURIComponent(id)}/answer-checks`, { query: { cursor }, signal, cache: "no-store", csrf: true });
export const inspectQuestionIndex = (body, signal) => request("POST", "/admin/brain/inspection/question-index", { body, signal, cache: "no-store", csrf: true });
export const inspectBrainRecord = (id, signal) => request("POST", "/admin/brain/inspection/record-inspection", { body: { id }, signal, cache: "no-store", csrf: true });
export const getCognitionDecisionInput = (id) => request("GET", `/admin/brain/decisions/${encodeURIComponent(id)}`);
export const getKnowledgeDecisionAudit = (query = {}) => request("GET", "/admin/brain/knowledge/decisions", { query });
export const getKnowledgeDecision = (id) => request("GET", `/admin/brain/knowledge/decisions/${encodeURIComponent(id)}`);
export const getKnowledgeBatches = (query = {}) => request("GET", "/admin/brain/knowledge/batches", { query });
export const getKnowledgeBatch = (id) => request("GET", `/admin/brain/knowledge/batches/${encodeURIComponent(id)}`);


// --- Sweeps (the one WRITING surface under /admin/brain) ---
// The gateway ships a set of sweeps and the operator layers their own files
// over them under `<configDir>/sweeps`. Every mutation returns the whole
// resolved list, so the page never has to guess what a save did to the rest
// of the set (a fork changes an origin; a delete can resurrect a system
// sweep). Same feature gate as the rest of the family: 404 unless active.
export const getSweeps = () => request("GET", "/admin/brain/sweeps");
export const saveSweep = (id, body) =>
  request("PUT", `/admin/brain/sweeps/${encodeURIComponent(id)}`, { body });
export const forkSweep = (id) =>
  request("POST", `/admin/brain/sweeps/${encodeURIComponent(id)}/fork`);
export const setSweepEnabled = (id, enabled) =>
  request("POST", `/admin/brain/sweeps/${encodeURIComponent(id)}/enabled`, {
    body: { enabled },
  });
export const deleteSweepFile = (id) =>
  request("DELETE", `/admin/brain/sweeps/${encodeURIComponent(id)}`);
export const getCognitionRetiredLoops = (query) =>
  request("GET", "/admin/brain/retired-loops", { query });
export const getCognitionSpend = (query) => request("GET", "/admin/brain/spend", { query });
// Per-source coverage tallies — how much of each source's corpus the agent
// has reasoned over, per workflow. Reporting only; nothing selects on it.
// The retrospective lane's own state. Split in two because the halves cost
// different amounts: the status is key reads and indexed counts; the backlog is
// a corpus scan the gateway caches and dates. Pass `{ cached: 1 }` to read only
// what it already holds, so displaying the figure never triggers the scan.
export const getCognitionBootstrap = (view = "summary") =>
  request("GET", "/admin/brain/bootstrap", { query: { view } });
export const getCognitionBootstrapInventory = () =>
  request("GET", "/admin/brain/bootstrap", { query: { view: "inventory" } });

/**
 * Today's background-cognition spend against whatever ceiling is set.
 *
 * Tokens and runs only. The Brain reports no figure in currency anywhere: no
 * inference API it talks to exposes a price, so a number in money would be an
 * estimate the gateway cannot verify.
 */
export const getCognitionBudget = () => request("GET", "/admin/brain/budget");

/**
 * The corpus month by month — the picture of how far back the lane has read.
 * A grouped corpus scan, so it is served from a cache: pass `cached=1` to take
 * only what the gateway already holds.
 */
export const getCognitionBootstrapTimeline = (query) =>
  request("GET", "/admin/brain/bootstrap/timeline", { query });

/** Begin the retrospective backfill. Idempotent. */
export const startCognitionBootstrap = () =>
  request("POST", "/admin/brain/bootstrap/start");
export const getCognitionBootstrapBacklog = (query) =>
  request("GET", "/admin/brain/bootstrap/backlog", { query });

export const getCognitionCoverage = (query) =>
  request("GET", "/admin/brain/coverage", { query });
// Per-(day, mechanism, model) spend breakdown. Unlike the /admin/brain
// family this is NOT feature-gated — spend is passive accounting that
// exists even when the Brain is off.
export const getCognitionMechanismSpend = (query) =>
  request("GET", "/admin/cognition/spend", { query });
// Measurement-only calibration report (reliability bins + ECE per artifact
// family). Ungated like the spend breakdown — a pure read over the durable
// stores; nothing recalibrates from it.
export const getCognitionCalibration = (query) =>
  request("GET", "/admin/cognition/calibration", { query });
// The time index the Calendar reads: projections, date mentions and the
// Brain's annotations, ungated.
export const getCalendarWindow = (query, signal) => request("GET", "/temporal/window", { query, signal });
export const getCalendarItem = (id, timeZone) =>
  request("GET", `/temporal/items/${encodeURIComponent(id)}`, {
    query: { timeZone },
  });

// --- Devices & tokens (admin) ---
// Gateway list endpoints return the canonical
// `Page<T>` envelope `{ items, pageInfo }`. Wrappers normalise to
// that shape so view code can always destructure `.items` regardless
// of which endpoint it consumes.

export async function listDevices(signal) {
  const data = await request("GET", "/admin/devices", { signal });
  return { items: data.items ?? data.devices ?? [], pageInfo: data.pageInfo };
}

/**
 * Identity of the current portal session — `{ tokenId, deviceId, deviceName,
 * scopes }`. The devices view uses `deviceId` to pin the "This device" card.
 * `deviceId` is null for sessions not bound to a device.
 */
export const whoami = () => request("GET", "/whoami");

/**
 * A proposed operator identity inferred from a synced account, surfaced when no
 * canonical self exists yet. `{ candidate: { email, sourceId } | null }`.
 */
export const getSelfCandidate = () => request("GET", "/admin/self/candidate");
/** Say who the owner is (`{personId}`, `{email}` or `{phone}`); applied at once. Same shape as patchAdminConfig. */
export async function setSelf(choice) {
  const res = await apiFetch("/admin/self", { method: "PUT", body: JSON.stringify(choice) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, body: data };
}

/**
 * Mint a pairing code for a device of `kind`. The gateway grants the kind's
 * canonical scopes; credentials with a custom grant are minted from the CLI.
 */
/**
 * Mint a pairing code. An integration also carries its name and, from this
 * portal session, the access level it is put on when the code is redeemed.
 */
export const pairDevice = ({ kind, repairDeviceId, name, accessLevelId }) =>
  request("POST", "/admin/devices/pair", {
    body: {
      kind,
      ...(repairDeviceId ? { repairDeviceId } : {}),
      ...(name ? { name } : {}),
      ...(accessLevelId ? { accessLevelId } : {}),
    },
  });

/**
 * The addresses the phone behind a pending pairing code can be given, judged
 * for that phone: `{ platform, addresses, recommendedUrl, awayFromHome }`.
 */
export const getPairAddresses = ({ pairingCode }) =>
  request("POST", "/admin/devices/pair-addresses", { body: { pairingCode } });

/** Build a pairing QR using system trust for configured public HTTPS origins. */
export const buildPairQrPayload = ({ pairingCode, gatewayUrl }) =>
  request("POST", "/admin/devices/pair-qr", {
    body: { pairingCode, gatewayUrl, trustMode: "auto" },
  });

export const revokeDevice = (deviceId, impactFingerprint) => {
  const impactQuery = impactFingerprint
    ? `?impactFingerprint=${encodeURIComponent(impactFingerprint)}`
    : "";
  return request("DELETE", `/admin/devices/${encodeURIComponent(deviceId)}${impactQuery}`).then(
    () => true,
  );
};

/** Review the source history affected by permanently forgetting a device. */
export const getDeviceForgetImpact = (deviceId) =>
  request("GET", `/admin/devices/${encodeURIComponent(deviceId)}/forget-impact`);

/** Forget a device, applying the explicitly reviewed history choice when supplied. */
export const forgetDevice = (deviceId, options = {}) => {
  const query = new URLSearchParams({ forget: "true" });
  if (options.data) query.set("data", options.data);
  if (options.impactFingerprint) query.set("impactFingerprint", options.impactFingerprint);
  return request("DELETE", `/admin/devices/${encodeURIComponent(deviceId)}?${query}`).then(() => true);
};

/** Withdraw one phone's relay consent and invalidate its opaque relay credential. */
export const withdrawRelayPushConsent = (deviceId) =>
  request(
    "DELETE",
    `/admin/devices/${encodeURIComponent(deviceId)}/push-relay-consent`,
  ).then(() => true);

/**
 * The version every commanded device is told to reach — the gateway's own.
 * Fetched once: it only changes when the gateway restarts on a new build.
 */
export const fleetUpdateTarget = () => request("GET", "/admin/fleet/target");

/** Read the latest per-device health-check state and completed reports. */
export const getFleetDoctor = (signal) => request("GET", "/admin/fleet/doctor", { signal });

/**
 * Ask every applicable device, or an explicit subset, to run its local
 * diagnostics. An empty array is meaningful and must not turn into "all".
 */
export const requestFleetDoctor = (deviceIds) =>
  request("POST", "/admin/fleet/doctor", {
    body: deviceIds === undefined ? {} : { deviceIds },
  });

/**
 * Tell devices to update themselves to the gateway's version. Omitting
 * `deviceIds` means every device the plan says is commandable and behind.
 */
export const requestFleetUpdate = (deviceIds) =>
  request("POST", "/admin/fleet/update", { body: deviceIds ? { deviceIds } : {} });

/**
 * Plan or resume the gateway-first fleet update exposed by the release notice.
 * The response may carry a durable operation even when no newer release is
 * currently advertised, which lets the portal recover after the gateway
 * restarts in the middle of the update.
 */
export const getHostFleetUpdate = () =>
  request("GET", "/admin/fleet/host-update", { cache: "no-store", csrf: true });

/** Start only the opaque server plan the operator just reviewed. */
export const startHostFleetUpdate = (planId) =>
  request("POST", "/admin/fleet/host-update", { body: { planId } });

export async function listTokens(deviceId, signal) {
  const data = await request("GET", "/admin/tokens", {
    signal,
    query: deviceId ? { deviceId } : undefined,
  });
  return { items: data.items ?? data.tokens ?? [], pageInfo: data.pageInfo };
}

export const revokeTokenById = (id) =>
  request("DELETE", `/admin/tokens/${encodeURIComponent(id)}`).then(() => true);

// --- Delegated MCP access (Portal owner surface) ---

/** Every connection an agent holds on this gateway, with the access levels they can share. */
export const getAccessOverview = (signal) =>
  request("GET", "/admin/access", { cache: "no-store", signal });

/**
 * One account's filter editor: its devices, and per filterable field the
 * nouns, the picker, whether a filter can use it yet and its counts.
 */
export const getSourceFilterEditor = (sourceId, signal, readinessOnly = false) =>
  request("GET", `/admin/access/source-filters/${encodeURIComponent(sourceId)}${readinessOnly ? "/readiness" : ""}`, { signal, cache: "no-store" });

/** One page of a field's items: `{ field, q?, parentId?, device?, cursor? }`. */
export const getSourceFilterOptions = (sourceId, query, signal) =>
  request("GET", `/admin/access/source-filters/${encodeURIComponent(sourceId)}/options`, { query: { ...query, includeRelatedRefs: "true" }, signal, cache: "no-store" });

/** A typed phone number, email or domain: `{ identifier }` in the gateway's spelling, or the `{ error }` sentence to show. */
export const checkFilterIdentifier = (type, value, signal) =>
  request("POST", "/admin/access/source-filters/identifiers", { body: { type, value }, signal });

/** The labels, folders, chats and people a filter would decide this document by, and the source version that wrote it. */
export const getDocumentFilterDetails = (id, signal) =>
  request("GET", `/admin/documents/${encodeURIComponent(id)}/filter-details`, { signal, cache: "no-store" });

/** Every access level, its agents, and whether each can read this document through Answer and Direct, and why. */
export const getDocumentAccess = (id, signal) =>
  request("GET", `/admin/documents/${encodeURIComponent(id)}/access`, { signal, cache: "no-store" });

export const previewSourceFilter = (sourceId, policy, signal) =>
  request("POST", `/admin/access/source-filters/${encodeURIComponent(sourceId)}/preview`, { body: { policy }, signal });

/** Only the agent access requests waiting for the owner, light enough to read from every page. */
export const getPendingAccessRequests = () =>
  request("GET", "/portal/api/access/pending", { cache: "no-store" });

/**
 * Resolve the short code shown by an MCP client's authorization window: the
 * pending request, and the gateway's `connection` proposal for it — a default
 * name, the most relevant existing connection from the same app, and the
 * choice it recommends.
 */
export const lookupAccessAuthorization = (code) =>
  request("POST", "/portal/api/access/authorizations/lookup", { body: { code } });

/** Load a pending authorization (with its `connection` proposal) by its stable Portal detail URL. */
export const getAccessAuthorization = (approvalId) =>
  request(
    "GET",
    `/portal/api/access/authorizations/${encodeURIComponent(approvalId)}`,
    { cache: "no-store" },
  );

/** Approve or deny one pending OAuth authorization request. */
export const decideAccessAuthorization = (approvalId, body) =>
  request(
    "POST",
    `/portal/api/access/authorizations/${encodeURIComponent(approvalId)}/decision`,
    { body },
  );

/** Finish a browser-owned OAuth request and return its registered callback. */
export const completeAccessAuthorization = (approvalId) =>
  request(
    "POST",
    `/portal/api/access/authorizations/${encodeURIComponent(approvalId)}/complete`,
  );

/** Remove access: a connection is removed as `{ kind: "principal", id }` with every sign-in under it. */
export const revokeAccess = (kind, id) =>
  request("POST", "/portal/api/access/revoke", { body: { kind, id } });

/** Give a connection a new name; its permissions and sign-ins are untouched. */
export const renameAccessPrincipal = (principalId, name) =>
  request("PATCH", `/admin/access/principals/${encodeURIComponent(principalId)}`, {
    body: { name },
  });

/** Save a new access level from chosen rules: `{ name, rules }`. */
export const createAccessLevel = (body) =>
  request("POST", "/admin/access/levels", { body });

/**
 * Rename an access level or change its rules: `{ expectedRevision, name?, rules? }`
 * with at least one of `name` and `rules`. Its connections follow.
 */
export const updateAccessLevel = (levelId, body) =>
  request("PATCH", `/admin/access/levels/${encodeURIComponent(levelId)}`, { body });

/** Delete an access level no connection uses; refused as `level-in-use` otherwise. */
export const deleteAccessLevel = (levelId) =>
  request("DELETE", `/admin/access/levels/${encodeURIComponent(levelId)}`);

/**
 * Move a connection to another access level: `{ levelId, expectedLevelRevision }`
 * for an existing level, checked against the revision the owner was shown and
 * whose permissions replace the connection's, or `{ newLevel: { name } }` for a
 * new level copying the connection's current permissions.
 */
export const moveConnectionLevel = (connectionId, target, expectedGrantRevision) =>
  request("PUT", `/admin/access/connections/${encodeURIComponent(connectionId)}/level`, {
    body: { ...target, expectedGrantRevision },
  });

/** Every connection bound to an agent host, with its agents' levels and each person's default. */
export const getHostIdentity = () =>
  request("GET", "/admin/access/host-identity", { cache: "no-store" });

/**
 * Bind a connection to the agent host that calls through it: `issuer` is the
 * host's address, whose published keys check each call, and `audience` the
 * gateway address the host saved. Changing either removes the agents' levels.
 */
export const bindHostIdentity = (connectionId, issuer, audience) =>
  request("PUT", `/admin/access/connections/${encodeURIComponent(connectionId)}/host-identity`, {
    body: { issuer, audience },
  });

/** Unbind a connection from its agent host, removing every agent level and default on it. */
export const unbindHostIdentity = (connectionId) =>
  request("DELETE", `/admin/access/connections/${encodeURIComponent(connectionId)}/host-identity`);

/** Ask the gateway to fetch the keys an agent host publishes and count the usable ones. */
export const checkHostKeys = (issuer) =>
  request("POST", "/admin/access/host-identity/check", { body: { issuer } });

/** Give every agent of a bound host that no grant names, acting for `person`, an access level. */
export const setHostAgentDefault = (connectionId, person, levelId) =>
  request("PUT", `/admin/access/connections/${encodeURIComponent(connectionId)}/host-agent-default`, {
    body: { person, levelId },
  });

/**
 * Give one agent of a bound host, acting for `person`, an access level, or
 * deny it any access with `levelId: null`, replacing the grant it has.
 */
export const setHostAgentLevel = (connectionId, person, agent, levelId) =>
  request("PUT", `/admin/access/connections/${encodeURIComponent(connectionId)}/host-agents`, {
    body: { person, agent, levelId },
  });

/**
 * Remove one agent's grant or denial. While its person has a default this is
 * refused as `default-would-apply` unless `fallback: "default"` is passed.
 */
export const revokeHostAgent = (grantId, { fallback } = {}) =>
  request("DELETE", `/admin/access/host-agents/${encodeURIComponent(grantId)}`, {
    query: fallback ? { fallback } : undefined,
  });

/** A connection's hook for watch firings, or `{ hook: null }`; 404 while Watches is off. */
export const getConnectionHook = (connectionId) =>
  request("GET", `/admin/access/connections/${encodeURIComponent(connectionId)}/hook`, {
    cache: "no-store",
  });

/**
 * Set a connection's hook at `url`, or move it there. A new hook's answer
 * carries its signing secret, the only time it is shown.
 */
export const setConnectionHook = (connectionId, url) =>
  request("PUT", `/admin/access/connections/${encodeURIComponent(connectionId)}/hook`, {
    body: { url },
  });

/** A new signing secret for a connection's hook, shown once; the old one signs for a day more. */
export const rotateConnectionHookSecret = (connectionId) =>
  request("POST", `/admin/access/connections/${encodeURIComponent(connectionId)}/hook/rotate`);

/** Remove a connection's hook. */
export const removeConnectionHook = (connectionId) =>
  request("DELETE", `/admin/access/connections/${encodeURIComponent(connectionId)}/hook`);

/** Send one signed test firing to a connection's hook and say whether it was accepted. */
export const testConnectionHook = (connectionId) =>
  request("POST", `/admin/access/connections/${encodeURIComponent(connectionId)}/hook/test`);

const watchHookPath = (watchId, suffix = "") =>
  `/admin/watch/watches/${encodeURIComponent(watchId)}/hook${suffix}`;

/**
 * A watch's own hook and the connections that may be allowed to ask about a
 * Claude task's firings: `{ hook, askConnections }`, `hook` null when unset.
 */
export const getWatchHook = (watchId) => request("GET", watchHookPath(watchId), { cache: "no-store" });

/**
 * Set a watch's hook: `{ format: "signed", url }` or
 * `{ format: "claude_task", url, token, askGrantId? }`. A new signed hook's
 * answer carries its signing secret, the only time it is shown; a task's token
 * is never sent back.
 */
export const setWatchHook = (watchId, body) => request("PUT", watchHookPath(watchId), { body });

/** A new signing secret for a watch's signed hook, shown once; the old one signs for a day more. */
export const rotateWatchHookSecret = (watchId) => request("POST", watchHookPath(watchId, "/rotate"));

/** Confirm the Claude task an agent supplied, naming the connection that may ask about its firings. */
export const confirmWatchHook = (watchId, askGrantId) =>
  request("POST", watchHookPath(watchId, "/confirm"), {
    body: askGrantId ? { askGrantId } : {},
  });

/** Remove a watch's hook. */
export const removeWatchHook = (watchId) => request("DELETE", watchHookPath(watchId));

/** Send one test through a watch's hook and say whether it was accepted. */
export const testWatchHook = (watchId) => request("POST", watchHookPath(watchId, "/test"));

const watchInstructionsPath = (watchId, suffix = "") =>
  `/admin/watch/watches/${encodeURIComponent(watchId)}/instructions${suffix}`;

/**
 * What a connection's watch says to do when it fires:
 * `{ instructions, prefer, change }`, `change` the version its agent asked
 * for since, waiting for the owner, or null. 404 for a watch no connection keeps.
 */
export const getWatchInstructions = (watchId) =>
  request("GET", watchInstructionsPath(watchId), { cache: "no-store" });

/**
 * Decide the change that waits: `approve` makes it the watch's instructions,
 * `keep` leaves the current ones. Names the change read, so a newer one is
 * never decided unseen.
 */
// Approving may need the owner's passkey first (428 STEP_UP_REQUIRED, run by
// `apiFetch`); `stepUpAnnounced` when the button already said so.
export const decideWatchInstructions = (watchId, changeId, decision, { stepUpAnnounced = false } = {}) =>
  request("POST", watchInstructionsPath(watchId, "/decide"), { body: { changeId, decision }, stepUpAnnounced });

/** Clear a person's default, so a host agent no grant names gets nothing again. */
export const clearHostAgentDefault = (connectionId, person) =>
  request("DELETE", `/admin/access/connections/${encodeURIComponent(connectionId)}/host-agent-default`, {
    query: { person },
  });

/**
 * Put a device on an access level, whose Answer rule then applies to what it
 * asks over `/answer`, or with `levelId: null` on none. The expected revision
 * refuses the change when the level changed since it was shown.
 */
export const setDeviceAccessLevel = (deviceId, levelId, expectedLevelRevision) =>
  request("PUT", `/admin/access/devices/${encodeURIComponent(deviceId)}/level`, {
    body: expectedLevelRevision === undefined ? { levelId } : { levelId, expectedLevelRevision },
  });

/**
 * Recent items for a source. Returns one of:
 *   { kind: "documents", documents: [...] }   — documents ordered newest-first,
 *     each with the newest files attached to it in `attachments` and how many
 *     there are in `attachmentCount` (both absent on an older gateway, which
 *     lists every file as a document of its own)
 *   { kind: "analytics", table, displayName, columns, columnDefs, rows } —
 *     fallback for pure-structured sources (Screen Time, Notion databases).
 *     `columnDefs` is the AnalyticsCatalogEntry.columns array,
 *     used by the portal DataTable for semantic link rendering.
 *   { kind: "empty" }                          — source has nothing yet
 */
export const getSourceRecent = (sourceId, limit = 25, cursor) =>
  request("GET", `/sources/${encodeURIComponent(sourceId)}/recent`, {
    query: { limit, cursor, attachments: "nested" },
  });

// --- Sources (gateway admin API + sync status) ---

export async function getAdminSources(signal) {
  // The canonical Page<T> shape — { items, pageInfo } — plus `pendingRemovals`,
  // the sources that have been removed but whose data is still being deleted.
  // Those have no `sources` row left to appear in `items`.
  const data = await request("GET", "/admin/sources", { signal, cache: "no-store" });
  return {
    items: data.items ?? data.sources ?? [],
    pageInfo: data.pageInfo,
    pendingRemovals: data.pendingRemovals ?? [],
    internalSources: data.internalSources ?? [],
  };
}
export const getAdminSyncStatus = (signal) => request("GET", "/admin/sync/status", { signal });
export const getOverallStatus = (signal) => request("GET", "/status", { signal });
export const getIndexStats = (signal) => request("GET", "/index/stats", { signal });

/**
 * Trigger a sync. A source one device syncs answers
 * `{ ok, result, deviceId }`; a source every member syncs on its own cursor
 * is triggered on each online member and answers
 * `{ ok, results: [{ deviceId, ok, triggered, skipped, disabled, error? }] }`.
 */
export const triggerSourceSync = (sourceId) =>
  request("POST", `/admin/sources/${encodeURIComponent(sourceId)}/sync`);

/**
 * Membership of a source several devices may contribute to. Both answer
 * `{ source, members }` with the full member list (owner first). A refusal's
 * `code` is one of SOURCE_ALREADY_HOSTED, DEVICE_CANNOT_HOST_TYPE,
 * LAST_MEMBER, DEVICE_NOT_MEMBER, DEVICE_REVOKED.
 */
export const joinSourceMember = (sourceId, deviceId, memberConfig) =>
  request("POST", `/admin/sources/${encodeURIComponent(sourceId)}/members`, {
    body: { deviceId, ...(memberConfig ? { memberConfig } : {}) },
  });

export const updateSourceMemberConfig = (sourceId, deviceId, configOverride) =>
  request(
    "PATCH",
    `/admin/sources/${encodeURIComponent(sourceId)}/members/${encodeURIComponent(deviceId)}`,
    { body: { configOverride } },
  );

/** Adopt the source descriptor's explicit contribution mode for stored data. */
export const enableSourceMultiDeviceMode = (sourceId, multiDeviceMode) =>
  request("PATCH", `/admin/sources/${encodeURIComponent(sourceId)}`, {
    body: { multiDeviceMode },
  });

/**
 * Move a source to another collector: the new host registers it and the old
 * one stops syncing it. Neither side's documents or on-disk credentials are
 * touched, so the new host authenticates for itself if the source needs a
 * sign-in. The exclusive counterpart of a join.
 */
export const moveSourceToDevice = (sourceId, deviceId) =>
  request("PATCH", `/admin/sources/${encodeURIComponent(sourceId)}`, { body: { deviceId } });

export const detachSourceMember = (sourceId, deviceId) =>
  request(
    "DELETE",
    `/admin/sources/${encodeURIComponent(sourceId)}/members/${encodeURIComponent(deviceId)}`,
  );

/** Whether to go on waiting for a device that went quiet: "keep-waiting" or "stop-waiting". */
export const decideSourceWaiting = (sourceId, deviceId, decision) =>
  request(
    "POST",
    `/admin/sources/${encodeURIComponent(sourceId)}/devices/${encodeURIComponent(deviceId)}/waiting`,
    { body: { decision } },
  );

export const getSourceDebug = (sourceId) =>
  request("GET", `/admin/sources/${encodeURIComponent(sourceId)}/debug`);

export const getSourceWatermark = (sourceId) =>
  request("GET", "/admin/watermarks", { query: { sourceId } });

/**
 * Resync a source. `mode` is "in-place" — nothing is deleted, the source is
 * read again and each item updates the record it already has — or
 * "from-scratch", which deletes what the source ingested first. With
 * `deviceId`, only that device is resynced: its own stream on a partitioned
 * source, its cursor on a replicated one (always in place — its records are
 * shared; siblings are untouched either way). Answers
 * `{ ok, mode, scope: "source" | "stream" | "cursor", deviceIds, … }` —
 * `mode` is what was applied, `scope` the slice it applied to, `deviceIds`
 * the devices the sync command reached (empty when none is online; the sync
 * then waits for one). `content` limits an in-place resync to a source's
 * pictures or PDFs, where the source offers it. A refusal's `code` is DEVICE_NOT_MEMBER,
 * RESYNC_NOT_PER_DEVICE (a per-device resync on a source whose mode has no
 * per-device cursor) or RESYNC_PUSH_ONLY.
 */
export async function resyncSource(sourceId, { deviceId, mode, content }) {
  // A portal tab can outlive its gateway. Recheck before posting, including
  // when a filter editor starts a resync without opening the source dialog.
  const { items } = await getAdminSources();
  const source = items.find((row) => row.id === sourceId);
  const memberGone = deviceId !== undefined &&
    (!deviceId || !Array.isArray(source?.members) || !source.members.includes(deviceId));
  if (memberGone || !offeredModes(source, deviceId).includes(mode) ||
    (content && !offeredContents(source, deviceId).some((offer) => offer.content === content)))
    throw new Error(t("sources.resync.unavailable"));
  return request("POST", `/admin/sources/${encodeURIComponent(sourceId)}/resync`, {
    body: { ...(deviceId ? { deviceId } : {}), mode, ...(content ? { content } : {}) },
  });
}

/** Stop a source's resync of only its pictures or PDFs; what it brought stays. */
export const cancelContentPass = (sourceId, content) =>
  request("POST", `/admin/sources/${encodeURIComponent(sourceId)}/content-passes/${encodeURIComponent(content)}/cancel`, { body: {} });

export const removeAdminSource = (sourceId) =>
  request("DELETE", `/admin/sources/${encodeURIComponent(sourceId)}`);

/**
 * Pause / resume sync for a source. Wire field is still `enabled` (legacy
 * name), but user-facing label is "pause"/"resume" — pausing keeps OAuth
 * tokens, cursor, and indexed data intact and just stops the sync timer.
 */
export const pauseSource = (sourceId) =>
  request("PATCH", `/admin/sources/${encodeURIComponent(sourceId)}`, { body: { enabled: false } });

export const resumeSource = (sourceId) =>
  request("PATCH", `/admin/sources/${encodeURIComponent(sourceId)}`, { body: { enabled: true } });

// --- Add Source flow (gateway admin API) ---

/**
 * Union across all online collectors. Each item carries `devices: [{id, name}]`
 * so the Add Source modal can route the selection to the right collector when
 * more than one advertises the same descriptor.
 */
export const getSourceDescriptorsUnion = (signal) => request("GET", "/admin/source-descriptors", { signal });

export const getSourcesSnapshot = (deviceId) =>
  request("GET", "/admin/sources/snapshot", { query: deviceId ? { deviceId } : undefined });

// --- History import: one-time bulk import from a local artifact ---
// Starts the import in the collector; progress streams back over the SSE
// endpoint (`/import-history/events`), consumed via EventSource in the modal.
export const startSourceHistoryImport = (id, values) =>
  request("POST", `/admin/sources/${encodeURIComponent(id)}/import-history`, { body: { values } });

export const cancelSourceHistoryImport = (id, flowId) =>
  request("POST", `/admin/sources/${encodeURIComponent(id)}/import-history/cancel`, {
    query: { flowId },
  });

export const discoverSourceAccounts = (descriptorId, deviceId) =>
  request("POST", "/admin/sources/discover", { body: { descriptorId, deviceId } });

export const validateSourceParam = ({ deviceId, descriptorId, paramName, value }) =>
  request("POST", "/admin/sources/validate-param", { body: { deviceId, descriptorId, paramName, value } });

export const resolveSourceAccount = ({ deviceId, descriptorId, params }) =>
  request("POST", "/admin/sources/resolve-account", { body: { deviceId, descriptorId, params } });

export const addSource = ({ deviceId, descriptorId, accountIds, params, settings }) =>
  request("POST", "/admin/sources/add", {
    body: { deviceId, descriptorId, accountIds, params, ...(settings ? { settings } : {}) },
  });

// --- Config (unified omnesis.json) ---

export const getAdminConfig = () => request("GET", "/admin/config");
export const getTelemetryStatus = () => request("GET", "/admin/telemetry");

/**
 * Returns the raw text body, not JSON — the config view feeds this
 * straight into the JSON editor so it can preserve formatting /
 * comments the gateway might be tolerating.
 */
export const getAdminConfigRaw = async () => {
  const res = await request("GET", "/admin/config/raw", { raw: true });
  return res.text();
};

export const getAdminConfigStatus = () => request("GET", "/admin/config/status");

/**
 * Descriptor tree that drives the structured config form. Generated from
 * `omnesisConfigSchema` server-side, so the form stays in sync with the
 * schema without hand-editing fields. See `@omnesis/config` describe.
 */
export const getAdminConfigSchema = () => request("GET", "/admin/config/schema");

/**
 * Hand-rolled because config edits need the structured `{status, ok,
 * body}` triple even on failure — the editor surfaces the gateway's
 * validation errors inline rather than as a thrown banner.
 */
export async function patchAdminConfig(patch) {
  const res = await apiFetch("/admin/config", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, body: data };
}

/**
 * One source's settings: each setting it and Omnesis declare, with the value
 * in effect, where that value comes from and what changing it does.
 */
export async function getSourceSettings(sourceId) {
  const res = await apiFetch(`/admin/sources/${encodeURIComponent(sourceId)}/settings`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

/**
 * Change some of a source's settings: `{ revision, deviceId?, set?, unset?, resync? }`.
 * Same structured-failure shape as patchAdminConfig, since a refusal (a stale
 * revision, a value the source rejects) is shown rather than thrown.
 */
export async function patchSourceSettings(sourceId, change) {
  const res = await apiFetch(`/admin/sources/${encodeURIComponent(sourceId)}/settings`, {
    method: "PATCH",
    body: JSON.stringify(change),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, body: data };
}

/** Same structured-failure shape as patchAdminConfig. */
export async function putAdminConfig(body) {
  const res = await apiFetch("/admin/config", {
    method: "PUT",
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, body: data };
}

// --- OMNESIS.md (the operator's standing instructions to the agent) ---
// One file in the config dir, edited here or in a terminal editor. `updatedAt`
// is the concurrency token: pass back the one a read handed you and a save
// built on a version someone else has replaced comes back 409 instead of
// quietly winning.
export const getOperatorInstructions = () =>
  request("GET", "/admin/instructions", { cache: "no-store" });

export const saveOperatorInstructions = (content, expectedUpdatedAt) =>
  request("PUT", "/admin/instructions", {
    body: expectedUpdatedAt == null ? { content } : { content, expectedUpdatedAt },
  });

export const deleteOperatorInstructions = (expectedUpdatedAt) =>
  request("DELETE", "/admin/instructions", {
    body: expectedUpdatedAt == null ? {} : { expectedUpdatedAt },
  });

// --- Answer privacy boundary ---

export const getApprovalHook = () => request("GET", "/admin/privacy/approval-hook", { cache: "no-store" });
export const configureApprovalHook = (body) => request("PUT", "/admin/privacy/approval-hook", { body });
export const rotateApprovalHook = () => request("POST", "/admin/privacy/approval-hook/rotate");
export const revokeApprovalHook = () => request("DELETE", "/admin/privacy/approval-hook");

const privacyRequest = (method, path, opts = {}) =>
  request(method, path, { ...opts, cache: "no-store" });

export const getPrivacyPolicyTemplates = () =>
  privacyRequest("GET", "/admin/privacy/policy/templates");

/** Named, reusable V2 privacy-policy families. */
export const listPrivacyPolicies = () => privacyRequest("GET", "/admin/privacy/policies");

export const createPrivacyPolicy = (body) =>
  privacyRequest("POST", "/admin/privacy/policies", { body });

export const getNamedPrivacyPolicy = (familyId) =>
  privacyRequest("GET", `/admin/privacy/policies/${encodeURIComponent(familyId)}`);

export const renameNamedPrivacyPolicy = (familyId, name) =>
  privacyRequest("PATCH", `/admin/privacy/policies/${encodeURIComponent(familyId)}`, {
    body: { name },
  });

export const deleteNamedPrivacyPolicy = (familyId) =>
  privacyRequest("DELETE", `/admin/privacy/policies/${encodeURIComponent(familyId)}`);

export const updateNamedPrivacyPolicy = (familyId, body) =>
  privacyRequest("PATCH", `/admin/privacy/policies/${encodeURIComponent(familyId)}`, { body });

export const getNamedPrivacyPolicyHistory = (familyId, { limit, beforeVersion } = {}) =>
  privacyRequest("GET", `/admin/privacy/policies/${encodeURIComponent(familyId)}/history`, {
    query: { limit, beforeVersion },
  });

export const getNamedPrivacyPolicyVersion = (familyId, version) =>
  privacyRequest(
    "GET",
    `/admin/privacy/policies/${encodeURIComponent(familyId)}/history/${encodeURIComponent(version)}`,
  );

export const restoreNamedPrivacyPolicy = (familyId, version, expectedRevision) =>
  privacyRequest("POST", `/admin/privacy/policies/${encodeURIComponent(familyId)}/restore`, {
    body: { version, expectedRevision },
  });

export const forkPrivacyPolicy = (familyId, body) =>
  privacyRequest("POST", `/admin/privacy/policies/${encodeURIComponent(familyId)}/fork`, { body });

export const getPrivacyReviewerHealth = () =>
  privacyRequest("GET", "/admin/privacy/reviewer-health");

// `totalCount` counts the whole ledger for the requested status, not the page,
// and the pending predicate excludes approvals that have already lapsed — so
// `limit: 1` is the cheapest way to ask "how many decisions are waiting?".
export const listPrivacyApprovals = ({ status = "pending", limit = 100, cursor } = {}) =>
  privacyRequest("GET", "/admin/privacy/approvals", {
    query: { status, limit, cursor },
  });

export const getPrivacyApproval = (approvalId) =>
  privacyRequest("GET", `/admin/privacy/approvals/${encodeURIComponent(approvalId)}`);

export const approvePrivacyApproval = (approvalId) =>
  privacyRequest("POST", `/admin/privacy/approvals/${encodeURIComponent(approvalId)}/approve`);

export const denyPrivacyApproval = (approvalId) =>
  privacyRequest("POST", `/admin/privacy/approvals/${encodeURIComponent(approvalId)}/deny`);

export const listSubscriptionApprovals = ({
  status = "pending",
  limit = 100,
  cursor,
} = {}) =>
  privacyRequest("GET", "/admin/privacy/subscription-approvals", {
    query: { status, limit, cursor },
  });

export const getSubscriptionApproval = (approvalId) =>
  privacyRequest(
    "GET",
    `/admin/privacy/subscription-approvals/${encodeURIComponent(approvalId)}`,
  );

/**
 * Decide a watch request. Approving may need the owner's passkey (428
 * STEP_UP_REQUIRED), which `apiFetch` runs and retries; `stepUpAnnounced`
 * says the button already said so.
 */
export const resolveSubscriptionApproval = (approvalId, decision, confirmTask, { stepUpAnnounced = false } = {}) =>
  privacyRequest(
    "POST",
    `/admin/privacy/subscription-approvals/${encodeURIComponent(approvalId)}/resolve`,
    { body: confirmTask ? { decision, confirmTask } : { decision }, stepUpAnnounced },
  );

/**
 * Approve a watch request. `confirmTask` approves the Claude task its agent
 * supplied in the same decision, naming the connection allowed to ask.
 */
export const approveSubscriptionApproval = (approvalId, confirmTask, options) =>
  resolveSubscriptionApproval(approvalId, "approve", confirmTask, options);

export const denySubscriptionApproval = (approvalId) =>
  resolveSubscriptionApproval(approvalId, "deny");

export const listPrivacySubscriptions = ({
  status = "all",
  limit = 50,
  cursor,
} = {}) =>
  privacyRequest("GET", "/admin/privacy/subscriptions", {
    query: { status, limit, cursor },
  });

export const getPrivacySubscription = (subscriptionId) =>
  privacyRequest(
    "GET",
    `/admin/privacy/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );

export const listPrivacySubscriptionFirings = (
  subscriptionId,
  { limit = 50, cursor } = {},
) =>
  privacyRequest(
    "GET",
    `/admin/privacy/subscriptions/${encodeURIComponent(subscriptionId)}/firings`,
    { query: { limit, cursor } },
  );

export const getPrivacySubscriptionFiring = (subscriptionId, firingId) =>
  privacyRequest(
    "GET",
    `/admin/privacy/subscriptions/${encodeURIComponent(subscriptionId)}`
      + `/firings/${encodeURIComponent(firingId)}`,
  );

// --- Watch V2 (experimental) ---
//
// The runtime that evaluates the watches an operator asks for. A watch here is
// a definition installed in that runtime, not a subscription record: it crosses
// no egress boundary, so there is nothing to approve and nothing to revoke —
// only what it is, what it has said, and whether to keep it.
//
// The whole surface 404s when experimental mode is off, so a caller treats a
// miss as "this install has no such watch" rather than as an error.
const watchV2Request = (method, path, opts = {}) =>
  request(method, path, { ...opts, cache: "no-store" });

export const listWatchV2Watches = () => watchV2Request("GET", "/admin/watch/watches");

// The runtime as a whole: whether it is evaluating, the journal position,
// compiles, the judge and today's delivery allowance.
export const getWatchV2Report = () => watchV2Request("GET", "/admin/watch/report");

// A connected app's watch while it compiles: the transcript so far, and the
// address of its live feed (server-sent events: snapshot, entry, done, beat).
// Both answer 404 where the gateway holds no live transcript for the watch.
export const getWatchV2Compile = (watchId) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}/compile`);
export const watchV2CompileEventsUrl = (watchId) =>
  `/admin/watch/watches/${encodeURIComponent(watchId)}/compile/events`;

// Agents' watch requests that are not a watch yet: compiling, or not compiled.
export const listWatchAgentRequests = () => watchV2Request("GET", "/admin/watch/agents/requests");

// One watch compile and its transcripts, readable without the Brain.
export const getWatchCompile = (runId) =>
  watchV2Request("GET", `/admin/watch/compiles/${encodeURIComponent(runId)}`);
export const getWatchCompileTranscript = (runId, fileName) =>
  watchV2Request(
    "GET",
    `/admin/watch/compiles/${encodeURIComponent(runId)}/transcripts/${encodeURIComponent(fileName)}`,
  );

// What connected agents did with watches (Audit → Watches). Ids, outcomes and
// webhook hosts only.
export const listWatchAgentWebhooks = () => watchV2Request("GET", "/admin/watch/agents/webhooks");
// `watchId` narrows the timeline to one watch on the gateway, paged like the
// whole timeline; the page then echoes `watchId` at its top level. A page
// without the echo is the whole timeline (an older gateway ignores the
// parameter), and the caller narrows the rows itself.
export const listWatchAgentActivity = ({ limit = 50, cursor = null, watchId = null } = {}) =>
  watchV2Request("GET", "/admin/watch/agents/activity", {
    query: { limit, ...(cursor ? { cursor } : {}), ...(watchId ? { watchId } : {}) },
  });

// How many decisions watches wait on the owner for: new watches and changes to
// a watch's instructions. Older gateways answer 404.
export const getWatchPendingDecisions = () => watchV2Request("GET", "/admin/watch/pending-decisions");

// The owner pausing or resuming one watch. Older gateways answer 404.
export const pauseWatchV2Watch = (watchId) =>
  watchV2Request("POST", `/admin/watch/watches/${encodeURIComponent(watchId)}/pause`, { body: {} });
export const resumeWatchV2Watch = (watchId) =>
  watchV2Request("POST", `/admin/watch/watches/${encodeURIComponent(watchId)}/resume`, { body: {} });

export const getWatchV2Watch = (watchId) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}`);

/**
 * What the runtime is holding for this watch, as of one moment.
 *
 * Refresh-on-demand: one call, one consistent snapshot. Nothing streams it, so
 * everything the page renders from a response describes the same instant.
 */
export const getWatchV2WatchState = (watchId) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}/state`);

export const listWatchV2Firings = (watchId, { limit = 50 } = {}) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}/firings`, {
    query: { limit },
  });

// One entry per journal event: the path it took through the watch's graph,
// every node's verdict on the way, and the ledger rows it produced. The join
// between the trace and the firings ledger is done on the gateway, because the
// two are keyed differently and nothing on this side could do it.
// `untouched: "include"` asks for the events the route holds back by default:
// the ones that reached the watch and no node took up.
export const getWatchV2History = (watchId, { limit = 50, untouched } = {}) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}/history`, {
    query: { limit, ...(untouched ? { untouched } : {}) },
  });

// What the judge was asked about this watch, and what it answered — prompt,
// raw reply, verdict and how long the provider took, newest first. Admin-only:
// a prompt quotes the document it is about, which makes these the most
// corpus-bearing thing the watch surface serves.
export const getWatchV2JudgeExchanges = (watchId, { limit = 20 } = {}) =>
  watchV2Request("GET", `/admin/watch/watches/${encodeURIComponent(watchId)}/judge-exchanges`, {
    query: { limit },
  });

// Re-check one watch held because what it reads changed, and resume it if it
// still validates.
export const restampWatchV2Watch = (watchId) =>
  watchV2Request("POST", `/admin/watch/watches/${encodeURIComponent(watchId)}/restamp`);

/** Send a test event through a connected app's watch route now. */
export const testWatchV2Route = (watchId) =>
  watchV2Request("POST", `/admin/watch/watches/${encodeURIComponent(watchId)}/route-test`);

export const deleteWatchV2Watch = (watchId) =>
  watchV2Request("DELETE", `/admin/watch/watches/${encodeURIComponent(watchId)}`);

export const restampWatchV2Watches = () =>
  watchV2Request("POST", "/admin/watch/restamp");

// The Privacy landing feed: every exchange, newest first, across conversations.
export const listPrivacyExchangeFeed = ({ limit = 50, cursor } = {}) =>
  privacyRequest("GET", "/admin/privacy/exchanges", { query: { limit, cursor } });

export const getPrivacyConversation = (conversationId) =>
  privacyRequest("GET", `/admin/privacy/conversations/${encodeURIComponent(conversationId)}`);

export const listPrivacyExchanges = (
  conversationId,
  { limit = 50, cursor, includeAgentTracesTaskId } = {},
) =>
  privacyRequest(
    "GET",
    `/admin/privacy/conversations/${encodeURIComponent(conversationId)}/exchanges`,
    { query: { limit, cursor, includeAgentTracesTaskId } },
  );

// An answer's agent transcript while its turn runs: the transcript so far, and
// the address of its live feed (server-sent events: snapshot, begin, messages,
// done, beat). Both answer 404 where the gateway holds none for the task.
export const getPrivacyLiveAnswer = (taskId) =>
  privacyRequest("GET", `/admin/privacy/answers/${encodeURIComponent(taskId)}/live`);
export const privacyLiveAnswerEventsUrl = (taskId) =>
  `/admin/privacy/answers/${encodeURIComponent(taskId)}/live/events`;

export const listPrivacyAuditEvents = (conversationId, { limit = 50, cursor } = {}) =>
  privacyRequest(
    "GET",
    `/admin/privacy/conversations/${encodeURIComponent(conversationId)}/events`,
    { query: { limit, cursor } },
  );

export const deletePrivacyConversation = (conversationId) =>
  privacyRequest("DELETE", `/admin/privacy/conversations/${encodeURIComponent(conversationId)}`);

// Direct MCP transcript sessions, newest first. The Answer feed above shows
// privacy-reviewed releases; these sessions show raw reads, so the Audit
// view keeps the two visibly distinct.
export const listDirectAuditSessions = ({ limit = 50 } = {}) =>
  privacyRequest("GET", "/admin/privacy/direct/sessions", { query: { limit } });

export const listDirectSessionEvents = (sessionId, { limit = 100 } = {}) =>
  privacyRequest("GET", `/admin/privacy/direct/sessions/${encodeURIComponent(sessionId)}/events`, {
    query: { limit },
  });

export const getDirectAuditEvent = (eventId) =>
  privacyRequest("GET", `/admin/privacy/direct/events/${encodeURIComponent(eventId)}`);

export const deleteDirectAuditSession = (sessionId) =>
  privacyRequest("DELETE", `/admin/privacy/direct/sessions/${encodeURIComponent(sessionId)}`);

// `accountId` is set on re-auth flows (Reauthenticate banner) so the
// provider's authFlow knows which existing account is being re-authed.
/**
 * Every challenge kind this surface can draw.
 *
 * Declared so a provider needing something we cannot render is refused at
 * once, with a message, instead of emitting it and waiting out a timeout.
 * `widget` is included here and not in the terminal client: this is where the
 * renderer registry lives.
 */
export const PORTAL_RENDERS = ["redirect", "code", "qr", "fields", "widget", "wait"];

/**
 * `returns` says what this browser can do with a sign-in that comes back:
 * `localhost` ("here" on the collector's computer, else "paste"), `page` (it
 * can go through the sign-in page) and `skip` (the ways already turned down).
 */
export const startAuthFlow = ({ deviceId, sourceType, params, accountId, credentials, returns }) =>
  request("POST", "/admin/auth-flows", {
    body: {
      deviceId,
      sourceType,
      params,
      accountId,
      credentials,
      renders: PORTAL_RENDERS,
      returns,
    },
  });

/**
 * Deliver a manually pasted authorization code into a running auth flow.
 * The gateway forwards it to the collector; completion still arrives over
 * the flow's SSE events stream. Codes are single-use — a 409 means the
 * flow is no longer awaiting one (already delivered, completed, or
 * cancelled), which callers detect via `err.status` and surface as an
 * informational notice rather than an error.
 */
export const submitAuthFlowCode = (flowId, code, scope) =>
  request("POST", `/admin/auth-flows/${encodeURIComponent(flowId)}/code`, {
    body: scope ? { code, scope } : { code },
  });

/**
 * Deliver a hosted-widget result (`link-widget` AuthType) into a running auth
 * flow. Unlike a code, this endpoint is NOT single-use: a widget may yield
 * several results in one session, so the caller posts each `{ token, metadata }`
 * as it arrives and the flow stays awaiting until the provider resolves it
 * (completion still arrives over the flow's SSE `complete` event). `token` is the opaque widget
 * result token (e.g. a Plaid `public_token`); `metadata` is optional structured
 * context (e.g. the selected institution).
 */
export const submitAuthFlowWidgetResult = (flowId, token, metadata) =>
  request("POST", `/admin/auth-flows/${encodeURIComponent(flowId)}/widget-result`, {
    body: metadata ? { token, metadata } : { token },
  });

/**
 * Answer one typed challenge.
 *
 * The challenge id goes with the answer: a flow may have asked more than once,
 * and an answer sent after the operator went back and changed an earlier one
 * must not resolve the wait it does not belong to.
 */
export const answerAuthChallenge = (flowId, challengeId, answer) =>
  request("POST", `/admin/auth-flows/${encodeURIComponent(flowId)}/answer`, {
    body: { challengeId, answer },
  });

/**
 * Cancel an in-flight auth flow. 404 is treated as success because the
 * flow may have already cleared itself (race with completion).
 * `reason: "denied"` ends it as declined at the provider rather than stopped here.
 */
export async function cancelAuthFlow(flowId, reason) {
  try {
    await request(
      "POST",
      `/admin/auth-flows/${encodeURIComponent(flowId)}/cancel`,
      reason ? { body: { reason } } : undefined,
    );
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  return true;
}

/**
 * After a re-auth OAuth flow writes fresh tokens to disk, ask the
 * collector to re-instantiate every source under (providerType,
 * accountId) so they pick up the new credentials in-memory and flip
 * out of `needs-auth` / `error` without a restart.
 *
 * `deviceId` is omitted when undefined/null because the gateway zod
 * schema rejects an explicit `null` (it's `.optional()`, not
 * `.nullable()`); leaving the field off lets `resolveCollectorDeviceId`
 * pick a sensible default on the server.
 */
export const finalizeReauth = ({ deviceId, providerType, accountId }) =>
  request("POST", "/admin/sources/reauth-finalize", {
    body: {
      ...(deviceId ? { deviceId } : {}),
      providerType,
      accountId,
    },
  });

// --- Provider OAuth credentials (Google, Strava, Notion, Outlook) ---

/**
 * Per-provider credentials status. Returns the providers that declare a
 * credentials spec (i.e. anything with a wizard), whether each is currently
 * configured, and the collector's hostname (used by the CLI for same-host
 * detection — informational in the portal).
 */
export const getCredentialsStatus = (deviceId) =>
  request("GET", "/admin/credentials", { query: deviceId ? { deviceId } : undefined });

export const setProviderCredentials = ({ fileKey, deviceId, fields }) =>
  request("POST", `/admin/credentials/${encodeURIComponent(fileKey)}`, {
    body: { deviceId, fields },
  });

/**
 * Gateway-host model-provider credential status (Anthropic API key,
 * future OpenAI / Mistral). Peer to `getCredentialsStatus` but for
 * credentials the gateway itself consumes — no collector hop, no
 * deviceId.
 */
export const getModelCredentialsStatus = () => request("GET", "/admin/model-credentials");

export const setModelProviderCredentials = ({ fileKey, fields }) =>
  request("POST", `/admin/model-credentials/${encodeURIComponent(fileKey)}`, { body: { fields } });

export const clearModelProviderCredentials = (fileKey) =>
  request("DELETE", `/admin/model-credentials/${encodeURIComponent(fileKey)}`);

// --- Agent config ---

export const getAgentConfig = () => request("GET", "/admin/agent/config");

// The model that would answer right now (current agent assignment, decoupled
// from any conversation's history). Returns a `ModelDisplay`.
export const getAgentModel = () => request("GET", "/agent/model");
/** What one day's brief in the Morning brief conversation was based on. */
export const getConversationBrief = (conversationId, day) =>
  request(
    "GET",
    `/agent/conversations/${encodeURIComponent(conversationId)}/briefs/${encodeURIComponent(day)}`,
  );
/**
 * The owner's thumbs on one item of a sent brief. `body.reaction` is "up",
 * "not_interested", "factual_error" or null to take a reaction back; a
 * thumbs-down may carry a `note`.
 */
export const setBriefItemReaction = (conversationId, day, observationId, body) =>
  request(
    "PUT",
    `/agent/conversations/${encodeURIComponent(conversationId)}/briefs/${encodeURIComponent(day)}/items/${encodeURIComponent(observationId)}/reaction`,
    { body },
  );

// --- Model management ---

export const getModelsOverview = () => request("GET", "/admin/models");
/** The work waiting for each model that enriches the library. */
export const getModelsPending = () => request("GET", "/admin/models/pending");
/** Image search: its state, how much is embedded, and the kept copies by source. */
export const getImageSearch = () => request("GET", "/admin/image-search");
/** Forget what the image model made of every kept copy and embed them all again. */
export const reembedImages = () => request("POST", "/admin/image-search/reembed", { body: {} });
/** Image descriptions: their state, and how many of the kept copies have one. */
export const getImageCaptions = () => request("GET", "/admin/image-captions");
/** Write the description of every kept copy again, or only of those the model could not describe. */
export const redescribeImages = ({ onlyFailed = false } = {}) =>
  request("POST", "/admin/image-captions/redescribe", onlyFailed ? { query: { only: "failed" } } : { body: {} });
/** Delete the small copies kept for one source; its documents stay. Returns `{ deleted }`. */
export const deleteSourcePreviews = (sourceId) =>
  request("DELETE", "/documents/previews", { query: { sourceId } });
export const saveModelBehavior = (role, assignment, values, expectedValues) =>
  request("PATCH", `/admin/models/behavior/${encodeURIComponent(role)}`, {
    body: { assignment, values, expectedValues },
  });
export const getSystemInfo = () => request("GET", "/admin/system-info");
export const installModel = (id) => request("POST", "/admin/models/install", { body: { id } });
export const cancelModelDownload = (id) => request("POST", "/admin/models/cancel-download", { body: { id } });
export const uninstallModel = (id) => request("DELETE", `/admin/models/${encodeURIComponent(id)}`);
export const activateModel = (id, role, capability) =>
  request("POST", "/admin/models/activate", {
    body: capability ? { id, role, capability } : { id, role },
  });
export const doctorModel = (id) => request("GET", `/admin/models/doctor/${encodeURIComponent(id)}`);

// Models recently used for this capability or a similar one, with their
// provider display and how to apply them. Empty entries = hide the section.
export const getRecentModels = (capability) =>
  request("GET", `/admin/models/recent/${encodeURIComponent(capability)}`);

// Rebuild the vector index. `graceful` (default) keeps search live on
// the current model while the new index rebuilds, then atomically flips; `hard`
// is the immediate cutover that stops the old model now and accepts keyword-only
// search until the rebuild finishes.
export const rebuildIndex = (mode = "graceful") =>
  request("POST", "/admin/index/rebuild", { body: { mode } });

// --- Inference backend management ---

export const assignCapability = (role, assignment) =>
  patchAdminConfig({ inference: { assignments: { [role]: assignment } } });

export const removeHttpBackend = (key) =>
  patchAdminConfig({ inference: { backends: { [key]: null } } });

export const probeBackend = (key) =>
  request("POST", `/admin/inference/backends/${encodeURIComponent(key)}/probe`);

/**
 * A confidential backend's enclave evidence: what the gateway verified and
 * the provider's own verification document. `fresh` verifies the enclave
 * again first.
 */
export const getBackendAttestation = (key, { fresh = false } = {}) =>
  request(fresh ? "POST" : "GET", `/admin/inference/backends/${encodeURIComponent(key)}/attestation`);

// Behavioral check that `model` on backend `key` can serve `role` — the
// gateway issues one minimal call for the role (a transcription of a
// one-second clip for the transcriber) and caches the verdict.
export const verifyBackendModel = (key, model, role, force = false) =>
  request("POST", `/admin/inference/backends/${encodeURIComponent(key)}/verify`, {
    body: { model, role, force },
  });

// --- Decision model setup ---
// A backend's decision API is saved and assigned with one PATCH /admin/config
// (see lib/backend-setup.js); these routes check it.

/** Models a saved backend's local decision server lists: `{ok, models, listed, reason?}`. */
export const probeBackendDecisionModels = (key) =>
  request("POST", `/admin/inference/backends/${encodeURIComponent(key)}/decision/probe`);

/**
 * Models a decision server not saved yet lists, for the setup forms:
 * `{url, auth?, apiKey?, protocol?, preset?, backendKey?}` → the same shape as
 * above. `backendKey` sends that saved backend's key when no key is typed. The
 * gateway applies its cloud-inference policy, so an off-host URL is refused
 * unless cloud inference is allowed.
 */
export const probeDecisionEndpoint = ({ url, auth, apiKey, protocol, preset, backendKey }) =>
  request("POST", "/admin/inference/decision/probe", {
    body: {
      url,
      ...(auth ? { auth } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(protocol ? { protocol } : {}),
      ...(preset ? { preset } : {}),
      ...(backendKey ? { backendKey } : {}),
    },
  });

/** One test decision: `{ok, answeredBy?, latencyMs?, status?, reason?}`. */
export const verifyBackendDecision = (key, model) =>
  request("POST", `/admin/inference/backends/${encodeURIComponent(key)}/decision/verify`, { body: { model } });

/** The same test decision, on TypeSafe. */
export const verifyTypeSafeDecision = (model) =>
  request("POST", "/admin/inference/typesafe/verify", { body: { model } });

export const refreshCodexBackend = () =>
  request("POST", "/admin/inference/codex/refresh");

export const getCodexRuntimeUpdate = () =>
  request("GET", "/admin/inference/codex/runtime/update");

export const startCodexRuntimeUpdate = (dryRun = false) =>
  request("POST", "/admin/inference/codex/runtime/update", { body: dryRun ? { dryRun: true } : {} });

export const cancelCodexRuntimeUpdate = () =>
  request("DELETE", "/admin/inference/codex/runtime/update");

export const refreshAnthropicBackend = () =>
  request("POST", "/admin/inference/anthropic/refresh");

export const startCodexLogin = () =>
  request("POST", "/admin/inference/codex/login");

export const getCodexLogin = () =>
  request("GET", "/admin/inference/codex/login");

export const cancelCodexLogin = () =>
  request("DELETE", "/admin/inference/codex/login");

export const removeCodexBackend = () =>
  request("DELETE", "/admin/inference/codex");

export const refreshClaudeCodeBackend = () =>
  request("POST", "/admin/inference/claude-code/refresh");

export const getBrowserNotesAuthorization = (id) => request("GET", `/admin/browser-notes/authorizations/${encodeURIComponent(id)}`);
export const approveBrowserNotesAuthorization = (id) => request("POST", `/admin/browser-notes/authorizations/${encodeURIComponent(id)}/approve`);

export const getBrowserFindAuthorization = (id) => request("GET", `/admin/browser-find/authorizations/${encodeURIComponent(id)}`);
export const approveBrowserFindAuthorization = (id) => request("POST", `/admin/browser-find/authorizations/${encodeURIComponent(id)}/approve`);

export const getKnowledgeLibrary = (query = {}) => request("GET", "/admin/brain/knowledge/library", { query });
export const getKnowledgeLibraryRetirement = (id) => request("GET", `/admin/brain/knowledge/library/${encodeURIComponent(id)}`);

export const getKnowledgeNodeDecisions = (id) => request("GET", `/admin/brain/knowledge/${encodeURIComponent(id)}/decisions`);

export const getKnowledgePendingWork = (query = {}) => request("GET", "/admin/brain/knowledge/pending-work", { query });

// Storage controls share portal authentication, CSRF, and error handling.
export const getStorage = () => request("GET", "/admin/storage", { cache: "no-store" });
export const setStoragePolicy = (policy) => request("PATCH", "/admin/storage/policy", { body: policy });
export const startStorageTrim = (sourceId, before) => request("POST", "/admin/storage/trim/jobs", { body: { sourceId, before } });
export const setStorageRetention = (sourceId, maxAgeDays) => request("PATCH", "/admin/storage/retention", { body: { sourceId, maxAgeDays } });
export const refreshStorage = () => request("POST", "/admin/storage/refresh", { body: {} });
export const getStorageCleanupJobs = () => request("GET", "/admin/storage/cleanup/jobs", { cache: "no-store" });
export const startStorageCleanup = (body) => request("POST", "/admin/storage/cleanup/jobs", { body });
export const cancelStorageCleanup = (id) => request("POST", `/admin/storage/cleanup/jobs/${encodeURIComponent(id)}/cancel`, { body: {} });

// --- Recorded conversations (experimental) ---
// A phone on the table records a conversation and the gateway transcribes it.
// Every route 404s when experimental mode is off.

const recordingPath = (id) => `/recordings/${encodeURIComponent(id)}`;

/** The most recent recordings, newest first: `{ recordings }`. */
export const listRecordings = (limit = 100) => request("GET", "/recordings", { query: { limit } });

/** One recording as the list shows it, with its chunks: `{ recording, chunks }`. */
export const getRecordingChunks = (id) => request("GET", `${recordingPath(id)}/chunks`);

/**
 * A recording's speakers, with how long each spoke and what they said first,
 * and the people present without a turn: `{ speakers, participants }`.
 */
export const getRecordingSpeakers = (id) => request("GET", `${recordingPath(id)}/speakers`);

/**
 * Say who speaker `speaker` is: `{ self: true }`, `{ personId }`, `{ name }`
 * or `{ clear: true }`. Answers the session's speakers after the change.
 */
export const setRecordingSpeaker = (id, speaker, mapping) =>
  request("PUT", `${recordingPath(id)}/speakers/${encodeURIComponent(String(speaker))}`, {
    body: mapping,
  });

/** Add someone present without a turn: `{ personId }` or `{ name }`. Answers `{ participants }`. */
export const addRecordingParticipant = (id, participant) =>
  request("POST", `${recordingPath(id)}/participants`, { body: participant });

/** Remove a participant by its key. Answers `{ participants }`. */
export const removeRecordingParticipant = (id, key) =>
  request("DELETE", `${recordingPath(id)}/participants/${encodeURIComponent(key)}`);

/** Delete a recording with its chunks, any kept audio, and its document. */
export const deleteRecording = (id) => request("DELETE", recordingPath(id));

/** A chunk's kept audio as a Blob; throws with `status` 404 when none is kept. */
export async function getRecordingChunkAudio(id, seq) {
  const res = await request("GET", `${recordingPath(id)}/chunks/${encodeURIComponent(String(seq))}/audio`, {
    raw: true,
  });
  return res.blob();
}

/**
 * Who likely took part in a recording and what it was, from the owner's
 * calendar and names heard in it: `{ suggestions }`. Nothing is applied. With
 * `conversation`, for that conversation of a split all-day recording.
 */
export const getRecordingSuggestions = (id, conversation) =>
  request("GET", `${recordingPath(id)}/suggestions`, {
    ...(conversation === undefined ? {} : { query: { conversation } }),
  });

/** Stop offering one suggestion for a recording. */
export const dismissRecordingSuggestion = (id, key) =>
  request("POST", `${recordingPath(id)}/suggestions/dismiss`, { body: { key } });

/** Give a recording the owner's title; null goes back to the date-based one. Answers its summary. */
export const setRecordingTitle = (id, title) =>
  request("PUT", `${recordingPath(id)}/title`, { body: { title } });

/**
 * The owner's enrolled voices: `{ setting, ready, minSpeechMs, profile, profiles }`. `profile` is
 * the one enrolled here (null until one is); `profiles` every one, by the device that recorded it
 * (`deviceId` null for the one enrolled here).
 */
export const getSelfVoice = () => request("GET", "/recordings/self-voice", { cache: "no-store" });

/** Enrol the owner's voice from a clip of them reading aloud; answers the new status. */
export function enrollSelfVoice(audio, filename = "voice") {
  const form = new FormData();
  form.set("audio", audio, filename);
  return request("PUT", "/recordings/self-voice", { form });
}

/** Delete the owner's voice enrolled here, or the one enrolled on `deviceId`. */
export const deleteSelfVoice = (deviceId) =>
  request("DELETE", "/recordings/self-voice", deviceId ? { query: { device: deviceId } } : {});

/**
 * The voices of other people the owner enrolled:
 * `{ setting, ready, minSpeechMs, voices }`, each voice
 * `{ id, personId, name, enrolledAt, speechMs, current }`.
 */
export const getKnownVoices = () => request("GET", "/recordings/voices", { cache: "no-store" });

/**
 * Enrol someone's voice from a clip of them reading aloud, as `who` —
 * `{ personId }` or `{ name }`; with `voiceId`, enrol that voice again.
 * Answers the voice.
 */
export function enrollKnownVoice(audio, filename, who, voiceId) {
  const form = new FormData();
  form.set("audio", audio, filename || "voice");
  if (who.personId) form.set("personId", who.personId);
  else form.set("name", who.name);
  if (voiceId) form.set("voiceId", voiceId);
  return request("POST", "/recordings/voices", { form });
}

/** Delete one enrolled voice of someone else. */
export const deleteKnownVoice = (id) =>
  request("DELETE", `/recordings/voices/${encodeURIComponent(id)}`);

/**
 * Give conversation `n` of a split all-day recording the owner's title; null
 * goes back to the time-based one. Answers the recording's summary.
 */
export const setRecordingConversationTitle = (id, n, title) =>
  request("PUT", `${recordingPath(id)}/conversations/${encodeURIComponent(String(n))}/title`, {
    body: { title },
  });

/** Owner inspection of records that a filter cannot judge. */
export const getUncheckedFilterRecords = (sourceId, policy, options = {}, signal) =>
  request("POST", `/admin/access/source-filters/${encodeURIComponent(sourceId)}/unchecked`, { body: { policy, ...options }, signal });
