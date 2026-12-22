// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { readAccess, type Access } from "./access.js";
import { explain } from "./shared.js";
import type { App } from "../../app/app.js";

const relayStatus = z.looseObject({
  enabled: z.boolean(),
  account: z.looseObject({ linked: z.boolean().nullish() }).nullish(),
  certificate: z
    .looseObject({ state: z.string().nullish(), lastError: z.string().nullish() })
    .nullish(),
  tunnel: z.looseObject({ state: z.string().nullish() }).nullish(),
  publicMcp: z
    .looseObject({
      ready: z.boolean().nullish(),
      url: z.string().nullish(),
      lastError: z.string().nullish(),
    })
    .nullish(),
  incidentHold: z.looseObject({ certificates: z.array(z.string()).default([]) }).nullish(),
  certificateMonitor: z
    .looseObject({
      incidents: z
        .array(z.looseObject({ certificateFingerprint: z.string().nullish() }))
        .default([]),
    })
    .nullish(),
});
type RelayStatus = z.infer<typeof relayStatus>;

const readRelay = (app: App): Promise<RelayStatus> =>
  app.library.api.json("GET", "/admin/cloud-relay", relayStatus);

type Readiness =
  "ready" | "notConnected" | "settingUp" | "reconnecting" | "certificateFailed" | "unreachable";

const problems: { readonly [K in Exclude<Readiness, "ready">]: string } = {
  notConnected:
    "Connect your Omnesis account first, in Settings, so assistants can reach your library.",
  settingUp: "Setting up your library’s secure address…",
  reconnecting: "Your library is reconnecting to Omnesis…",
  certificateFailed:
    "Your library’s address could not be secured. Review remote access in Settings on the computer that keeps your library.",
  unreachable:
    "Your library’s secure address isn’t responding. Review remote access in Settings on the computer that keeps your library.",
};

/** What the library does not report, because it is older, is not held against its address. */
export function readinessOf(status: RelayStatus): Readiness {
  const { enabled, account, certificate, tunnel, publicMcp } = status;
  const state = certificate?.state;
  const ready = publicMcp?.ready === true;
  // A failed renewal leaves a certificate that still works in place.
  const secured = state === "valid" || state === "expiring";
  if (!enabled || account?.linked === false) return "notConnected";
  if (state === "failed" || state === "expired") return "certificateFailed";
  if (certificate?.lastError && !(secured && ready)) return "certificateFailed";
  if (!ready && publicMcp?.lastError) return "unreachable";
  if (state && !secured) return "settingUp";
  return ready && (tunnel?.state ?? "online") === "online" ? "ready" : "reconnecting";
}

function cleanMcp(address: string | null | undefined): string | undefined {
  const url = URL.parse(address ?? "");
  if (url?.protocol !== "https:" || url.pathname !== "/mcp") return undefined;
  return url.username || url.password || url.search || url.hash ? undefined : url.href;
}

/**
 * The address to give an assistant: the account's own, or else another one that any computer trusts.
 * Only an address the library accepts sign-ins at is ever given out.
 */
export function mcpAddress(relay: RelayStatus, access: Access): string | undefined {
  const accepted = access.resources.flatMap((resource) => {
    const address = cleanMcp(resource.resource);
    return address === undefined ? [] : [{ ...resource, address }];
  });
  const own = readinessOf(relay) === "ready" ? cleanMcp(relay.publicMcp?.url) : undefined;
  return (
    accepted.find(({ address }) => address === own) ??
    accepted.find((item) => item.publiclyTrusted === true && item.certificatePending !== true)
  )?.address;
}

const RECHECK_MS = 5_000;

/** The address an assistant signs in at, waited for while it is being set up. */
export class ConnectAddress extends Model {
  #mcp: string | undefined;
  #access: Access | undefined;
  #readiness: Readiness | undefined;
  #failure: string | undefined;

  constructor(app: App) {
    super();
    this.every(RECHECK_MS, async () => {
      if (this.#mcp !== undefined || (this.#readiness && !this.waiting)) return;
      try {
        const [relay, access] = await Promise.all([readRelay(app), readAccess(app.library.api)]);
        if (this.disposed) return;
        this.#access = access;
        this.#mcp = mcpAddress(relay, access);
        this.#readiness = readinessOf(relay);
        this.#failure =
          this.#mcp !== undefined
            ? undefined
            : this.#readiness === "ready"
              ? "Your library’s secure address isn’t available right now. Try again in a moment."
              : problems[this.#readiness];
      } catch (error) {
        if (isAbort(error) || this.disposed) return;
        this.#failure = explain(error, "Your library’s address could not be checked.");
      }
      this.changed();
    });
  }

  get mcp(): string | undefined {
    return this.#mcp;
  }

  get library(): string | undefined {
    return this.#mcp && new URL(this.#mcp).origin;
  }

  get access(): Access | undefined {
    return this.#access;
  }

  /** Why there is no address, once that is known. */
  get failure(): string | undefined {
    return this.#failure;
  }

  /** The address is missing only for now. */
  get waiting(): boolean {
    return this.#readiness === "settingUp" || this.#readiness === "reconnecting";
  }

  /** The owner has to connect an account before there can be an address. */
  get needsAccount(): boolean {
    return this.#mcp === undefined && this.#readiness === "notConnected";
  }
}

/** Every new device waits for the owner after something odd happened to the library's address. */
export interface SecurityHold {
  readonly foreignCertificate: boolean;
  /** What the library names as its reason. */
  readonly evidence: readonly string[];
}

export function holdOf({
  incidentHold,
  certificateMonitor,
}: RelayStatus): SecurityHold | undefined {
  const evidence = incidentHold?.certificates ?? [];
  if (evidence.length === 0) return undefined;
  const reported = new Set(
    certificateMonitor?.incidents.map((item) => item.certificateFingerprint?.toLowerCase()),
  );
  return {
    evidence,
    foreignCertificate: evidence.some((item) => reported.has(item.toLowerCase())),
  };
}

const HOLD_MS = 30_000;

/** Whether new devices are held, for the pages that add one. */
export class HoldWatch extends Model {
  #hold: SecurityHold | undefined;
  readonly #read: () => Promise<void>;

  constructor(app: App) {
    super();
    this.#read = async () => {
      try {
        const hold = holdOf(await readRelay(app));
        if (this.disposed) return;
        this.#hold = hold;
        this.changed();
      } catch {
        // A hold known before is still in force as far as anyone can tell.
      }
    };
    this.every(HOLD_MS, this.#read);
  }

  get hold(): SecurityHold | undefined {
    return this.#hold;
  }

  refresh(): Promise<void> {
    return this.#read();
  }
}
