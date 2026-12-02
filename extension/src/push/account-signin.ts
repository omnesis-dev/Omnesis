// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeGatewayUrl } from "./pairing.js";
import { readBoundedResponseText } from "./response-body.js";
import {
  base64url,
  codeCommitment,
  comparisonCode,
  enrollmentSignature,
  hex64,
  hostedGatewayHostname,
  newEnrollmentRequest,
  opaque,
  uuid,
} from "./account-signin-contract.js";

export const DEFAULT_ACCOUNT_RELAY_URL = "https://relay.omnesis.app";

export interface GatewayChoice {
  gatewayId: string;
  publicOrigin: string;
  displayName?: string;
  online: boolean;
}

export interface AccountConnection {
  gatewayUrl: string;
  pairingCode: string;
  verificationCode: string;
}

export interface AccountSignInDependencies {
  relayUrl?: string;
  fetch?: typeof fetch;
  launchWebAuthFlow: (details: {
    url: string;
    interactive: boolean;
  }) => Promise<string | undefined>;
  getRedirectURL: (path?: string) => string;
  wait?: (signal: AbortSignal) => Promise<void>;
}

type Enrollment = Awaited<ReturnType<typeof newEnrollmentRequest>>;
interface Session extends Enrollment {
  discoveryToken: string;
  expiresAt: number;
  signInProof?: Record<string, unknown>;
  gateways: GatewayChoice[];
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum;
}
function invalid(): Error {
  return new Error("Invalid Omnesis account sign-in response. Start again.");
}
function expiry(value: unknown, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= Date.now() ||
    value > maximum
  )
    throw invalid();
  return value;
}

function secondsExpiry(value: unknown, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw invalid();
  return expiry(value * 1000, maximum);
}

/**
 * One Options-tab sign-in. Credentials and the nonextractable enrollment key stay in memory;
 * closing or reloading this tab abandons the attempt. Capture still uses the worker's existing
 * atomic pair-code redemption after the person confirms the independently approved code.
 * HTTPS is verified by Chrome, as for portal sign-in; this is not native certificate pinning.
 */
export class BrowserAccountSignIn {
  private readonly relay: string;
  private readonly transport: typeof fetch;
  private session?: Session;
  private busy = false;

  constructor(private readonly dependencies: AccountSignInDependencies) {
    const raw = dependencies.relayUrl ?? DEFAULT_ACCOUNT_RELAY_URL;
    const url = new URL(raw);
    if (normalizeGatewayUrl(raw) !== url.origin || url.pathname !== "/" || url.search || url.hash)
      throw new Error("Account relay must be an HTTPS origin.");
    this.relay = url.origin;
    this.transport = dependencies.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async signIn(profileLabel: string, signal: AbortSignal): Promise<GatewayChoice[]> {
    return this.exclusive(async () => {
      this.session = undefined;
      const name = `Chrome — ${profileLabel.trim()}`.slice(0, 80);
      if (!profileLabel.trim() || profileLabel.trim().length > 120)
        throw new Error("Enter this Chrome profile's name (up to 120 characters).");
      const active = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
      active.throwIfAborted();
      const enrollment = await newEnrollmentRequest(name);
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
      );
      const redirectUrl = this.dependencies.getRedirectURL("omnesis/callback");
      if (!/^https:\/\/[a-p]{32}\.chromiumapp\.org\/omnesis\/callback$/.test(redirectUrl))
        throw invalid();
      const operation = object(
        await this.request(this.relay, "/_relay/v3/desktop/start", active, {
          nonce: enrollment.nonce,
          challenge,
          kind: "browser",
          name,
          redirectUrl,
        }),
      );
      if (
        !uuid(operation.operationId) ||
        !opaque(operation.ticket) ||
        !text(operation.authorizeUrl, 2048)
      )
        throw invalid();
      // The relay's lifetime starts when it receives the request.
      const expiresAt = secondsExpiry(operation.expiresAt, Date.now() + 301_000);
      const launch = new URL(operation.authorizeUrl);
      if (
        launch.origin !== this.relay ||
        launch.pathname !== "/_relay/v3/desktop/begin" ||
        launch.hash ||
        launch.username ||
        launch.password ||
        launch.searchParams.size !== 2 ||
        launch.searchParams.get("operationId") !== operation.operationId ||
        !opaque(launch.searchParams.get("ticket")) ||
        launch.searchParams.get("ticket") === operation.ticket
      )
        throw invalid();
      let redeemed = false;
      try {
        active.throwIfAborted();
        const callback = await abortable(
          this.dependencies.launchWebAuthFlow({ url: launch.href, interactive: true }),
          active,
        );
        if (!callback) throw new Error("Account sign-in was cancelled. Try again when ready.");
        const resultUrl = new URL(callback);
        const expected = new URL(redirectUrl);
        if (
          resultUrl.origin !== expected.origin ||
          resultUrl.pathname !== expected.pathname ||
          resultUrl.hash ||
          resultUrl.username ||
          resultUrl.password ||
          resultUrl.searchParams.size !== 2 ||
          resultUrl.searchParams.get("operationId") !== operation.operationId ||
          !opaque(resultUrl.searchParams.get("completion"))
        )
          throw invalid();
        const result = object(
          await this.request(this.relay, "/_relay/v3/desktop/redeem", active, {
            operationId: operation.operationId,
            ticket: operation.ticket,
            verifier,
            completion: resultUrl.searchParams.get("completion"),
          }),
        );
        if (
          result.status !== "approved" ||
          !text(result.discoveryToken, 16_384) ||
          !hex64(result.accountId)
        )
          throw invalid();
        const sessionExpiry = secondsExpiry(result.expiresAt, expiresAt);
        const signInProof =
          result.signInProof === undefined ? undefined : object(result.signInProof);
        if (signInProof && signInProof.type !== "passkey" && signInProof.type !== "google")
          throw invalid();
        redeemed = true;
        const gateways = await this.directory(result.discoveryToken, active);
        active.throwIfAborted();
        this.session = {
          ...enrollment,
          discoveryToken: result.discoveryToken,
          expiresAt: sessionExpiry,
          gateways,
          ...(signInProof ? { signInProof } : {}),
        };
        return gateways.map((gateway) => ({ ...gateway }));
      } catch (error) {
        if (
          !active.aborted &&
          error instanceof Error &&
          /user did not approve|cancel|closed/i.test(error.message)
        )
          throw new Error("Account sign-in was cancelled. Try again when ready.", { cause: error });
        throw error;
      } finally {
        if (!redeemed)
          await this.request(this.relay, "/_relay/v3/desktop/cancel", AbortSignal.timeout(2000), {
            operationId: operation.operationId,
            ticket: operation.ticket,
          }).catch(() => undefined);
      }
    });
  }

  async connect(
    gateway: GatewayChoice,
    signal: AbortSignal,
    onPending: (code: string) => void,
  ): Promise<AccountConnection> {
    return this.exclusive(async () => {
      const session = this.session;
      if (!session || session.expiresAt <= Date.now())
        throw new Error("Account sign-in expired. Sign in again.");
      const selected = session.gateways.find(
        (choice) =>
          choice.gatewayId === gateway.gatewayId && choice.publicOrigin === gateway.publicOrigin,
      );
      if (!selected) throw new Error("Choose a gateway from this account.");
      const active = AbortSignal.any([signal, AbortSignal.timeout(600_000)]);
      active.throwIfAborted();
      const selection = object(
        await this.request(
          this.relay,
          `/_relay/v3/gateway?gatewayId=${encodeURIComponent(selected.gatewayId)}`,
          active,
          undefined,
          session.discoveryToken,
        ),
      );
      const binding = object(selection.binding);
      if (
        binding.gatewayId !== selected.gatewayId ||
        binding.publicOrigin !== selected.publicOrigin ||
        !text(selection.identityToken, 16_384)
      )
        throw invalid();
      const origin = selected.publicOrigin;
      const config = object(await this.request(origin, "/devices/account/config", active));
      if (
        config.accountSignIn !== true ||
        config.automaticEnrollment !== true ||
        !hex64(config.gatewayFingerprint) ||
        !hex64(config.gatewaySpkiFingerprint)
      )
        throw new Error(
          "Update this gateway before signing in from the extension, or use a pairing code.",
        );
      const challenge = object(
        await this.request(origin, "/devices/account/challenge", active, {}),
      );
      if (!opaque(challenge.challenge)) throw invalid();
      expiry(challenge.expiresAt, Date.now() + 600_000);
      const signature = await enrollmentSignature(
        session.request,
        session.privateKey,
        config.gatewaySpkiFingerprint,
        challenge.challenge,
      );
      let reply = await this.request(origin, "/devices/account/request", active, {
        requestId: session.request.requestId,
        kind: "browser",
        name: session.request.name,
        secret: session.request.secret,
        identityToken: selection.identityToken,
        requireApproval: true,
        deviceKey: {
          publicKey: session.request.devicePublicKey,
          challenge: challenge.challenge,
          signature,
        },
        ...(session.signInProof ? { proof: session.signInProof } : {}),
      });
      // A request is committed to one gateway and challenge. A fresh sign-in is needed to switch.
      this.session = undefined;
      let code: string | undefined;
      let pending = false;
      for (;;) {
        active.throwIfAborted();
        const value = object(reply);
        expiry(value.expiresAt, Date.now() + 601_000);
        if (
          !opaque(value.codeNonce) ||
          (await codeCommitment(value.codeNonce)) !== challenge.challenge
        )
          throw invalid();
        const computed = await comparisonCode(
          session.request,
          config.gatewayFingerprint,
          value.codeNonce,
        );
        if (value.verificationCode !== computed || (code !== undefined && code !== computed))
          throw new Error("Gateway verification codes changed. Start sign-in again.");
        if (value.status === "denied")
          throw new Error("This browser's connection was declined. Sign in again to retry.");
        if (value.status !== "pending" && value.status !== "approved") throw invalid();
        code = computed;
        if (!pending) {
          pending = true;
          onPending(code);
        }
        if (value.status === "approved") {
          if (!text(value.pairingCode, 256)) throw invalid();
          return { gatewayUrl: origin, pairingCode: value.pairingCode, verificationCode: code };
        }
        await (this.dependencies.wait ?? wait)(active);
        reply = await this.request(origin, "/devices/account/poll", active, {
          requestId: session.request.requestId,
          secret: session.request.secret,
        });
      }
    });
  }

  private async directory(token: string, signal: AbortSignal): Promise<GatewayChoice[]> {
    const choices: GatewayChoice[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = object(
        await this.request(
          this.relay,
          `/_relay/v3/gateways${cursor ? `?after=${encodeURIComponent(cursor)}` : ""}`,
          signal,
          undefined,
          token,
        ),
      );
      if (!Array.isArray(result.gateways) || result.gateways.length > 50) throw invalid();
      for (const entry of result.gateways) {
        const value = object(entry);
        if (
          !uuid(value.gatewayId) ||
          typeof value.online !== "boolean" ||
          (value.displayName !== undefined && !text(value.displayName, 200))
        )
          throw invalid();
        if (typeof value.publicOrigin !== "string") throw invalid();
        const origin = normalizeGatewayUrl(value.publicOrigin);
        const expectedHost = await hostedGatewayHostname(value.gatewayId, this.relay);
        if (
          value.publicOrigin !== origin ||
          new URL(origin).hostname !== expectedHost ||
          choices.some((choice) => choice.gatewayId === value.gatewayId)
        )
          throw invalid();
        choices.push({
          gatewayId: value.gatewayId,
          publicOrigin: origin,
          online: value.online,
          ...(typeof value.displayName === "string" ? { displayName: value.displayName } : {}),
        });
      }
      if (result.nextCursor === undefined) return choices;
      if (!uuid(result.nextCursor) || result.nextCursor === cursor || result.gateways.length === 0)
        throw invalid();
      cursor = result.nextCursor;
    }
    throw new Error("Too many gateways in this account.");
  }

  private async request(
    origin: string,
    path: string,
    signal: AbortSignal,
    body?: unknown,
    token?: string,
  ): Promise<unknown> {
    signal.throwIfAborted();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    return abortable(
      (async () => {
        const response = await this.transport(origin + path, {
          method: body === undefined ? "GET" : "POST",
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: timeout,
          headers: {
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 404 || response.status === 400)
            throw new Error(
              "Account sign-in needs an updated relay and gateway. Update Omnesis, or use a pairing code.",
            );
          if (response.status === 429)
            throw new Error("Too many sign-in attempts. Wait a moment and try again.");
          throw new Error(
            "Omnesis account sign-in could not continue. Try again, or use a pairing code.",
          );
        }
        return JSON.parse(await readBoundedResponseText(response, 256 * 1024)) as unknown;
      })(),
      timeout,
    );
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error("An account sign-in is already in progress.");
    this.busy = true;
    try {
      return await action();
    } finally {
      this.busy = false;
    }
  }
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function wait(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1500);
    signal.addEventListener("abort", abort, { once: true });
  });
}
