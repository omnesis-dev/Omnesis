// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { ConnectDeviceScreen, reconnectScreen } from "./connect.js";
import { leavingImpact, type LeavingImpact } from "./history.js";
import {
  DeviceIcons,
  isRemoved,
  kindTitle,
  listedDevices,
  needsReconnecting,
  thisDevice,
} from "./kinds.js";
import { openReconnect } from "./reconnect.js";
import { farewells, LeavingDeviceScreen, type Farewell } from "./remove.js";
import { RenameDeviceScreen } from "./rename.js";
import { DeviceScreen } from "./device-screen.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";
import type { MenuItem, Status } from "../../protocol/shapes.js";

const REFRESH_MS = 10_000;

/** The phones and computers that use the library. */
export class DevicesScreen extends DeviceScreen {
  readonly #icons: DeviceIcons;
  /** What is being done to each device now. */
  readonly #working = new Map<string, string>();
  #failure: string | undefined;

  constructor(app: App) {
    super(app);
    this.#icons = this.adopt(new DeviceIcons(app));
    this.every(REFRESH_MS, () => app.library.refresh());
    this.own(app.runtime.on("focus", (focused) => focused && void app.library.refresh()));
  }

  render(): UiNode {
    const app = this.app;
    const { devices, failure } = app.library;
    const listed = devices && listedDevices(app, devices);
    return ui.page(
      {
        name: "devices",
        title: "Devices",
        subtitle: "Phones and computers that use your library.",
        width: "wide",
        actions: listed && !this.#alone(listed) && this.#connect(),
      },
      this.waiting(),
      this.#failure !== undefined &&
        ui.statusCard({
          name: "devices-failure",
          kind: "failed",
          title: this.#failure,
          onClose: () => {
            this.#failure = undefined;
            this.changed();
          },
        }),
      failure !== undefined &&
        ui.statusCard({
          name: "devices-unreachable",
          kind: "off",
          title: "Can’t reach your library right now",
          message: "Omnesis keeps trying and updates this page when it’s back.",
        }),
      listed
        ? this.#list(listed, devices.filter(isRemoved))
        : failure === undefined && ui.skeleton({ shape: "rows", count: 3 }),
    );
  }

  get #asked(): boolean {
    return this.app.library.approvals.waiting.some(
      ({ kind }) => kind === "device" || kind === "join",
    );
  }

  /** Nothing but this computer uses the library yet. */
  #alone(listed: readonly DeviceRow[]): boolean {
    const here = thisDevice(this.app);
    return listed.every((device) => device.id === here && !needsReconnecting(device));
  }

  #connect(): UiNode {
    return ui.button({
      name: "devices-connect",
      title: "Connect a Device",
      symbol: "add",
      style: "suggested",
      onActivate: () => this.app.nav.push(new ConnectDeviceScreen(this.app)),
    });
  }

  #list(listed: readonly DeviceRow[], removed: readonly DeviceRow[]): Children {
    return [
      this.#alone(listed) &&
        ui.empty(
          {
            name: "devices-none",
            symbol: "devices",
            title: "Use your library everywhere",
            message:
              "Connect your phone or another computer to ask, search and add notes from there.",
          },
          this.#connect(),
        ),
      listed.length > 0 &&
        ui.group(
          // Under the requests that wait, the list needs a name of its own.
          { title: this.#asked ? "Your devices" : undefined },
          listed.map((device) => this.#row(device)),
        ),
      removed.length > 0 &&
        ui.group(
          {
            title: "Removed",
            description: "Removed devices can no longer reach your library.",
          },
          removed.map((device) =>
            ui.row({
              key: device.id,
              name: `device-removed-${device.id}`,
              title: device.name,
              subtitle: kindTitle(device.kind),
              icon: this.#icons.device(device),
              status: this.#progress(device),
              busy: this.#working.has(device.id),
              menu: [{ id: "forget", title: "Forget…", symbol: "delete", destructive: true }],
              onMenu: () => this.app.run(this.#forget(device)),
            }),
          ),
        ),
    ];
  }

  #row(listed: DeviceRow): UiNode {
    const app = this.app;
    // This application talks to the library right now, whatever its last report says.
    const inUse = listed.id === app.library.api.connection.deviceId;
    const device = inUse ? { ...listed, online: true } : listed;
    const here = device.id === thisDevice(app);
    const kind = here ? app.words.ThisComputer : kindTitle(device.kind);
    const reconnects = needsReconnecting(device);
    const seen =
      device.online === true || device.lastSeenAt == null
        ? undefined
        : `last seen ${app.formats.relative(new Date(device.lastSeenAt).toISOString())}`;
    const menu: (MenuItem | false)[] = [
      { id: "rename", title: "Rename…", symbol: "edit" },
      !here &&
        device.kind !== "portal" && {
          id: "reconnect",
          title: "Reconnect…",
          symbol: "connection",
        },
      !here && {
        id: "remove",
        title: "Remove…",
        symbol: "delete",
        destructive: true,
        sectionStart: true,
      },
    ];
    return ui.row({
      // A control keeps the name it was made with, and this one carries the device's.
      key: `${device.id} ${device.name}`,
      name: `device-row-${device.name}`,
      title: device.name,
      subtitle: reconnects
        ? "Reconnect it to keep its sources updating"
        : [kind, seen].filter(Boolean).join(" · "),
      icon: this.#icons.device(device),
      status: this.#progress(device) ?? status(device),
      busy: this.#working.has(device.id),
      menu: menu.filter((item): item is MenuItem => item !== false),
      onMenu: (choice) => this.#choose(device, choice),
      trailing:
        reconnects &&
        ui.button({
          name: `device-reconnect-${device.id}`,
          title: "Reconnect",
          style: "suggested",
          onActivate: () => openReconnect(app, device),
        }),
    });
  }

  #progress(device: DeviceRow): Status | undefined {
    const label = this.#working.get(device.id);
    return label === undefined ? undefined : { kind: "working", label };
  }

  #choose(device: DeviceRow, choice: string): void {
    const app = this.app;
    switch (choice) {
      case "rename":
        return app.nav.present(new RenameDeviceScreen(app, device));
      case "reconnect":
        return app.nav.push(reconnectScreen(app, device));
      case "remove":
        return app.run(this.#remove(device));
    }
  }

  /** Whether a confirmation is all that is left to ask. One that collected gets a page of its own. */
  async #collectsNothing(device: DeviceRow, farewell: Farewell): Promise<boolean> {
    const review = await this.#impact(device, farewell);
    if (this.disposed || review === undefined) return false;
    if (!review || review.sources.length === 0) return true;
    this.app.nav.push(new LeavingDeviceScreen(this.app, device, farewell, review));
    return false;
  }

  async #remove(device: DeviceRow): Promise<void> {
    if (!(await this.#collectsNothing(device, "remove"))) return;
    const agreed = await this.app.nav.confirm({
      name: "device-remove",
      title: `Remove ${device.name}?`,
      message:
        "It stops reaching your library right away. What it already added stays in your library.",
      action: "Remove",
      destructive: true,
    });
    // One that lost its access already has only its place in the list left to lose.
    const how = device.revokedAt == null ? "" : "?forget=true";
    if (agreed) await this.#delete(device, how, "Removing…", "removed");
  }

  /** What goes with a device, or undefined when the library could not say. */
  async #impact(device: DeviceRow, farewell: Farewell): Promise<LeavingImpact | null | undefined> {
    if (this.#working.has(device.id)) return undefined;
    this.#failure = undefined;
    this.#working.set(device.id, "Checking…");
    this.changed();
    try {
      return await leavingImpact(this.app, device.id);
    } catch (error) {
      if (!isAbort(error)) {
        this.#failure = plainFailure(
          error,
          `${device.name} could not be ${farewells[farewell].done}. Try again.`,
        );
      }
      return undefined;
    } finally {
      this.#working.delete(device.id);
      if (!this.disposed) this.changed();
    }
  }

  async #forget(device: DeviceRow): Promise<void> {
    if (!(await this.#collectsNothing(device, "forget"))) return;
    const agreed = await this.app.nav.confirm({
      name: "device-forget",
      title: `Forget ${device.name}?`,
      message: "It disappears from this list for good.",
      action: "Forget",
      destructive: true,
    });
    if (agreed) await this.#delete(device, "?forget=true", "Forgetting…", "forgotten");
  }

  async #delete(device: DeviceRow, how: string, label: string, done: string): Promise<void> {
    if (this.#working.has(device.id) || this.disposed) return;
    const { library } = this.app;
    this.#failure = undefined;
    this.#working.set(device.id, label);
    this.changed();
    try {
      await library.api.send("DELETE", `/admin/devices/${pathPart(device.id)}${how}`);
      await library.refresh();
    } catch (error) {
      if (isAbort(error)) return;
      this.#failure = plainFailure(error, `${device.name} could not be ${done}. Try again.`);
    } finally {
      this.#working.delete(device.id);
      if (!this.disposed) this.changed();
    }
  }
}

function status(device: DeviceRow): Status {
  if (needsReconnecting(device)) return { kind: "attention", label: "Needs reconnecting" };
  return device.online === true
    ? { kind: "ready", label: "Online" }
    : { kind: "off", label: "Offline" };
}
