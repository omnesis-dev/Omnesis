// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An answer's agent transcript while its turn runs.
 *
 * The exchange carries a transcript only once the turn has ended. Until then
 * the gateway holds the turn's messages in memory and serves them: one read
 * for what there is so far, and a server-sent feed of what changes. The
 * messages have the stored transcript's shape, so the exchange's own
 * transcript view renders them.
 */

import { useEffect, useRef, useState } from "preact/hooks";

import { getPrivacyLiveAnswer, privacyLiveAnswerEventsUrl } from "../../api.js";

const POLL_MS = 2000;

/** The live transcript a document describes, or null when it is over. */
export function liveAnswerFromDocument(document) {
  if (!document || document.state !== "running") return null;
  return {
    provider: typeof document.provider === "string" ? document.provider : null,
    model: typeof document.model === "string" ? document.model : null,
    messages: Array.isArray(document.messages) ? document.messages : [],
    omittedParts: Number.isSafeInteger(document.omittedParts) ? document.omittedParts : 0,
  };
}

/** One change applied: every message from `from` on is replaced by the change's. */
export function applyLiveAnswerMessages(transcript, change) {
  if (!transcript || !Array.isArray(change?.messages)) return transcript;
  const from = Number.isSafeInteger(change.from) && change.from >= 0
    ? Math.min(change.from, transcript.messages.length)
    : transcript.messages.length;
  return {
    ...transcript,
    messages: [...transcript.messages.slice(0, from), ...change.messages],
    omittedParts: Number.isSafeInteger(change.omittedParts)
      ? change.omittedParts
      : transcript.omittedParts,
  };
}

/**
 * Follow the transcript of the answer `taskId` is drafting, while `enabled`.
 *
 * Returns the transcript, or null when the gateway holds none: the turn has
 * not been followed yet, it ended, or the gateway does not serve one.
 * `onEnded` is called once when a transcript that was being followed ends, so
 * the caller can read the exchange, which carries the stored transcript from
 * then on.
 */
export function useLiveAnswerTranscript(taskId, enabled, onEnded) {
  const [transcript, setTranscript] = useState(null);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  useEffect(() => {
    setTranscript(null);
    if (!enabled || !taskId) return undefined;
    let live = true;
    let source = null;
    let timer = null;

    const finish = () => {
      if (!live) return;
      live = false;
      source?.close();
      source = null;
      if (timer) clearTimeout(timer);
      setTranscript(null);
      ended.current?.();
    };

    async function poll() {
      try {
        const next = liveAnswerFromDocument(await getPrivacyLiveAnswer(taskId));
        if (!live) return;
        if (!next) {
          finish();
          return;
        }
        setTranscript(next);
      } catch (err) {
        if (!live) return;
        if (err?.status === 404) {
          finish();
          return;
        }
      }
      timer = setTimeout(poll, POLL_MS);
    }

    function follow() {
      if (typeof EventSource === "undefined") {
        timer = setTimeout(poll, POLL_MS);
        return;
      }
      source = new EventSource(privacyLiveAnswerEventsUrl(taskId), { withCredentials: true });
      const parse = (event) => {
        try { return JSON.parse(event.data); } catch { return null; }
      };
      source.addEventListener("snapshot", (event) => {
        const next = liveAnswerFromDocument(parse(event));
        if (live && next) setTranscript(next);
      });
      source.addEventListener("begin", (event) => {
        const begin = parse(event);
        if (!live || !begin) return;
        setTranscript((current) => current && {
          ...current,
          provider: typeof begin.provider === "string" ? begin.provider : current.provider,
          model: typeof begin.model === "string" ? begin.model : current.model,
        });
      });
      source.addEventListener("messages", (event) => {
        const change = parse(event);
        if (live && change) setTranscript((current) => applyLiveAnswerMessages(current, change));
      });
      source.addEventListener("done", finish);
      source.onerror = () => {
        // A feed the gateway refused or dropped. Its answer cannot be read
        // from here, so the transcript is re-read instead, which says whether
        // the turn is still running.
        if (!live || !source) return;
        source.close();
        source = null;
        poll();
      };
    }

    // The first read says whether there is a transcript to follow at all, so
    // a gateway that holds none is never asked for a feed.
    getPrivacyLiveAnswer(taskId)
      .then((document) => {
        if (!live) return;
        const first = liveAnswerFromDocument(document);
        if (!first) return;
        setTranscript(first);
        follow();
      })
      .catch(() => {});

    return () => {
      live = false;
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, [taskId, enabled]);
  return transcript;
}
