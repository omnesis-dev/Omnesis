// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The conversations whose answer is being written. An answer goes on after its
// page closed, so the conversation stays marked in the list until the gateway
// says that its answer ended.

import { useEffect, useRef, useState } from "preact/hooks";
import { useVisiblePoll } from "./use-visible-poll.js";

const CHECK_MS = 3_000;

let working = new Set();
const listeners = new Set();

export function workingConversations() {
  return working;
}

/** The open conversation says whether its answer is being written. */
export function setConversationWorking(id, isWorking) {
  if (!id || isWorking === working.has(id)) return;
  const next = new Set(working);
  if (isWorking) next.add(id);
  else next.delete(id);
  working = next;
  for (const listener of listeners) listener(working);
}

/**
 * Asks the gateway about each marked conversation that is not on screen, and
 * takes the mark off those whose answer ended. `read` answers like `fetch`.
 * Answers whether any mark was taken off.
 */
export async function checkWorkingConversations(read, openId) {
  let ended = false;
  for (const id of [...working].filter((candidate) => candidate !== openId())) {
    let busy;
    try {
      const response = await read(`/agent/sessions/${encodeURIComponent(id)}/controls`);
      // A conversation the gateway let go of has no answer under way.
      if (response.ok) busy = (await response.json())?.busy === true;
      else busy = response.status >= 500;
    } catch {
      busy = true;
    }
    if (busy || id === openId()) continue;
    setConversationWorking(id, false);
    ended = true;
  }
  return ended;
}

/** The marked conversations, checked while any of them is not on screen. */
export function useWorkingConversations({ read, openId, onEnded }) {
  const [ids, setIds] = useState(working);
  useEffect(() => {
    listeners.add(setIds);
    setIds(working);
    return () => listeners.delete(setIds);
  }, []);
  const openRef = useRef(openId);
  openRef.current = openId;
  const checkingRef = useRef(false);
  const left = [...ids].some((id) => id !== openId);
  useVisiblePoll(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      if (await checkWorkingConversations(read, () => openRef.current)) onEnded();
    } finally {
      checkingRef.current = false;
    }
  }, CHECK_MS, { enabled: left });
  return ids;
}
