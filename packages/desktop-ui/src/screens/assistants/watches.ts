// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { agent, type Agent } from "../../library/approvals.js";
import type { App } from "../../app/app.js";
import type { Status } from "../../protocol/shapes.js";
import type { Library } from "../../library/library.js";

const route = z.looseObject({
  kind: z.string(),
  host: z.string().nullish(),
  format: z.string().nullish(),
  suspended: z.boolean().nullish(),
  open: z.boolean().nullish(),
});
export type WatchRoute = z.infer<typeof route>;

const hook = z.looseObject({
  id: z.string(),
  format: z.string(),
  host: z.string(),
  url: z.string(),
  triggerId: z.string().nullish(),
  awaitingOwner: z.boolean().nullish(),
  askGrantId: z.string().nullish(),
  suspended: z.boolean().nullish(),
  lastDeliveryAt: z.number().nullish(),
  lastError: z.string().nullish(),
});
export type WatchHook = z.infer<typeof hook>;

const watch = z.looseObject({
  id: z.string(),
  name: z.string(),
  label: z.string().nullish(),
  status: z.string(),
  stoppedCause: z.string().nullish(),
  pausedBy: z.string().nullish(),
  awaitingTaskConfirmation: z.boolean().nullish(),
  instructionsChange: z.looseObject({ id: z.string() }).nullish(),
  addedAt: z.union([z.string(), z.number()]).nullish(),
  disclosure: z
    .looseObject({
      status: z.string().nullish(),
      integrationName: z.string().nullish(),
      externalAgent: agent.nullish(),
      condition: z.string().nullish(),
      interpretation: z.string().nullish(),
      instruction: z.string().nullish(),
    })
    .nullish(),
});
const watchItem = watch.extend({
  request: z.string().nullish(),
  firings: z.number().default(0),
  delivery: z.string().nullish(),
});
export type WatchItem = z.infer<typeof watchItem>;

const dsl = z.looseObject({
  watch: z.looseObject({
    nl_query: z.string().nullish(),
    delivery: z.looseObject({ kind: z.string(), label: z.string().nullish() }).nullish(),
  }),
});
const watchDetail = watch.extend({
  dsl: dsl.nullish(),
  delivery: z
    .looseObject({ route: route.nullish(), hook: hook.nullish(), grantId: z.string().nullish() })
    .nullish(),
  /** What changed under a watch that stopped because what it reads did. */
  drift: z
    .looseObject({
      validates: z.boolean().nullish(),
      changedEntries: z
        .array(z.looseObject({ name: z.string().nullish(), label: z.string().nullish() }))
        .nullish(),
    })
    .nullish(),
});
export interface WatchDetail extends z.infer<typeof watchDetail> {
  readonly request: string | undefined;
  /** What a match does: tells the owner, wakes an assistant, or nothing. */
  readonly reaction: string | undefined;
}

const firing = z.looseObject({
  seq: z.number(),
  firedAt: z.string(),
  noticedAt: z.string().nullish(),
  forced: z.boolean().nullish(),
  documents: z
    .array(z.looseObject({ id: z.string(), title: z.string().nullish(), sourceId: z.string() }))
    .default([]),
  delivery: z
    .looseObject({
      kind: z.string().nullish(),
      delivered: z.number().nullish(),
      error: z.string().nullish(),
      received: z
        .looseObject({
          state: z.string(),
          receivedAt: z.number().nullish(),
          askedAt: z.number().nullish(),
          gaveUpAt: z.number().nullish(),
        })
        .nullish(),
    })
    .nullish(),
});
export type WatchFiring = z.infer<typeof firing>;

const ROOT = "/admin/watch/watches";
export const watchPath = (id: string): string => `${ROOT}/${pathPart(id)}`;

export const readWatches = ({ api }: Library): Promise<WatchItem[]> =>
  api
    .json("GET", ROOT, z.looseObject({ watches: z.array(watchItem) }))
    .then(({ watches }) => watches);

export const readWatch = ({ api }: Library, id: string): Promise<WatchDetail> =>
  api.json("GET", watchPath(id), z.looseObject({ watch: watchDetail })).then(({ watch: found }) => {
    const written = found.dsl?.watch;
    return {
      ...found,
      label: found.label ?? written?.delivery?.label,
      request: written?.nl_query ?? undefined,
      reaction: written?.delivery?.kind,
    };
  });

export const readFirings = ({ api }: Library, id: string, limit: number): Promise<WatchFiring[]> =>
  api
    .json(
      "GET",
      `${watchPath(id)}/firings?limit=${limit}`,
      z.looseObject({ firings: z.array(firing) }),
    )
    .then(({ firings }) => firings);

/** The watch's own destination, and the connections that may ask about its matches. */
export const readHook = ({ api }: Library, id: string) =>
  api.json(
    "GET",
    `${watchPath(id)}/hook`,
    z.looseObject({
      hook: hook.nullish(),
      askConnections: z.array(z.looseObject({ grantId: z.string(), name: z.string() })).default([]),
    }),
  );

type AnyWatch = z.infer<typeof watch>;

export const watchTitle = ({ label, name }: AnyWatch): string => label?.trim() || name;

/** The assistant that keeps a watch; none keeps one that only notifies the owner. */
export const keeperOf = ({ disclosure }: AnyWatch): Agent | undefined =>
  disclosure?.externalAgent ??
  (disclosure?.integrationName ? { displayName: disclosure.integrationName } : undefined);

/** Whether the library lets this application pause a watch, and says who paused one. */
const pausesHere = ({ library }: App): boolean => library.approvals.features.has("watchOwnerPause");

/** A watch somebody paused can go on; one that Omnesis stopped has to be repaired first. */
export const offersPause = (app: App, { status, pausedBy }: AnyWatch): boolean =>
  pausesHere(app) && (status === "active" || (status === "paused" && !!pausedBy));

/** Whether Omnesis itself stopped it. */
export const isStopped = (app: App, { status, pausedBy }: AnyWatch): boolean =>
  pausesHere(app) && status === "paused" && !pausedBy;

/** Whether it stopped because what it reads changed, rather than because checking it failed. */
export const isDrifted = (app: App, watch: AnyWatch): boolean =>
  isStopped(app, watch) && watch.stoppedCause === "drifted";

/** What changed under a watch, in the library's own sentences, each said once. */
export const driftSentences = ({ drift }: WatchDetail): string[] => [
  ...new Set(
    // A library that names nothing sends a technical label instead of a sentence.
    drift?.changedEntries?.flatMap(({ name, label }) => (name !== undefined && label ? label : [])),
  ),
];

export function watchStatus(app: App, item: AnyWatch): Status | undefined {
  const keeper = keeperOf(item)?.displayName ?? "its assistant";
  if (item.awaitingTaskConfirmation || item.instructionsChange || isDrifted(app, item)) {
    return { kind: "attention", label: "Needs you" };
  }
  if (item.status === "active") return undefined;
  if (item.status === "paused") {
    if (isStopped(app, item)) return { kind: "failed", label: "Stopped" };
    if (item.pausedBy === "owner") return { kind: "paused", label: "Paused by you" };
    return { kind: "paused", label: item.pausedBy ? `Paused by ${keeper}` : "Paused" };
  }
  if (item.status === "retired") return { kind: "off", label: "Finished" };
  return { kind: "working", label: "Being prepared" };
}

/** One sentence that says where a watch's matches go. */
export function routeText(value: WatchRoute | null | undefined, app: string): string {
  const host = value?.host ?? "its address";
  const to =
    value?.kind === "watch_hook"
      ? value.format === "claude_task"
        ? "Matches go to this watch’s Claude task"
        : `Matches go to this watch’s webhook at ${host}`
      : value?.kind === "webhook"
        ? `Matches go to the webhook at ${host}`
        : `Matches go to the connection’s webhook at ${host}`;
  switch (value?.kind) {
    case "watch_hook":
    case "webhook":
    case "hook":
      return value.suspended
        ? `${to}. It is suspended after a day of failed deliveries.`
        : `${to}.`;
    case "stream":
      return value.open
        ? `Matches go to ${app}, which is connected now.`
        : `Matches go to ${app}. It is not connected now, so they wait until it is.`;
    case "poll":
      return `Matches wait until ${app} next checks for them.`;
    default:
      return `Nothing receives this watch’s matches: ${app} has not checked for them lately. Omnesis tells you each time it fires.`;
  }
}

export function firingStatus(app: App, item: WatchFiring, name: string): Status | undefined {
  const { delivery } = item;
  const at = (time: number | null | undefined): string =>
    time ? ` at ${app.formats.time(time)}` : "";
  if (item.forced) return { kind: "info", label: "Test" };
  if (!delivery) return { kind: "off", label: "Recorded only" };
  const { received } = delivery;
  switch (received?.state) {
    case "sending":
      return { kind: "working", label: `Waiting for ${name}` };
    case "delivered":
      return { kind: "ready", label: `Received by ${name}${at(received.receivedAt)}` };
    case "handled":
      return { kind: "ready", label: `${name} asked Omnesis about it${at(received.askedAt)}` };
    case "gave_up":
      return { kind: "failed", label: `Gave up${at(received.gaveUpAt)}` };
    case "no_route":
      return { kind: "failed", label: "Nothing received it" };
  }
  if (delivery.error) return { kind: "failed", label: "Not delivered" };
  if (!delivery.delivered) return { kind: "off", label: "Not delivered" };
  return delivery.kind === "omnesis-notify"
    ? { kind: "ready", label: "Notified you" }
    : { kind: "ready", label: `Sent to ${name}` };
}
