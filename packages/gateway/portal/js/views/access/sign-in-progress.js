// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// What is left to do in an agent whose access was just approved. Approving
// saves a permission; the agent still has to collect it, which its sign-in in
// the access overview shows, and to use it, which that sign-in's last use shows.

import { html } from "htm/preact";
import { useRef, useState } from "preact/hooks";
import { t } from "../../lib/i18n.js";
import { useVisiblePoll } from "../../lib/use-visible-poll.js";
import { timestamp } from "./shared.js";

/** How often the overview is read while an approved agent has yet to use its access. */
export const SIGN_IN_REFRESH_MS = 3_000;
/** Reads that fail one after another before the page stops implying that it will know. */
const LOST_AFTER = 2;

function signIns(overview, connectionId) {
  return (overview.principals ?? [])
    .filter((principal) => !connectionId || principal.id === connectionId)
    .flatMap((principal) => principal.grants ?? [])
    .flatMap((grant) => grant.credentials ?? []);
}

/**
 * The approval to follow: the sign-ins there were before it, among which the
 * agent's is not, and the connection it took over when it did (`replaces`).
 */
export function approvedAgent(overview, replaces = null) {
  return { replaces, known: signIns(overview).map((signIn) => signIn.id) };
}

/** How far an approved agent is, read off the overview: `{ state, usedAt }`. */
export function signInProgress(overview, agent) {
  const active = signIns(overview, agent.replaces).filter((signIn) =>
    !agent.known.includes(signIn.id) && signIn.revokedAt == null && signIn.status === "active");
  if (active.length === 0) return { state: "waiting" };
  const usedAt = Math.max(...active.map((signIn) => signIn.lastUsedAt ?? 0));
  return usedAt > 0 ? { state: "reached", usedAt } : { state: "signed-in" };
}

/**
 * Follows the agent an approval let in while `enabled`, until it has reached
 * the library. `read()` resolves to a fresh overview, or null when it failed.
 */
export function useSignInProgress(read, { enabled }) {
  const [agent, setAgent] = useState(null);
  const [progress, setProgress] = useState(null);
  const followed = useRef(null);
  const failures = useRef(0);

  function follow(next) {
    followed.current = next;
    failures.current = 0;
    setAgent(next);
    setProgress(next ? { state: "waiting" } : null);
  }

  useVisiblePoll(async () => {
    const overview = await read();
    if (followed.current !== agent) return;
    if (overview) {
      failures.current = 0;
      setProgress(signInProgress(overview, agent));
      return;
    }
    failures.current += 1;
    if (failures.current >= LOST_AFTER) {
      setProgress((current) => current?.state === "waiting" ? { state: "unconfirmed" } : current);
    }
  }, SIGN_IN_REFRESH_MS, { enabled: enabled && agent !== null && progress?.state !== "reached" });

  return { progress, follow };
}

function progressCopy(progress) {
  switch (progress.state) {
    case "signed-in":
      return { title: t("access.signIn.connectedTitle"), body: t("access.signIn.signedInBody") };
    case "reached":
      return {
        title: t("access.signIn.connectedTitle"),
        body: t("access.signIn.reachedBody", { time: timestamp(progress.usedAt) }),
      };
    case "unconfirmed":
      return { title: t("access.signIn.unconfirmedTitle"), body: t("access.signIn.unconfirmedBody") };
    default:
      return { title: t("access.signIn.waitingTitle"), body: t("access.signIn.waitingBody") };
  }
}

/** The approved agent's progress, where the Access page puts its notices. */
export function SignInProgress({ progress, noticeRef }) {
  const { title, body } = progressCopy(progress);
  const connected = progress.state === "signed-in" || progress.state === "reached";
  return html`<div
    class=${`access-sign-in${connected ? " is-connected" : ""}`}
    role="status"
    tabindex="-1"
    ref=${noticeRef}
  >
    <strong>${title}</strong>
    <p>${body}</p>
  </div>`;
}
