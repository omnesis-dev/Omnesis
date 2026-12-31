// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lstat } from "node:fs/promises";
import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  GATEWAY_STORE_FILE,
  computerDisplayName,
  deviceNameHost,
  inspectInstallRootKey,
  readCollectorPairingState,
  tokenFingerprint,
  readSecretTextFile,
  writeSecretTextFile,
  secretFileEncryptionRequired,
  storageEncryptionRequired,
} from "@omnesis/core";
import {
  installationRelayUrl,
  GatewayRequestRefused,
  readPairedDeviceFile,
  savePairedDeviceFile,
} from "@omnesis/cloud-relay";
import { SETUP_RECORD } from "../setup/journal.js";
import { prepareDesktopInstall, readDesktopInstall } from "./bootstrap.js";
import { setDesktopCollecting } from "./collecting.js";
import { desktopSearchModel } from "./search-model.js";
import { previewDesktopRemoval, removeDesktopInstall, resumeRetiredDesktop } from "./removal.js";
import { readDesktopRetirement } from "./retirement.js";
import { desktopDaemonListening, restartDesktopCollector } from "./daemon-control.js";
import { prepareDesktopRuntime } from "./runtime-state.js";
import { readDesktopConnection, requestDesktopGateway } from "./gateway-access.js";
import { desktopKeyringLocked, unlockDesktopKeyring } from "./keyring-lock.js";
import { desktopEnvironment, type DesktopProfile } from "./environment.js";
import { startDesktopBackgroundDaemon, stopDesktopBackgroundDaemon } from "./background-start.js";
import { desktopTransportNearbyProvider } from "./nearby-lookup.js";
import { prepareDesktopBackgroundHandoff } from "./background-rebind.js";
import { discoverDesktopHomes } from "./discovery.js";
import { enrollDesktopRole, type DesktopPairing } from "./enrollment.js";
import { connectDesktopAccount } from "./account-connect.js";
import { desktopLibraryStartFailure } from "./library-start-failure.js";
import { withDesktopPublication, publishDesktopHint } from "./publication.js";
import { desktopRuntimeReplaced } from "./installed-runtime.js";
import { desktopUpdateBlocked } from "./update-admission.js";
import { desktopRestoreBlocked } from "./restore-intent.js";
import { askProtection, UNREACHED } from "./remote-protection.js";
import { adoptDesktopAppDevice, type DesktopAppDeviceOutcome } from "./app-device.js";
import { declareDesktopManagedDevices } from "./managed-installation.js";
import { type DesktopRestoreActivation } from "./restore-start-arguments.js";
import { runDesktopUpdateDataOperation } from "./update-data-operation.js";
import { adoptInstalledDesktopRuntime } from "./update-installer.js";
import { desktopSecretBackend } from "./platform/index.js";

/**
 * A first-run hint only. Look at fixed file metadata under the default user
 * profile. Never load a foreign config, open a store, or trust a saved grant.
 */
export async function hasCommandLineSetup(home = homedir()): Promise<boolean> {
  const config = join(home, ".config");
  const root = join(config, "omnesis");
  const metadata = (path: string) => lstat(path).catch(() => undefined);
  if (!(await metadata(config))?.isDirectory() || !(await metadata(root))?.isDirectory())
    return false;
  for (const name of [GATEWAY_STORE_FILE, "collector-token", SETUP_RECORD]) {
    if ((await metadata(join(root, name)))?.isFile()) return true;
  }
  return false;
}

export interface DesktopSessionTransport {
  url: string;
  gatewayUrl?: string;
  nearbyState?(): "finding" | "ready" | "denied" | "unavailable" | undefined;
  refreshNearby?(signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
export interface CoordinatorDependencies {
  adoptInstalled: typeof adoptInstalledDesktopRuntime;
  backgroundHandoff: typeof prepareDesktopBackgroundHandoff;
  /** Native EX owns the fixed snapshot/rollback entry; portable lifecycle checks remain shared. */
  updateDataOperation: typeof runDesktopUpdateDataOperation;
  remoteProtection: typeof askProtection;
  updateBlocked: typeof desktopUpdateBlocked;
  runtimeReplaced: typeof desktopRuntimeReplaced;
  restoreBlocked: typeof desktopRestoreBlocked;
  publish: typeof withDesktopPublication;
  hasCommandLineSetup(): Promise<boolean>;
  readInstall: typeof readDesktopInstall;
  prepareInstall: typeof prepareDesktopInstall;
  setCollecting: typeof setDesktopCollecting;
  prepareRuntime: typeof prepareDesktopRuntime;
  connection: typeof readDesktopConnection;
  request: typeof requestDesktopGateway;
  discover: typeof discoverDesktopHomes;
  enroll: typeof enrollDesktopRole;
  connectAccount: typeof connectDesktopAccount;
  searchModel: typeof desktopSearchModel;
  readPair: typeof readPairedDeviceFile;
  savePair: typeof savePairedDeviceFile;
  readToken: typeof readSecretTextFile;
  saveToken: typeof writeSecretTextFile;
  protected(profile: DesktopProfile): Promise<boolean>;
  unlockKeyring: typeof unlockDesktopKeyring;
  keyringLocked: typeof desktopKeyringLocked;
  /** Whether a protected library's key is gone from a secret store that answers. */
  keyMissing(profile: DesktopProfile): Promise<boolean>;
  localCollectorDeviceId(profile: DesktopProfile): Promise<string | undefined>;
  /** Gives the app on a home library its own device; see `app-device.ts`. */
  appDevice(
    profile: DesktopProfile,
    collectorDeviceId: string | undefined,
    signal: AbortSignal,
  ): Promise<DesktopAppDeviceOutcome>;
  /** Tells the gateway which devices the app depends on; see `managed-installation.ts`. */
  declareManagedDevices: typeof declareDesktopManagedDevices;
  startDaemon(
    profile: DesktopProfile,
    restoreActivation?: DesktopRestoreActivation,
    signal?: AbortSignal,
  ): Promise<void>;
  daemonListening: typeof desktopDaemonListening;
  libraryStartFailure: typeof desktopLibraryStartFailure;
  stopDaemon: typeof stopDesktopBackgroundDaemon;
  restartCollector: typeof restartDesktopCollector;
  readRetirement: typeof readDesktopRetirement;
  resumeRetirement: typeof resumeRetiredDesktop;
  removalPreview: typeof previewDesktopRemoval;
  removeInstall: typeof removeDesktopInstall;
  startTransport(profile: DesktopProfile): Promise<DesktopSessionTransport>;
  verifyTransport(
    transport: DesktopSessionTransport,
    pairing: DesktopPairing,
    signal: AbortSignal,
  ): Promise<void>;
  relayUrl(): string | undefined;
  memoryBytes(): number;
  name(): string;
  sleep(signal: AbortSignal): Promise<void>;
}

const protectionRequired = (profile: DesktopProfile): boolean =>
  secretFileEncryptionRequired(profile.configDir) && storageEncryptionRequired(profile.configDir);
const libraryKey = (profile: DesktopProfile) =>
  inspectInstallRootKey({
    configDir: profile.configDir,
    service: profile.secretService,
    backend: desktopSecretBackend,
  });

export const desktopCoordinatorDefaults: CoordinatorDependencies = {
  adoptInstalled: adoptInstalledDesktopRuntime,
  backgroundHandoff: prepareDesktopBackgroundHandoff,
  updateDataOperation: runDesktopUpdateDataOperation,
  remoteProtection: askProtection,
  updateBlocked: desktopUpdateBlocked,
  runtimeReplaced: desktopRuntimeReplaced,
  restoreBlocked: desktopRestoreBlocked,
  publish: withDesktopPublication,
  hasCommandLineSetup,
  readInstall: readDesktopInstall,
  prepareInstall: prepareDesktopInstall,
  setCollecting: setDesktopCollecting,
  prepareRuntime: prepareDesktopRuntime,
  connection: readDesktopConnection,
  request: requestDesktopGateway,
  discover: discoverDesktopHomes,
  enroll: enrollDesktopRole,
  connectAccount: connectDesktopAccount,
  searchModel: desktopSearchModel,
  readPair: readPairedDeviceFile,
  savePair: savePairedDeviceFile,
  readToken: readSecretTextFile,
  saveToken: writeSecretTextFile,
  unlockKeyring: unlockDesktopKeyring,
  keyringLocked: desktopKeyringLocked,
  keyMissing: async (profile) => {
    if (!protectionRequired(profile)) return false;
    const key = await libraryKey(profile);
    return key.store.available && !key.present;
  },
  protected: async (profile) => {
    if (!protectionRequired(profile)) return false;
    const key = await libraryKey(profile);
    return key.valid && key.store.secure && key.store.backend === desktopSecretBackend;
  },
  localCollectorDeviceId: async (profile) => {
    const state = readCollectorPairingState(profile.configDir);
    const token = await readSecretTextFile(join(profile.configDir, "collector-token"), {
      configDir: profile.configDir,
      service: profile.secretService,
      backend: desktopSecretBackend,
    });
    if (
      !state ||
      state.state !== "paired" ||
      !token ||
      state.tokenFingerprint !== tokenFingerprint(token.trim())
    )
      return undefined;
    return z.string().uuid().safeParse(state.deviceId).success ? state.deviceId : undefined;
  },
  declareManagedDevices: declareDesktopManagedDevices,
  appDevice: (profile, collectorDeviceId, signal) =>
    adoptDesktopAppDevice(profile, collectorDeviceId, signal, {
      request: requestDesktopGateway,
      readToken: readSecretTextFile,
      saveToken: writeSecretTextFile,
      publish: withDesktopPublication,
      name: () => computerDisplayName(),
      defaultCollectorName: () => `${deviceNameHost()}-collector`,
    }),
  daemonListening: desktopDaemonListening,
  libraryStartFailure: desktopLibraryStartFailure,
  stopDaemon: stopDesktopBackgroundDaemon,
  restartCollector: restartDesktopCollector,
  readRetirement: readDesktopRetirement,
  resumeRetirement: resumeRetiredDesktop,
  removalPreview: previewDesktopRemoval,
  removeInstall: removeDesktopInstall,
  startDaemon: startDesktopBackgroundDaemon,
  startTransport: async (profile) => {
    const nearby = desktopTransportNearbyProvider(profile);
    const { runRelayCommand } = await import("@omnesis/cloud-relay/runtime");
    const transport = await runRelayCommand(
      "client",
      {
        ...desktopEnvironment(profile),
        OMNESIS_CLOUD_RELAY_DEVICE_FILE: join(profile.configDir, "cloud-relay", "cli-device.json"),
        OMNESIS_CLOUD_RELAY_CLIENT_PORT: "0",
        OMNESIS_CLOUD_RELAY_CLIENT_UNREF: "1",
      },
      {
        nearbyHints: nearby,
        persistDirectCandidates: async (...args) => {
          const { saveDirectCandidates } = await import("@omnesis/cloud-relay/runtime");
          await publishDesktopHint(profile, () => saveDirectCandidates(...args));
        },
      },
    );
    if (!transport?.gatewayUrl) {
      await transport?.close();
      throw new Error("The paired connection is unavailable");
    }
    return {
      ...transport,
      gatewayUrl: transport.gatewayUrl,
      nearbyState: () => (transport.nearbyEnabled ? nearby.state : undefined),
      refreshNearby: async (signal) => {
        if (transport.nearbyEnabled) await nearby.snapshot(signal);
      },
    };
  },
  verifyTransport: async (transport, pairing, signal) => {
    const base = new URL(transport.url);
    if (
      base.protocol !== "http:" ||
      base.hostname !== "127.0.0.1" ||
      base.username ||
      base.password
    )
      throw new Error("Invalid paired connection");
    const ask = () =>
      fetch(new URL("/whoami", base), {
        headers: { authorization: `Bearer ${pairing.token}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        redirect: "error",
      });
    let response = await ask();
    // The transport answers so when its route went away under this request, and takes another route
    // for the next. Giving the transport up instead makes the app open every page anew.
    if (UNREACHED.has(response.status)) {
      await response.body?.cancel();
      response = await ask();
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new GatewayRequestRefused(401);
      throw new Error(
        UNREACHED.has(response.status)
          ? `The library did not answer (${response.status})`
          : `The library refused the paired device (${response.status})`,
      );
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (!response.body) throw new Error("Invalid paired identity");
    const reader = response.body.getReader();
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > 65_536) throw new Error("Invalid paired identity");
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const identity = z.object({ deviceId: z.string() }).parse(JSON.parse(body));
    if (identity.deviceId !== pairing.deviceId)
      throw new Error("The paired device identity changed");
  },
  relayUrl: () => installationRelayUrl(process.env),
  memoryBytes: totalmem,
  name: () => computerDisplayName(),
  sleep: async (signal) => {
    await delay(1000, undefined, { signal });
  },
};
