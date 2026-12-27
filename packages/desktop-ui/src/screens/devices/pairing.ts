// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { isAbort } from "../../library/api.js";
import { OwnerError, isRefusal, plainFailure } from "../../app/plain-failure.js";
import { qrModules } from "../../library/qr.js";
import { withPasskey } from "../../library/step-up.js";
import { Model } from "../../runtime/model.js";
import { passkeyPrompt } from "../passkey.js";
import { readAddress } from "./address.js";
import type { App } from "../../app/app.js";
import type { DeviceRow, Library } from "../../library/library.js";

const ADDRESS_MS = 5_000;
const DEVICES_MS = 2_000;
const SECOND_MS = 1_000;

const pending = z.object({
  pairingCode: z.string(),
  expiresAt: z.number(),
  // On a browser's code: the address its extension can use, when the library knows one.
  browserCertificate: z.looseObject({ gatewayUrl: z.string().nullish() }).nullish(),
});
const plan = z.object({
  addresses: z.array(
    // Only an address with a role of its own, such as the relay's, names a kind.
    z.looseObject({ kind: z.string().optional(), usable: z.boolean(), gatewayUrl: z.string() }),
  ),
});

export interface PairingRequest {
  readonly kind: string;
  /** A device to bring back with its sources and history, instead of adding one. */
  readonly repairs?: DeviceRow | undefined;
  /** The device scans the code instead of its owner typing it. */
  readonly scanned?: boolean;
}

export interface PairingCode {
  readonly code: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number;
  readonly address: string;
  readonly modules: readonly string[] | undefined;
}

/**
 * A one-time code that lets a device into the library. It waits for an address other devices can
 * use, replaces the code when it runs out, notices the device that used it, and withdraws a code
 * that was left unused.
 */
export class DevicePairing extends Model {
  readonly #app: App;
  /** The library this began in, which it also ends in. */
  readonly #library: Library;
  readonly request: PairingRequest;
  #stop = new AbortController();
  #code: PairingCode | undefined;
  #issued: string | undefined;
  #failure: string | undefined;
  #needsAddress = false;
  #waiting: string | undefined;
  #joined: DeviceRow | undefined;

  constructor(app: App, request: PairingRequest) {
    super();
    this.#app = app;
    this.#library = app.library;
    this.request = request;
    this.own(() => {
      this.#stop.abort();
      this.#withdraw();
    });
    this.start();
  }

  get code(): PairingCode | undefined {
    return this.#code;
  }

  get failure(): string | undefined {
    return this.#failure;
  }

  /** The failure is about the address of the library, which Setup can repair. */
  get needsAddress(): boolean {
    return this.#needsAddress;
  }

  /** Why there is no code yet, when it takes more than a moment. */
  get waiting(): string | undefined {
    return this.#waiting;
  }

  get joined(): DeviceRow | undefined {
    return this.#joined;
  }

  start(): void {
    this.#stop.abort();
    const { signal } = (this.#stop = new AbortController());
    void this.#run(signal);
  }

  async #run(signal: AbortSignal): Promise<void> {
    this.#failure = undefined;
    this.#needsAddress = false;
    this.#waiting = undefined;
    this.changed();
    try {
      for (let renewal = false; ; renewal = true) {
        this.#withdraw();
        const address = await this.#address(signal);
        if (address === undefined) return;
        const before = await this.#devices(signal);
        this.#code = await this.#issue(address, renewal, signal);
        this.#waiting = undefined;
        this.changed();
        this.#joined = await this.#watch(before, this.#code.expiresAt, signal);
        if (this.#joined) {
          this.#issued = undefined;
          this.#code = undefined;
          this.changed();
          return;
        }
      }
    } catch (error) {
      if (isAbort(error) || signal.aborted || this.disposed) return;
      this.#withdraw();
      this.#failure = isRefusal(error, 403, "STEP_UP_REQUIRED")
        ? "The code ran out. Confirm it’s you to get a new one."
        : plainFailure(error, "A code could not be created. Try again.");
      this.changed();
    }
  }

  async #address(signal: AbortSignal): Promise<string | undefined> {
    for (;;) {
      const address = await readAddress(this.#app, signal);
      signal.throwIfAborted();
      if (address.state === "ready") return address.url;
      if (address.state === "missing") {
        this.#failure = address.message;
        this.#needsAddress = true;
        this.changed();
        return undefined;
      }
      this.#waiting = address.message;
      this.changed();
      await delay(ADDRESS_MS, undefined, { signal });
    }
  }

  /** A code that ran out is replaced without asking for a passkey nobody expects. */
  async #issue(address: string, renewal: boolean, signal: AbortSignal): Promise<PairingCode> {
    const { api } = this.#library;
    const { kind, repairs, scanned } = this.request;
    const change = {
      method: "POST",
      path: "/admin/devices/pair",
      body: { kind, ...(repairs ? { repairDeviceId: repairs.id } : {}) },
    };
    const send = (headers: Readonly<Record<string, string>>) =>
      api.json(change.method, change.path, pending, { body: change.body, headers });
    const { pairingCode, expiresAt, browserCertificate } = renewal
      ? await send({})
      : await withPasskey(api, change, passkeyPrompt(this.#app), send);
    this.#issued = pairingCode;
    if (signal.aborted) this.#withdraw();
    signal.throwIfAborted();
    if (!scanned) {
      const entered = browserCertificate?.gatewayUrl ?? address;
      return { code: pairingCode, expiresAt, address: entered, modules: undefined };
    }
    const { addresses } = await api.json("POST", "/admin/devices/pair-addresses", plan, {
      body: { pairingCode },
      signal,
    });
    const usable = addresses.filter((candidate) => candidate.usable);
    const chosen = usable.find((candidate) => candidate.kind === "relay") ?? usable[0];
    if (!chosen) {
      throw new OwnerError(
        "Your library has no address a phone can use right now. Try again in a moment.",
      );
    }
    const { qrPayload } = await api.json(
      "POST",
      "/admin/devices/pair-qr",
      z.object({ qrPayload: z.string() }),
      { body: { pairingCode, gatewayUrl: chosen.gatewayUrl }, signal },
    );
    return { code: pairingCode, expiresAt, address, modules: qrModules(qrPayload) };
  }

  async #devices(signal: AbortSignal): Promise<ReadonlyMap<string, DeviceRow>> {
    await this.#library.refresh();
    signal.throwIfAborted();
    return new Map((this.#library.devices ?? []).map((device) => [device.id, device]));
  }

  /** The device that used the code, or nothing once it ran out. */
  async #watch(
    before: ReadonlyMap<string, DeviceRow>,
    expiresAt: number,
    signal: AbortSignal,
  ): Promise<DeviceRow | undefined> {
    let read = Date.now();
    while (Date.now() < expiresAt) {
      await delay(SECOND_MS, undefined, { signal });
      this.changed();
      if (Date.now() - read < DEVICES_MS) continue;
      const now = await this.#devices(signal);
      read = Date.now();
      for (const device of now.values()) {
        const { kind, repairs } = this.request;
        if (device.kind !== kind || device.revokedAt != null) continue;
        if (repairs && device.id !== repairs.id) continue;
        const known = before.get(device.id);
        const paired = known && known.revokedAt == null && known.pairedAt === device.pairedAt;
        if (!paired) return device;
      }
    }
    return undefined;
  }

  #withdraw(): void {
    this.#code = undefined;
    const code = this.#issued;
    if (code === undefined) return;
    this.#issued = undefined;
    this.#library.api
      .send("DELETE", "/admin/devices/pair", { body: { pairingCode: code } })
      .catch(() => {
        // An unused code also runs out on its own.
      });
  }
}

/** "9:41", for a code that still works. */
export function remaining(code: PairingCode, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((code.expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
