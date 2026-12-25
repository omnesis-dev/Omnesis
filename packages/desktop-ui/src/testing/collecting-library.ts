// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readyState, StubLibrary } from "./library-stub.js";
import type { LifecycleState } from "../app/lifecycle.js";

type Row = Record<string, unknown>;

/** This computer and another one that collect for the library. */
export const HERE = "computer-here";
export const THERE = "computer-there";

export const collectingState: LifecycleState = {
  ...readyState,
  installationId: "installation-1",
  connection: { ...readyState.connection!, collectorDeviceId: HERE },
};

/** A library kept on another computer, which this one adds to. */
export const joinedState: LifecycleState = {
  ...collectingState,
  mode: "joined",
  homeName: "Studio",
};

export const computer = (id: string, name: string, more: Row = {}): Row => ({
  id,
  name,
  kind: "collector",
  online: true,
  pairedAt: 1,
  capabilities: { sourceSettings: true },
  ...more,
});

export const source = (type: string, more: Row = {}): Row => ({
  id: `${type}:${String(more.accountId ?? "local")}`,
  type,
  accountId: "local",
  enabled: true,
  deviceId: HERE,
  multiDeviceMode: "exclusive",
  resyncModes: ["in-place", "from-scratch"],
  ...more,
});

export const kind = (id: string, name: string, more: Row = {}): Row => ({
  id,
  name,
  description: `Items from ${name}`,
  devices: [{ id: HERE, name: "Desk" }],
  ...more,
});

/** Answers for the sources, devices and kinds of source a test puts in it. */
export class CollectingLibrary extends StubLibrary {
  sources: Row[] = [];
  removing: Row[] = [];
  devices: Row[] = [computer(HERE, "Desk")];
  kinds: Row[] = [];
  health: Row[] = [];

  constructor() {
    super();
    this.on("GET", "/admin/sources", () => ({
      items: this.sources,
      pendingRemovals: this.removing,
    }));
    this.on("GET", "/admin/devices", () => ({ items: this.devices }));
    this.on("GET", "/admin/source-descriptors", () => ({ items: this.kinds }));
    this.on("GET", "/admin/sources/descriptors", () => ({ items: this.kinds }));
    this.on("GET", "/admin/sync/status", () => ({ items: this.health }));
    this.on("GET", "/admin/access", { principals: [{}] });
  }
}
