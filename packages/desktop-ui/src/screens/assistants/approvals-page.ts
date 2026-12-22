// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon, iconOf, nameOf } from "./agents.js";
import { ConnectionRequestScreen } from "./connection-request.js";
import { deviceIcon, DeviceRequestScreen, JoinRequestScreen } from "./device-request.js";
import { HeldAnswerScreen } from "./held-answer.js";
import { expiry, sentence } from "./shared.js";
import { WatchChangeScreen, WatchRequestScreen } from "./watch-request.js";
import type { App } from "../../app/app.js";
import type { Waiting } from "../../library/approvals.js";

/** The page that decides a request. */
export function requestScreen(app: App, item: Waiting): Screen {
  switch (item.kind) {
    case "connection":
      return new ConnectionRequestScreen(app, item);
    case "answer":
      return new HeldAnswerScreen(app, item);
    case "device":
      return new DeviceRequestScreen(app, item);
    case "join":
      return new JoinRequestScreen(app, item);
    case "watchRequest":
      return new WatchRequestScreen(app, item);
    case "watchChange":
      return new WatchChangeScreen(app, item);
  }
}

export const openRequest = (app: App, item: Waiting): void =>
  app.nav.push(requestScreen(app, item));

/** The names the macOS application gives the same rows. */
function rowName({ kind, request }: Waiting): string {
  switch (kind) {
    case "connection":
      return `approval-connection-${request.id}`;
    case "answer":
      return `approval-answer-${request.id}`;
    case "watchRequest":
      return `approval-watch-request-${request.id}`;
    case "watchChange":
      return `approval-watch-change-${request.watchId}`;
    case "device":
      return `approval-device-${request.requestId}`;
    case "join":
      return `tailscale-join-${request.id}`;
  }
}

function requestRow(app: App, item: Waiting): UiNode {
  const row = (options: Omit<Parameters<typeof ui.row>[0], "name" | "onActivate">): UiNode =>
    ui.row({
      name: rowName(item),
      status: { kind: "attention", label: "Needs you" },
      onActivate: () => openRequest(app, item),
      ...options,
    });
  const left = item.expiresAt === undefined ? undefined : expiry(item.expiresAt);
  switch (item.kind) {
    case "connection":
      return row({
        title: `${item.request.clientName} wants to connect`,
        subtitle: left && sentence(left),
        icon: agentIcon(app, item.request.clientName),
      });
    case "answer":
      return row({
        title: `${nameOf(item.request.externalAgent)} wants an answer`,
        subtitle: `Asked ${app.formats.relative(item.request.createdAt)} · ${left}`,
        icon: iconOf(app, item.request.externalAgent),
      });
    case "watchRequest":
      return row({
        title: `${nameOf(item.request.integration)} wants a watch`,
        subtitle: `${item.request.interpretedCondition.summary} · ${left}`,
        maxLines: 2,
        icon: iconOf(app, item.request.integration),
      });
    case "watchChange":
      return row({
        title: `Change “${item.request.name}”?`,
        subtitle: "Its assistant asked to change what it does when it fires",
        icon: { symbol: "watch" },
      });
    case "device":
      return row({
        title: `${item.request.name} wants to use your library`,
        subtitle: left && sentence(left),
        icon: deviceIcon(item.request),
      });
    case "join":
      return row({
        title: `${item.request.name} wants to collect for your library`,
        subtitle: left && sentence(left),
        icon: { symbol: "computer" },
      });
  }
}

export type RequestsAbout = "assistants" | "devices" | "all";
/** A page that lists requests itself, so that the strip above it does not repeat them. */
export interface ShowsRequests {
  readonly showsRequests: RequestsAbout;
}

export function isAbout({ kind }: Waiting, about: RequestsAbout | undefined): boolean {
  if (about === undefined || about === "all") return about === "all";
  return (kind === "device" || kind === "join") === (about === "devices");
}

/** The rows of one page's requests, or nothing while none waits. */
export function waitingGroup(app: App, about: RequestsAbout): Children {
  const { approvals } = app.library;
  const items = approvals.waiting.filter((item) => isAbout(item, about));
  if (items.length === 0) return undefined;
  return ui.group(
    { name: `waiting-${about}`, title: "Waiting for you" },
    items.map((item) => requestRow(app, item)),
  );
}

/** Everything that waits for the owner, wherever it came from. */
export class ApprovalsScreen extends Screen implements ShowsRequests {
  readonly showsRequests = "all";

  constructor(private readonly app: App) {
    super();
    this.own(app.library.approvals.subscribe(() => this.changed()));
    this.every(20_000, () => Promise.resolve(this.changed()));
  }

  render(): UiNode {
    const { app } = this;
    const { approvals } = app.library;
    return ui.page(
      { name: "approvals", title: "Waiting for you" },
      approvals.failed &&
        ui.statusCard({
          name: "approvals-failure",
          kind: "failed",
          title: "Some requests could not be checked. Omnesis keeps trying.",
        }),
      waitingGroup(app, "all") ||
        (!approvals.failed &&
          ui.empty({
            name: "approvals-none",
            title: "Nothing waits for you",
            message: "Requests from assistants and new devices show here as soon as they arrive.",
            symbol: "check",
          })),
    );
  }
}
