// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { GatewayRequestRefused } from "@omnesis/cloud-relay";
import { desktopPairPath, desktopSecretOptions } from "./coordinator-input.js";
import { sameDesktopLibrary } from "./enrollment.js";
import { desktopText } from "./platform/index.js";
import type { DesktopEnrollmentUI, DesktopPairing } from "./enrollment.js";
import type { DesktopProfile } from "./environment.js";
import type { CoordinatorDependencies } from "./coordinator-runtime.js";
import type { DesktopState } from "./desktop-state.js";

/** Only the transport's typed, TLS-verified HTTP refusal may offer account repair. */
export function desktopInteractiveGrantRejected(error: unknown): boolean {
  const seen = new Set<Error>();
  for (let depth = 0; depth < 4 && error instanceof Error && !seen.has(error); depth++) {
    if (error instanceof GatewayRequestRefused) return error.status === 401;
    seen.add(error);
    error = error.cause;
  }
  return false;
}

export const desktopInteractiveRepairState: DesktopState = {
  phase: "error",
  mode: "joined",
  pairingRepairRequired: true,
  message: desktopText("Sign in again to reconnect this Mac to your library."),
};

type Operations = Pick<
  CoordinatorDependencies,
  "enroll" | "publish" | "readPair" | "readToken" | "savePair" | "saveToken" | "name"
>;
const changed = () =>
  new Error(
    desktopText(
      "This Mac's saved connection changed. Check its current status before signing in again.",
    ),
  );

/** Caller just observed a 401 for this exact grant in an explicit existing-account connect. */
export async function repairDesktopInteractivePair(
  profile: DesktopProfile,
  previous: DesktopPairing,
  options: { relayUrl: string; ui: DesktopEnrollmentUI; signal: AbortSignal },
  deps: Operations,
): Promise<void> {
  const { signal } = options;
  signal.throwIfAborted();
  if (previous.kind !== "cli") throw changed();
  const secrets = desktopSecretOptions(profile);
  const tokenPath = join(profile.configDir, "token");
  const keyPath = join(profile.configDir, "cloud-relay", "cli.key");
  const current = async () => {
    const pair = await deps.readPair(desktopPairPath(profile, "interactive"), secrets);
    const token = await deps.readToken(tokenPath, secrets);
    // A repair must reuse its retained key; ordinary enrollment may create a missing one.
    const key = await deps.readToken(keyPath, secrets);
    if (
      typeof key !== "string" ||
      !key.trim() ||
      pair.kind !== "cli" ||
      pair.deviceId !== previous.deviceId ||
      pair.token !== previous.token ||
      pair.tlsSpkiFingerprint !== previous.tlsSpkiFingerprint ||
      !sameDesktopLibrary(pair, previous) ||
      token?.trim() !== previous.token
    )
      throw changed();
  };
  await deps.publish(profile, signal, current);
  const approved = await deps.enroll({
    role: "interactive",
    expectedGateway: {
      gatewayUrl: previous.gatewayUrl,
      gatewayFingerprint: previous.gatewayFingerprint,
      ...(previous.tlsSpkiFingerprint === undefined
        ? {}
        : { tlsSpkiFingerprint: previous.tlsSpkiFingerprint }),
    },
    relayUrl: options.relayUrl,
    name: deps.name(),
    deviceKeyFile: keyPath,
    deviceKeySecretOptions: secrets,
    deviceKeyPublication: (work) =>
      deps.publish(profile, signal, async () => {
        await current();
        return work();
      }),
    signal,
    ui: options.ui,
    onEvent: () => {},
  });
  signal.throwIfAborted();
  if (
    approved.kind !== "cli" ||
    approved.deviceId !== previous.deviceId ||
    (previous.tlsSpkiFingerprint !== undefined &&
      approved.tlsSpkiFingerprint !== previous.tlsSpkiFingerprint) ||
    !sameDesktopLibrary(previous, approved) ||
    !approved.scopes.includes("admin") ||
    !approved.scopes.includes("read")
  )
    throw changed();
  await deps.publish(profile, signal, async () => {
    await current();
    signal.throwIfAborted();
    // Once publication starts, finish the matching pair/token together despite later cancellation.
    await deps.savePair(desktopPairPath(profile, "interactive"), approved, secrets);
    await deps.saveToken(tokenPath, approved.token, secrets);
  });
}
