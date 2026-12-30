// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// What waits for the owner's decision, in words and links: the kinds of
// decision, where each is made, and the sentences that say how many wait. Pure,
// so every label and link can be checked without rendering the portal. The
// answer itself comes from `useAttention`.

import { t } from "./i18n.js";
import { formatNumber } from "./locale-format.js";
import { WATCHES_PATH, watchPageHref } from "./watch-paths.js";

export const APPROVALS_PATH = "/portal/approvals";
export const WAITING_DEVICES_PATH = "/portal/settings/devices";
export const WAITING_ACCESS_PATH = "/portal/settings/access";
const WAITING_ANSWERS_PATH = "/portal/audit";

/** The sentence for a waiting topic, or "" while nothing of it waits. */
export function attentionText(topic, count) {
  return count > 0 ? t(`access.attention.${topic}`, { count, number: formatNumber(count) }) : "";
}

/**
 * Where a person goes to answer waiting devices: one sign-in request opens that request, anything
 * else the list.
 *
 * @param {{ cloud: Array<{ requestId: string }>, count: number }} devices
 */
export function waitingDevicesHref(devices) {
  return devices.count === 1 && devices.cloud.length === 1
    ? `${WAITING_DEVICES_PATH}?request=${encodeURIComponent(devices.cloud[0].requestId)}`
    : WAITING_DEVICES_PATH;
}

/**
 * The kinds of decision that wait, each `{ kind, topic, count, label, href }`, the ones that expire
 * soonest first. `href` is the page that decides it: the one item itself when it is known, else the
 * list. A gateway that does not tell a watch's decisions apart counts them all as new watches.
 */
export function waitingKinds(attention) {
  const { devices, access, answers, watches } = attention;
  const watchHref = watches.watchId ? watchPageHref(watches.watchId, "activity") : WATCHES_PATH;
  const taskHref = watches.watchId ? watchPageHref(watches.watchId, "delivery") : WATCHES_PATH;
  const changes = watches.instructionChanges ?? 0;
  const tasks = watches.taskConfirmations ?? 0;
  return [
    { kind: "devices", topic: "devices", count: devices.count, href: waitingDevicesHref(devices) },
    { kind: "access", topic: "access", count: access.count, href: WAITING_ACCESS_PATH },
    { kind: "answers", topic: "answers", count: answers.count, href: WAITING_ANSWERS_PATH },
    { kind: "watches", topic: "watches", count: Math.max(0, watches.count - changes - tasks), href: watchHref },
    { kind: "changes", topic: "watches", count: changes, href: watchHref },
    { kind: "tasks", topic: "watches", count: tasks, href: taskHref },
  ]
    .filter(({ count }) => count > 0)
    .map((item) => ({ ...item, label: t(`access.approvals.kind.${item.kind}`) }));
}

/** Whether some topic could not be read, so an empty list does not mean that nothing waits. */
export function attentionFailed(attention) {
  return Object.values(attention).some(({ failed }) => failed === true);
}

/**
 * Everything that waits as one entry, `{ count, href, text }`, or null while nothing does. One kind
 * is named and opened directly; several are counted together and open the page that lists them.
 *
 * @param {ReturnType<typeof waitingKinds>} kinds
 */
export function waitingSummary(kinds) {
  if (kinds.length === 0) return null;
  const count = kinds.reduce((sum, item) => sum + item.count, 0);
  if (kinds.length > 1) return { count, href: APPROVALS_PATH, text: attentionText("all", count) };
  const [only] = kinds;
  return {
    count,
    href: only.href,
    text: only.kind === "tasks" && count === 1
      ? t("content.watches.approval.pendingTask")
      : attentionText(only.topic, count),
  };
}

/** The label of the mark a Settings tab wears, or "" for none: Devices and Access. */
export function settingsTabAttention(tab, attention) {
  return tab === "devices" || tab === "access" ? attentionText(tab, attention?.[tab]?.count ?? 0) : "";
}
