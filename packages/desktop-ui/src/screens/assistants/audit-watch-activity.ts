// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { callerName } from "./audit-wording.js";
import type { Status } from "../../protocol/shapes.js";
import type { WatchActivity } from "./audit.js";

export interface ActivityText {
  readonly title: string;
  readonly detail: string | undefined;
  readonly status: Status | undefined;
  /** The watch the row opens, while it still exists. */
  readonly watchId: string | undefined;
}

/** What each call did, and what it tried when it did not succeed. */
const calls = new Map<string, readonly [done: string, tried: string]>([
  ["create_watch", ["created a watch", "create a watch"]],
  ["list_watches", ["listed its watches", "list its watches"]],
  ["get_watch", ["read a watch", "read a watch"]],
  ["update_watch", ["changed a watch", "change a watch"]],
  ["delete_watch", ["deleted a watch", "delete a watch"]],
  ["test_watch_route", ["sent a test of a watch’s route", "send a test of a watch’s route"]],
  ["events/list", ["listed the events it can subscribe to", "list the events it can subscribe to"]],
  ["events/subscribe", ["registered a webhook", "register a webhook"]],
  ["events/unsubscribe", ["removed a webhook", "remove a webhook"]],
  ["get_watch_ticket", ["got a delivery ticket for a watch", "get a delivery ticket for a watch"]],
  ["check_watch_firings", ["checked for watch firings", "check for watch firings"]],
]);

const callStatus = new Map<string, Status>([
  ["refused", { kind: "attention", label: "Refused" }],
  ["failed", { kind: "failed", label: "Failed" }],
  ["timed_out", { kind: "failed", label: "Timed out" }],
  ["cancelled", { kind: "off", label: "Canceled" }],
]);

const followUps = new Map([
  ["no_route", "Nothing received it."],
  ["gave_up", "Omnesis could not deliver it."],
  ["unhandled", "No assistant asked about it within 30 minutes."],
  ["session_closed", "The app that receives it was away for 10 minutes."],
  ["polling_stopped", "The app that keeps it stopped checking for firings."],
]);

const quotedName = ({ watch }: WatchActivity): string | undefined => {
  const name = watch?.label || watch?.condition;
  return name ? `“${name}”` : undefined;
};

const join = (...parts: (string | false | undefined)[]): string | undefined =>
  parts.filter(Boolean).join(" · ") || undefined;

function callWords(item: WatchActivity): readonly [done: string, tried: string] | undefined {
  const { method, subject } = item;
  const name = quotedName(item);
  const target = name ?? "a watch";
  const scope = subject?.allWatches ? " for all its watches" : name ? ` for ${name}` : "";
  switch (method) {
    case "create_watch":
      if (subject?.compiling) {
        return ["asked for a watch, which was still being prepared", "create a watch"];
      }
      return name ? [`created a watch: ${name}`, `create a watch: ${name}`] : calls.get(method);
    case "get_watch":
      return [`read ${target}`, `read ${target}`];
    case "update_watch":
      if (subject?.instructionsChange) {
        const change = `change what ${target} does when it fires`;
        return [`asked to ${change}`, `ask to ${change}`];
      }
      if (typeof subject?.paused !== "boolean") return calls.get(method);
      return subject.paused
        ? [`paused ${target}`, `pause ${target}`]
        : [`resumed ${target}`, `resume ${target}`];
    case "events/subscribe":
      return [`registered a webhook${scope}`, `register a webhook${scope}`];
    case "events/unsubscribe":
      return [`removed a webhook${scope}`, `remove a webhook${scope}`];
    default:
      return calls.get(method ?? "");
  }
}

function callText(item: WatchActivity, agent: string): ActivityText {
  const words = callWords(item);
  const { method, outcome, subject, watch, webhookHost } = item;
  // A name the library could not keep as written is recorded only as a digest.
  const unnamed = !method || method.startsWith("sha256:");
  const gone = !!subject?.watchId && !watch && method !== "delete_watch";
  return {
    title: words
      ? `${agent} ${outcome === "ok" ? words[0] : `tried to ${words[1]}`}`
      : unnamed
        ? `${agent} made a watch call`
        : `${agent} called ${method}`,
    detail: join(
      webhookHost ? `Webhook on ${webhookHost}` : undefined,
      gone && "That watch no longer exists.",
    ),
    status: callStatus.get(outcome ?? ""),
    watchId: watch?.watchId,
  };
}

function deliveryText(item: WatchActivity, agent: string): ActivityText {
  const { deliveryKind, channel, status, attempts, lastError, webhookHost } = item;
  const name = quotedName(item);
  const title =
    deliveryKind === "terminated"
      ? `Omnesis told ${agent} its webhook ended`
      : `Omnesis told ${agent} ${name ? `that ${name} fired` : "a watch fired"}`;
  const watchId = item.watch?.watchId;
  const text = (state: Status, detail: string | undefined): ActivityText => ({
    title,
    detail,
    status: state,
    watchId,
  });
  if (channel === "stream") {
    if (status === "delivered") {
      return text({ kind: "ready", label: "Received" }, "By a connected session or a check");
    }
    return status === "abandoned"
      ? text({ kind: "failed", label: "Not delivered" }, "No session or check took it.")
      : text(
          { kind: "working", label: "Waiting" },
          "For a session to connect or the assistant to check",
        );
  }
  const host = webhookHost ? `To ${webhookHost}` : undefined;
  switch (status) {
    case "delivered":
      return text(
        { kind: "ready", label: "Delivered" },
        join(host, (attempts ?? 0) > 1 && `after ${attempts} attempts`),
      );
    case "abandoned":
      return text({ kind: "failed", label: "Not delivered" }, join(host, lastError ?? undefined));
    case "cancelled":
      return text({ kind: "off", label: "Withdrawn" }, host);
    default:
      return text(
        { kind: "working", label: "Sending" },
        join(host, lastError ? `last try: ${lastError}` : undefined),
      );
  }
}

/** One thing that happened with an assistant's watches, as its row says it. */
export function activityText(item: WatchActivity): ActivityText {
  const agent = callerName(item.connection.externalAgent);
  const name = quotedName(item);
  const watchId = item.watch?.watchId;
  switch (item.kind) {
    case "call":
      return callText(item, agent);
    case "decision": {
      const approved = item.decision === "instructions_approved";
      return {
        title: `You ${approved ? "approved new" : "kept the current"} instructions for ${name ?? "a watch"}, which ${agent} asked to change`,
        detail: undefined,
        status: undefined,
        watchId,
      };
    }
    case "outcome":
      return {
        title: name
          ? `Omnesis told you ${name} fired and no assistant handled it`
          : "Omnesis told you no assistant handled a firing",
        detail: followUps.get(item.reason ?? ""),
        status: { kind: "attention", label: "Not handled" },
        watchId,
      };
    case "unsent":
      return {
        title: `${name ?? "A watch"} fired, but nothing could reach ${agent}`,
        detail:
          "It had no webhook and no open session for this watch, and had not checked for firings.",
        status: { kind: "failed", label: "Not sent" },
        watchId,
      };
    case "delivery":
      return deliveryText(item, agent);
    default:
      return {
        title: `${agent} did something with a watch`,
        detail: undefined,
        status: undefined,
        watchId,
      };
  }
}
