// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  authorizeAccountDesktop,
  pairAccountDevice,
  readOrCreateDeviceKey,
  type PreparedAccountSignIn,
} from "@omnesis/cloud-relay";
import { desktopAppDeviceName } from "./app-device.js";

/** The longest device name that signing in with an account accepts. */
const MAX_DEVICE_NAME = 80;

/** The app leaves the plain name to the collector, which other devices show by its sources. */
export const desktopInteractiveName = (computer: string): string =>
  desktopAppDeviceName(computer).slice(0, MAX_DEVICE_NAME);

export type DesktopEnrollmentRole = "interactive" | "collector";
type PairOptions = Parameters<typeof pairAccountDevice>[0];
export type DesktopGatewayChoice = Parameters<PairOptions["selectGateway"]>[0][number];
export type DesktopPairing = Awaited<ReturnType<typeof pairAccountDevice>>;
type DesktopConnectCode = Parameters<NonNullable<PairOptions["onConnectCode"]>>[0];
type DesktopCodeComparison = Parameters<PairOptions["confirm"]>[0];

export interface DesktopEnrollmentUI {
  openBrowser(url: string, signal: AbortSignal, role?: DesktopEnrollmentRole): Promise<void>;
  connectCode(value: DesktopConnectCode): void;
  chooseGateway(choices: readonly DesktopGatewayChoice[], signal: AbortSignal): Promise<string>;
  compareCode(value: DesktopCodeComparison, signal: AbortSignal): Promise<boolean>;
}

/** Safe to send to a native view; device credentials only appear in the returned pairing. */
export interface DesktopEnrollmentEvent {
  role: DesktopEnrollmentRole;
  phase:
    "signing-in" | "choosing" | "comparing" | "finishing" | "connected" | "cancelled" | "failed";
}

/**
 * Interactive and collection authority stay in distinct device grants. With `collector` one
 * sign-in and one approval ask for both, and the collector's grant comes back as `companion`; a
 * library that cannot do that returns only the first. The caller persists each role on its own, so
 * a collector still missing can sign in later.
 */
export async function enrollDesktopRole(
  options: {
    role: DesktopEnrollmentRole;
    expectedGateway?: PairOptions["expectedGateway"];
    selectedHome?: DesktopGatewayChoice;
    relayUrl: string;
    /** This computer's name. */
    name: string;
    deviceKeyFile: string;
    /** The sign-in that found the library, when it was made for this device. */
    signIn?: PreparedAccountSignIn;
    collector?: { deviceKeyFile: string };
    deviceKeySecretOptions?: PairOptions["deviceKeySecretOptions"];
    deviceKeyPublication?<T>(work: () => Promise<T>): Promise<T>;
    signal: AbortSignal;
    ui: DesktopEnrollmentUI;
    onEvent(event: DesktopEnrollmentEvent): void;
  },
  dependencies: {
    pair?: typeof pairAccountDevice;
    authorize?: typeof authorizeAccountDesktop;
  } = {},
): Promise<DesktopPairing> {
  const { signal, ui } = options;
  const emit = (phase: DesktopEnrollmentEvent["phase"]) =>
    options.onEvent({ role: options.role, phase });
  try {
    signal.throwIfAborted();
    emit("signing-in");
    const pairing = await (dependencies.pair ?? pairAccountDevice)(
      {
        kind: options.role === "interactive" ? "cli" : "collector",
        requireEncryptedStorage: true,
        confirmSingleGateway:
          options.role === "interactive" && options.expectedGateway === undefined,
        ...(options.expectedGateway === undefined
          ? {}
          : { expectedGateway: options.expectedGateway }),
        relayUrl: options.relayUrl,
        name: options.role === "interactive" ? desktopInteractiveName(options.name) : options.name,
        ...(options.signIn ? { signIn: options.signIn } : {}),
        ...(options.collector
          ? {
              collector: {
                name: options.name.slice(0, MAX_DEVICE_NAME),
                deviceKeyFile: options.collector.deviceKeyFile,
              },
            }
          : {}),
        deviceKeyFile: options.deviceKeyFile,
        deviceKeySecretOptions: options.deviceKeySecretOptions,
        signal,
        onConnectCode: (value) => {
          signal.throwIfAborted();
          ui.connectCode(value);
        },
        selectGateway: async (choices, operationSignal) => {
          operationSignal.throwIfAborted();
          const previous = options.selectedHome;
          if (previous) {
            const current = choices.find((choice) => choice.gatewayId === previous.gatewayId);
            if (
              !current ||
              new URL(current.publicOrigin).origin !== new URL(previous.publicOrigin).origin
            )
              throw new Error("The selected library changed. Sign in again to choose a library.");
            return current.gatewayId;
          }
          emit("choosing");
          return whileCurrent(operationSignal, () => ui.chooseGateway(choices, operationSignal));
        },
        confirm: async (value, operationSignal) => {
          operationSignal.throwIfAborted();
          emit("comparing");
          const confirmed = await whileCurrent(operationSignal, () =>
            ui.compareCode(value, operationSignal),
          );
          if (confirmed) emit("finishing");
          return confirmed;
        },
      },
      {
        authorize: (authorization, authorizationDependencies) =>
          (dependencies.authorize ?? authorizeAccountDesktop)(authorization, {
            ...authorizationDependencies,
            openBrowser: async (url) => {
              await whileCurrent(authorization.signal, () =>
                ui.openBrowser(url, authorization.signal, options.role),
              );
            },
          }),
        readDeviceKey: (...key) =>
          options.deviceKeyPublication
            ? options.deviceKeyPublication(() => readOrCreateDeviceKey(...key))
            : readOrCreateDeviceKey(...key),
      },
    );
    signal.throwIfAborted();
    emit("connected");
    return pairing;
  } catch (error) {
    emit(signal.aborted ? "cancelled" : "failed");
    throw error;
  }
}

/** A dismissed or cancelled native prompt cannot finish an obsolete enrollment. */
async function whileCurrent<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    const result = await Promise.race([work(), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** Both grants must name the same canonical library and the same independently approved key. */
export function sameDesktopLibrary(first: DesktopPairing, second: DesktopPairing): boolean {
  return (
    first.gatewayUrl === second.gatewayUrl &&
    (first.tlsSpkiFingerprint && second.tlsSpkiFingerprint
      ? first.tlsSpkiFingerprint === second.tlsSpkiFingerprint
      : first.gatewayFingerprint === second.gatewayFingerprint)
  );
}
