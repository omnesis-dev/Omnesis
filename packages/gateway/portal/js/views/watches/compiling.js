// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A connected app's watch while it compiles: the watch's own page, before it
 * is a watch. It says what was asked, who asked, and shows the compiler at
 * work as it happens, then turns into the watch's ordinary page — waiting for
 * the owner's approval, or running — the moment the compile ends, without a
 * reload.
 *
 * The transcript is read from the gateway's live feed where it serves one
 * (`capabilities.watchCompileTranscript` on `/status`). A gateway without it,
 * or one that no longer holds the transcript, still opens this page: the
 * compiling state is shown from the request alone, and the page re-reads the
 * watch until it settles.
 */

import { html } from "htm/preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import {
  getStatus,
  getWatchV2Compile,
  getWatchV2Watch,
  listWatchAgentRequests,
  watchV2CompileEventsUrl,
} from "../../api.js";
import { t } from "../../lib/i18n.js";
import {
  CallerMark,
  ExternalAgentGlyph,
  externalAgentConnectionName,
  externalAgentNarrativeName,
} from "../audit/shared.js";
import {
  errorMessage,
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  formatPrivacyTimeOfDay,
  privacyCollection,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";
import { WatchBreadcrumbs } from "./breadcrumbs.js";
import { installedWatchDocument, watchInstant } from "./vocabulary.js";
import { WatchInstructionsVersion, watchInstructionsSaySomething } from "./watch-instructions.js";

/** How often the page re-reads a compile it cannot follow live. */
const POLL_MS = 3_000;

/**
 * How many transcript entries the page keeps, as the gateway does: the first
 * (the request) and the newest after it.
 */
export const MAX_COMPILE_ENTRIES = 400;

/**
 * The compiling (or just refused) watch a detail read returned, or null for
 * any other answer. Only a gateway that serves compiling watches answers this
 * way; every other watch is an installed one.
 */
export function compilingWatchDocument(payload) {
  const watch = typeof payload?.id === "string" ? payload : payload?.watch;
  if (typeof watch?.id !== "string" || watch.id.length === 0) return null;
  if (watch.status === "compiling") return watch;
  if (watch.status === "refused" && watch.compile) return watch;
  return null;
}

/**
 * A compiling request from the Watches list, in the shape of a compiling
 * watch. An older gateway names the request but cannot read it back as a
 * watch, so this is all its page has.
 */
export function compilingRequestAsWatch(request) {
  return {
    id: request.watchId ?? request.id,
    requestId: request.id,
    status: "compiling",
    name: request.label || request.condition,
    label: request.label ?? null,
    condition: request.condition,
    externalAgent: request.externalAgent ?? null,
    addedAt: request.startedAt,
    compile: null,
  };
}

/** The compiling request a page address names, by its watch id or its request id; null when none. */
export async function findCompilingRequest(id) {
  const payload = await listWatchAgentRequests();
  const requests = privacyCollection(payload, "requests") ?? [];
  const request = requests.find((entry) => entry?.status === "compiling" && (entry.watchId === id || entry.id === id));
  return request ? compilingRequestAsWatch(request) : null;
}

/**
 * The transcript with one entry put in place: a growing reply is re-sent
 * under the same `seq` with longer text, so an entry replaces the one with its
 * sequence rather than being appended twice. Past `MAX_COMPILE_ENTRIES` the
 * oldest entries after the first are dropped, as the gateway drops them.
 */
export function upsertCompileEntry(entries, entry) {
  if (!Number.isFinite(entry?.seq)) return entries;
  const index = entries.findIndex((existing) => existing.seq === entry.seq);
  if (index >= 0) {
    const next = [...entries];
    next[index] = entry;
    return next;
  }
  const next = [...entries, entry];
  if (next.length > 1 && next[next.length - 2].seq > entry.seq) next.sort((a, b) => a.seq - b.seq);
  return next.length > MAX_COMPILE_ENTRIES
    ? [next[0], ...next.slice(next.length - MAX_COMPILE_ENTRIES + 1)]
    : next;
}

/**
 * The backend and model that run a compile ("backend/model"), as a compile
 * document, a stored compile or its transcript names it; null when it names
 * none, as an older gateway's never does.
 */
export function compileModel(value) {
  return typeof value?.model === "string" && value.model.trim().length > 0 ? value.model.trim() : null;
}

/**
 * How many requests wait ahead of this one for a compile slot, while it
 * waits; null once its compile runs, and from a gateway that runs every
 * compile at once.
 */
export function compileQueuedAhead(value) {
  return Number.isInteger(value?.queuedAhead) && value.queuedAhead >= 0 ? value.queuedAhead : null;
}

/**
 * Follows one watch's compile: its transcript and whether it has ended.
 *
 * `live` is the gateway's live feed; a feed that cannot be opened (too many
 * streams, a dropped connection) falls back to re-reading the transcript.
 * `unavailable` means the gateway holds no transcript for this watch; the
 * caller then watches for the end another way.
 */
export function useCompileTranscript(watchId, enabled) {
  const [state, setState] = useState({ mode: enabled ? "connecting" : "unavailable", entries: [], truncated: false, done: null, model: null, queuedAhead: null });
  useEffect(() => {
    if (!enabled || !watchId) {
      setState({ mode: "unavailable", entries: [], truncated: false, done: null, model: null, queuedAhead: null });
      return undefined;
    }
    let live = true;
    let source = null;
    let timer = null;
    setState({ mode: "connecting", entries: [], truncated: false, done: null, model: null, queuedAhead: null });

    const fromDocument = (document) => ({
      entries: Array.isArray(document?.entries) ? [...document.entries].sort((a, b) => a.seq - b.seq) : [],
      truncated: document?.truncated === true,
      done: document?.state === "done"
        ? { outcome: document.outcome ?? null, watchStatus: document.watchStatus ?? null }
        : null,
      model: compileModel(document),
      queuedAhead: compileQueuedAhead(document),
    });

    async function poll() {
      try {
        const document = await getWatchV2Compile(watchId);
        if (!live) return;
        const read = fromDocument(document);
        setState({ mode: "polling", ...read });
        if (!read.done) timer = setTimeout(poll, POLL_MS);
      } catch (err) {
        if (!live) return;
        if (err?.status === 404) setState((current) => ({ ...current, mode: "unavailable" }));
        else timer = setTimeout(poll, POLL_MS);
      }
    }

    function follow() {
      if (typeof EventSource === "undefined") {
        poll();
        return;
      }
      source = new EventSource(watchV2CompileEventsUrl(watchId), { withCredentials: true });
      const parse = (event) => {
        try { return JSON.parse(event.data); } catch { return null; }
      };
      source.addEventListener("snapshot", (event) => {
        const document = parse(event);
        if (live && document) setState({ mode: "live", ...fromDocument(document) });
      });
      source.addEventListener("entry", (event) => {
        const entry = parse(event);
        if (!live || !entry) return;
        setState((current) => {
          const entries = upsertCompileEntry(current.entries, entry);
          // An entry that grew the transcript yet left it no longer dropped one.
          const dropped = entries.length === current.entries.length
            && !current.entries.some((existing) => existing.seq === entry.seq);
          return { ...current, mode: "live", entries, truncated: current.truncated || dropped };
        });
      });
      // The request's place in the queue for a compile slot; null once its
      // compile has started.
      source.addEventListener("queue", (event) => {
        const queue = parse(event);
        if (!live || !queue) return;
        const queuedAhead = compileQueuedAhead(queue);
        setState((current) => ({ ...current, queuedAhead }));
        // The model is known once the compile starts; the feed does not
        // repeat it, so it is read once from the document then.
        if (queuedAhead === null) {
          getWatchV2Compile(watchId)
            .then((document) => {
              const model = compileModel(document);
              if (live && model) setState((current) => ({ ...current, model }));
            })
            .catch(() => {});
        }
      });
      source.addEventListener("done", (event) => {
        const done = parse(event) ?? {};
        source?.close();
        source = null;
        if (live) setState((current) => ({ ...current, done: { outcome: done.outcome ?? null, watchStatus: done.watchStatus ?? null } }));
      });
      source.onerror = () => {
        // A feed the gateway refused (404, too many streams) or dropped. Its
        // answer cannot be read from here, so the transcript is re-read
        // instead, which says which of those it was.
        if (!live || !source) return;
        source.close();
        source = null;
        poll();
      };
    }

    // The first read says whether there is a transcript to follow at all, so
    // a gateway that holds none is never asked for a feed.
    getWatchV2Compile(watchId)
      .then((document) => {
        if (!live) return;
        const read = fromDocument(document);
        setState({ mode: read.done ? "polling" : "connecting", ...read });
        if (!read.done) follow();
      })
      .catch((err) => {
        if (!live) return;
        if (err?.status === 404) setState((current) => ({ ...current, mode: "unavailable" }));
        else follow();
      });

    return () => {
      live = false;
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, [watchId, enabled]);
  return state;
}

/** Whether `/status` says this gateway serves a compile's live transcript. */
export function supportsCompileTranscript(capabilities) {
  const capability = capabilities?.watchCompileTranscript;
  return Boolean(capability) && (capability.max ?? 1) >= 1 && (capability.min ?? 1) <= 1;
}

function useCompileTranscriptCapability() {
  const [supported, setSupported] = useState(null);
  useEffect(() => {
    let live = true;
    getStatus()
      .then((status) => { if (live) setSupported(supportsCompileTranscript(status?.capabilities)); })
      .catch(() => { if (live) setSupported(false); });
    return () => { live = false; };
  }, []);
  return supported;
}

/** What one transcript entry is, in a word, for the line's label. */
function entryKindLabel(kind) {
  switch (kind) {
    case "request": return t("content.watches.compiling.kindRequest");
    case "feedback": return t("content.watches.compiling.kindFeedback");
    case "reply": return t("content.watches.compiling.kindReply");
    case "thinking": return t("content.watches.compiling.kindThinking");
    case "tool_call": return t("content.watches.compiling.kindToolCall");
    case "tool_result": return t("content.watches.compiling.kindToolResult");
    case "error": return t("content.watches.compiling.kindError");
    default: return null;
  }
}

/**
 * The compiler's transcript, newest at the bottom. It follows new entries as
 * they arrive while the reader is at the bottom, and stays put once they
 * scroll up to read something.
 */
export function CompileTranscript({ entries, truncated = false, running = false }) {
  const list = useRef(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const element = list.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [entries]);
  const onScroll = () => {
    const element = list.current;
    if (!element) return;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  };
  return html`<div class="watch-compile-transcript" ref=${list} onScroll=${onScroll}
      role="log" aria-live="polite" aria-relevant="additions" aria-label=${t("content.watches.compiling.transcriptLabel")}>
    ${truncated ? html`<p class="watch-compile-truncated">${t("content.watches.compiling.truncated")}</p>` : null}
    <ol>
      ${entries.map((entry) => html`<li key=${entry.seq} class=${`watch-compile-entry is-${entry.kind ?? "other"}`}>
        <span class="watch-compile-entry-head">
          <span class="watch-compile-entry-kind">${entryKindLabel(entry.kind) ?? entry.type}</span>
          ${Number.isFinite(entry.at)
            ? html`<time datetime=${privacyDateTimeAttribute(entry.at)}>${formatPrivacyTimeOfDay(entry.at)}</time>`
            : null}
        </span>
        <span class="watch-compile-entry-text">${entry.text}</span>
      </li>`)}
    </ol>
    ${running ? html`<p class="watch-compile-working"><span class="watch-compile-pulse" aria-hidden="true"></span>${t("content.watches.compiling.working")}</p>` : null}
  </div>`;
}

/** What a compiling watch is called: its label, else the request as asked. */
function compilingWatchTitle(watch) {
  return watch.label || watch.condition || watch.name;
}

/** The compiling page itself, for a watch that has not settled. */
export function CompilingWatchView({ watch, transcript = null, transcriptAvailable = true }) {
  const caller = { externalAgent: watch.externalAgent ?? {} };
  const agent = externalAgentConnectionName(caller) ?? externalAgentNarrativeName(caller);
  const refused = watch.status === "refused";
  const title = compilingWatchTitle(watch);
  const addedAt = watchInstant(watch.addedAt)
    ?? (Number.isFinite(watch.addedAt) ? watch.addedAt : null)
    ?? (Number.isFinite(watch.compile?.startedAt) ? watch.compile.startedAt : null);
  const instructions = { instructions: watch.instructions ?? null, prefer: watch.prefer ?? null };
  const entries = transcript?.entries ?? [];
  // The title already says the request when it has no label; the section
  // says only what the title does not.
  const conditionBeyondTitle = Boolean(watch.condition) && watch.condition !== title;
  const hasInstructions = watchInstructionsSaySomething(instructions);
  const askedMore = conditionBeyondTitle || Boolean(watch.purpose) || hasInstructions;
  return html`<div class="privacy-conversation-detail privacy-subscription-detail watch-compiling">
    <header class="privacy-detail-header watch-detail-header">
      <div>
        <h1>${title}</h1>
        <div class="watch-detail-meta">
          <span class="watch-detail-caller"><${CallerMark} caller=${caller} size=${14}
            fallback=${html`<${ExternalAgentGlyph} />`} />${t("content.watches.compiling.askedBy", { agent })}</span>
          ${addedAt !== null
            ? html`<span title=${formatPrivacyDate(addedAt)}>${t("content.watches.installed.added", { ago: formatPrivacyRelativeDate(addedAt) })}</span>`
            : null}
          ${transcript?.model
            ? html`<span class="watch-compile-model">${t(transcript.done || refused ? "content.watches.compile.compiledBy" : "content.watches.compile.compilingWith", { model: transcript.model })}</span>`
            : null}
        </div>
      </div>
      <div class="watch-detail-controls">
        <span class=${`watch-detail-status ${refused ? "warning" : "is-compiling"}`} role="status">
          <span class="watch-setting-dot" aria-hidden="true"></span>
          ${refused ? t("content.watches.compiling.refused") : t("content.watches.compiling.status")}
        </span>
      </div>
    </header>
    ${refused && watch.refusedReason
      ? html`<div class="privacy-banner warning" role="alert">${watch.refusedReason}</div>`
      : null}
    ${askedMore
      ? html`<section class="watch-compiling-part" aria-labelledby="watch-compiling-asked">
          <h2 id="watch-compiling-asked">${t("content.watches.compiling.askedHeading")}</h2>
          ${conditionBeyondTitle ? html`<p class="watch-compiling-request">${watch.condition}</p>` : null}
          ${watch.purpose ? html`<p class="watch-compiling-note">${t("content.watches.compiling.purpose", { purpose: watch.purpose })}</p>` : null}
          ${hasInstructions
            ? html`<div class="watch-compiling-instructions">
                <h3>${t("watches.settings.instructions")}</h3>
                <${WatchInstructionsVersion} version=${instructions} />
              </div>`
            : null}
        </section>`
      : null}
    <section class="watch-compiling-part" aria-labelledby="watch-compiling-transcript">
      <h2 id="watch-compiling-transcript">${refused
        ? t("content.watches.compiling.transcriptHeadingRefused")
        : t("content.watches.compiling.transcriptHeading")}</h2>
      ${!transcriptAvailable || transcript?.mode === "unavailable"
        ? html`<p class="watch-compiling-note">${refused
            ? t("content.watches.compiling.noTranscriptRefused")
            : t("content.watches.compiling.noTranscript")}</p>`
        : entries.length === 0
          ? html`<p class="watch-compile-working"><span class="watch-compile-pulse" aria-hidden="true"></span>${transcript?.queuedAhead === null || transcript?.queuedAhead === undefined
              ? t("content.watches.compiling.starting")
              : transcript.queuedAhead === 0
                ? t("content.watches.compiling.queuedNext")
                : t("content.watches.compiling.queuedAhead", { count: transcript.queuedAhead })}</p>`
          : html`<${CompileTranscript} entries=${entries} truncated=${transcript.truncated}
              running=${!refused && !transcript.done} />`}
    </section>
  </div>`;
}

/**
 * The compiling page, kept current: it follows the transcript, and once the
 * compile ends it reads the watch again and hands it to `onSettled`, which
 * draws the watch's ordinary page in its place. A gateway without a live
 * transcript is re-read every few seconds instead. `onGone` is called when
 * the request ended without a watch this page can open.
 */
export function CompilingWatchRoute({ watch: initial, onSettled, onGone }) {
  const [watch, setWatch] = useState(initial);
  const [error, setError] = useState(null);
  const supported = useCompileTranscriptCapability();
  // A request an older gateway names by its request id only is never a watch
  // this page can read; it is followed through the list of requests.
  const readable = initial.requestId === undefined || initial.id !== initial.requestId;
  // The transcript is followed whatever the watch's status: a compile that
  // ends refused keeps the transcript it showed, and a refused watch opened
  // later reads the one the gateway still holds.
  const transcript = useCompileTranscript(watch.id, supported === true && readable);
  const settling = useRef(false);

  useEffect(() => setWatch(initial), [initial]);

  async function reread() {
    if (readable) {
      try {
        const payload = await getWatchV2Watch(watch.id);
        const installed = installedWatchDocument(payload);
        if (installed) return onSettled(installed);
        const compiling = compilingWatchDocument(payload);
        if (compiling) {
          setWatch(compiling);
          return compiling.status === "compiling" ? null : undefined;
        }
      } catch (err) {
        if (err?.status !== 404) {
          setError(errorMessage(err));
          return null;
        }
      }
    }
    const request = await findCompilingRequest(watch.id).catch(() => null);
    if (request) return null;
    return onGone();
  }

  // The live feed says when the compile ended; the watch is read once then.
  useEffect(() => {
    if (!transcript.done || settling.current) return;
    settling.current = true;
    reread().finally(() => { settling.current = false; });
  }, [transcript.done]);

  // Without a live transcript, nothing announces the end: the watch is re-read
  // until it is no longer compiling.
  // A feed that ended while the watch still read as compiling is followed the
  // same way, so the page never stops short of the settled watch.
  const followByPolling = supported !== null
    && watch.status === "compiling"
    && (supported === false || !readable || transcript.mode === "unavailable" || transcript.done !== null);
  useEffect(() => {
    if (!followByPolling) return undefined;
    let live = true;
    let timer = null;
    const tick = async () => {
      const result = await reread().catch(() => null);
      if (live && result === null) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [followByPolling, watch.id]);

  return html`<div class="privacy-view">
    <${WatchBreadcrumbs} trail=${[{ label: compilingWatchTitle(watch) }]} />
    ${error ? html`<div class="privacy-banner error" role="alert">${error}</div>` : null}
    <${CompilingWatchView} watch=${watch} transcript=${transcript}
      transcriptAvailable=${supported !== false && readable} />
  </div>`;
}
