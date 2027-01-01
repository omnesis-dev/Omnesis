// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Duplex } from "node:stream";
import type { Words } from "./words.js";

/** The library's own address and what proves that the library answers there. */
const libraryRoute = z.object({
  url: z.string(),
  fingerprint: z.string().optional(),
  spkiFingerprint: z.string().optional(),
  directCandidates: z.array(z.object({ address: z.string(), port: z.number() })).optional(),
});
export type LibraryRoute = z.infer<typeof libraryRoute>;

const connection = z.object({
  url: z.string(),
  token: z.string(),
  certificatePEM: z.string().optional(),
  deviceId: z.string().optional(),
  collectorDeviceId: z.string().optional(),
  /** The library's own address, when `url` is only this computer's private route to it. */
  capture: libraryRoute.optional(),
});
const admission = z.object({
  state: z.string(),
  message: z.string().optional(),
  validUntil: z.number().optional(),
});

/** What the lifecycle reports about Omnesis on this computer. */
export const lifecycleState = z.object({
  installationId: z.string().optional(),
  homeName: z.string().optional(),
  separateLibrary: z.boolean().optional(),
  commandLineSetup: z.boolean().optional(),
  pendingSignIn: z.string().optional(),
  phase: z.enum([
    "welcome",
    "accountRequired",
    "chooseHome",
    "preparing",
    "ready",
    "waiting",
    "error",
  ]),
  mode: z.enum(["home", "joined"]).optional(),
  message: z.string().optional(),
  /** The folder the message is about. */
  folder: z.string().optional(),
  /** The library was put in a folder that is not there now, as when its disk is unplugged. */
  libraryMissing: z.boolean().optional(),
  startFailure: z.string().optional(),
  connection: connection.optional(),
  pairingRepairRequired: z.boolean().optional(),
  encrypted: z.boolean().optional(),
  signup: z
    .object({ policy: z.string().optional(), acmeTermsUrl: z.string().optional() })
    .optional(),
  searchModel: z
    .object({
      state: z.string(),
      downloadedBytes: z.number().optional(),
      totalBytes: z.number().optional(),
    })
    .optional(),
  storageAdmission: admission.optional(),
  remoteRoute: admission.optional(),
  retired: z.boolean().optional(),
  retirement: z.object({ mode: z.string(), phase: z.string() }).optional(),
  locked: z.boolean().optional(),
  /** The key of this computer is gone from the system's store, which answers. */
  keyMissing: z.boolean().optional(),
  stopped: z.boolean().optional(),
  pending: z.string().optional(),
  collecting: z.boolean().optional(),
  /** Whether this computer finds the library it joined on its own network. */
  nearby: z.enum(["finding", "ready", "denied", "unavailable"]).optional(),
});
export type LifecycleState = z.infer<typeof lifecycleState>;
export type LibraryConnection = z.infer<typeof connection>;

/** A question or a report of an operation under way. */
export const lifecycleInteraction = z.looseObject({
  id: z.string(),
  kind: z.string(),
  url: z.string().optional(),
  code: z.string().optional(),
  role: z.string().optional(),
  message: z.string().optional(),
  choices: z
    .array(z.object({ id: z.string(), name: z.string(), online: z.boolean().optional() }))
    .optional(),
});
export type LifecycleInteraction = z.infer<typeof lifecycleInteraction>;

export class LifecycleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Where a new library would be kept. */
export interface LibraryLocation {
  readonly path: string;
  readonly isDefault: boolean;
  /** Setup has started there, so it can no longer change. */
  readonly fixed: boolean;
  readonly freeBytes?: number;
}

/** Runs and supervises Omnesis on this computer. Commands other than answers run one at a time. */
export interface Lifecycle {
  request(command: string, params?: Record<string, unknown>): Promise<unknown>;
  onInteraction(listener: (interaction: LifecycleInteraction) => void): () => void;
  location(): Promise<LibraryLocation>;
  /** Null returns to the default. Throws when the folder cannot hold a library. */
  setLocation(folder: string | null): Promise<LibraryLocation>;
  /** Sets this computer free from a library whose disk is gone. Throws when the library is there. */
  leaveMissingLibrary(): Promise<void>;
  /** An encrypted connection to the library's own address, once what answers there is proven to be it. */
  reach(connection: LibraryConnection, signal: AbortSignal): Promise<Duplex>;
  close(): Promise<void>;
}

/** Whether setup shows one of the pages the owner starts a step from. */
export const startsSetup = ({ phase }: LifecycleState): boolean =>
  phase === "welcome" || phase === "chooseHome" || phase === "accountRequired";

/** Opening a library needs verified encryption here and where the library is kept. */
export const canOpenLibrary = (state: LifecycleState): boolean =>
  state.retired !== true &&
  state.phase === "ready" &&
  state.connection !== undefined &&
  state.encrypted === true &&
  state.mode !== undefined;

export const waitsForLocalLibrary = (state: LifecycleState): boolean =>
  state.phase === "waiting" && state.mode === "home" && !state.retired && !state.stopped;

/** Why the library here does not start, and what its owner can do. It starts by itself after that. */
export function libraryStartFailure(
  state: LifecycleState,
  words: Words,
): { readonly title: string; readonly message: string; readonly restores?: true } | undefined {
  switch (state.startFailure) {
    case "damaged":
      return {
        title: "Your library is damaged",
        message:
          "Omnesis can’t read its database. Nothing was changed. Restore a backup to use your library again.",
        restores: true,
      };
    case "settings":
      return {
        title: "Your library’s settings are damaged",
        message:
          "Omnesis can’t read the file omnesis.json in your library’s folder, so it doesn’t start with the wrong settings. Repair that file, or restore a backup.",
        restores: true,
      };
    case "forbidden":
      return {
        title: "Omnesis can’t save in your library’s folder",
        message:
          "Check that you may change the folder and that its disk isn’t read-only. Your library then starts by itself.",
      };
    case "full":
      return {
        title: `There isn’t enough free space on ${words.thisComputer}`,
        message: "Free up some space. Your library then starts by itself.",
      };
    case "newer":
      return {
        title: "Your library needs a newer version of Omnesis",
        message: `A newer version of Omnesis has already used this library. Install the latest version on ${words.thisComputer}. Your library stays as it is.`,
      };
    default:
      return undefined;
  }
}

export const usesLibraryOnly = (state: LifecycleState): boolean =>
  state.mode === "joined" && state.collecting === false;

export const needsPairingRepair = (state: LifecycleState): boolean =>
  state.phase === "error" && state.mode === "joined" && state.pairingRepairRequired === true;

/** The certificate terms, when the address is one a browser should open. */
export function termsUrl(state: LifecycleState): string | undefined {
  const text = state.signup?.acmeTermsUrl;
  return text !== undefined && isSecureUrl(text) ? text : undefined;
}

/** Whether a host name means the computer it is used on, so nothing sent there leaves it. */
export const isLoopback = (hostname: string): boolean =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

export function isSecureUrl(text: string): boolean {
  const url = URL.parse(text);
  return url?.protocol === "https:" && url.hostname !== "" && !url.username && !url.password;
}
