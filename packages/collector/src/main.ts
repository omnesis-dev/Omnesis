// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Load $OMNESIS_CONFIG_DIR/.env before any env read (incl. resolveGatewayUrl).
import "./load-env.js";
import { pathToFileURL } from "node:url";
import { pairedGatewayRequestUrl, pairedLogicalGatewayUrl } from "@omnesis/cloud-relay/bootstrap";
import {
  applyPrivateUmask,
  acquireUpdateLock,
  assertNotCloudflareAccessRefusal,
  cloudflareAccessRefusal,
  enableGatewayAccess,
  createLogger,
  toErrorMessage,
  DEFAULT_CONFIG_DIR,
  readPairingTokenFile,
  writeCollectorTokenFile,
  ensureGatewayTrust,
  GatewayCertificateChangedError,
  isTlsCertError,
  classifyCollectorAuth,
  collectorHostname,
  credentialEverAuthenticated,
  needsPairingLogLine,
  readCollectorPairingState,
  repairCommandFor,
  tokenFingerprint,
  writeCollectorPairingState,
  discoverGatewayViaMdns,
  localGatewayRequestUrl,
  primeSecretFileKeyCache,
  readPackageVersion,
  runningSourceCommit,
  ownedProcessCleanupReceipt,
  installParentShutdownHandler,
  SOURCE_CONTRACT_WIRE_RANGE,
  type AudioTranscribeFn,
  type OcrFn,
  type WsCommand,
  type WsRequestPayload,
  type WsResponsePayload,
  runsInManagedRuntime,
  setDefaultPhoneRegion,
} from "@omnesis/core";
import {
  HttpGatewayClient,
  GatewayWsClient,
  PAIRED_TRANSPORT_WS_HEARTBEAT_TIMEOUT_MS,
  requireGatewaySourceContract,
} from "@omnesis/gateway-client";
import { defaultScopesForDeviceKind } from "@omnesis/types";
import { isTranscriptionVocabularyEnabled, type OmnesisConfig } from "@omnesis/config";
import { createAttachmentExtractor } from "@omnesis/attachments";
import { SyncEngine } from "./sync-engine.js";
import {
  createConfigRefreshQueue,
  fetchConfigWithBackoff,
  toLegacyConfig,
} from "./gateway-config.js";
import { SourceManager } from "./source-manager.js";
import { buildSourceRemovedAck } from "./ws-ack-builders.js";
import { createSourceWsHandlers } from "./source-ws-handlers.js";
import { createCommandDispatch, type CommandDispatch } from "./ws-command-dispatch.js";
import { createCliUpdater, registerSelfUpdateCommand } from "./self-update.js";
import { handOverToServiceManager, startRelaunchGuard } from "./service-restart.js";
import { processFailureVerdict } from "./process-failure-policy.js";
import { collectorDeviceName } from "./device-name.js";
import { CollectorDoctor } from "./doctor.js";
import { prepareCollectorStorageEncryption } from "./storage-encryption.js";
import { CollectorDoctorVitals } from "./doctor-process-vitals.js";
import { createGatewayCommandHandler } from "./gateway-command-handler.js";

/**
 * Product version of this collector build, announced in every hello so the
 * gateway's version ledger can tell a current collector from one whose host
 * has not been updated.
 */
const COLLECTOR_VERSION = readPackageVersion(import.meta.url);
const COLLECTOR_STARTED_AT = Date.now();
import { detectDocumentIngestionContext } from "./phone-region.js";
import { toSyncStatusPayload } from "./sync-status-payload.js";
import { startEventLoopWatchdog } from "./event-loop-watchdog.js";
import { CollectorOwnedProcessShutdown } from "./owned-process-shutdown.js";
import { WithheldDocumentPartsLedger } from "./withheld-document-parts.js";
import type { ConfigStatusResult } from "@omnesis/core/doctor";
import type { TriggerSyncResult } from "./sync-dispatcher.js";

const log = createLogger("collector");
const ownedShutdown = new CollectorOwnedProcessShutdown(
  () =>
    log.error("Collector process cleanup could not be confirmed; retaining the process for review"),
  (code) => process.exit(code),
);
applyPrivateUmask();

const DEFAULT_GATEWAY_URL = "https://localhost:7600";

/**
 * How often a disconnected collector asks the gateway whether its credential
 * is still good. Long enough that a gateway restart or a flaky link never
 * costs more than one probe per minute; short enough that an operator who
 * has just revoked a device sees the collector park itself while they are
 * still watching.
 */
const PAIRING_WATCHDOG_INTERVAL_MS = 60_000;

/** Bound on one credential probe. Shorter than the watchdog's own interval. */
const PROBE_TIMEOUT_MS = 15_000;

/** Wallclock cap on draining in-flight syncs before the process stops. */
const SHUTDOWN_DRAIN_MS = 30_000;

/** The operator's OCR deadline, or undefined for the client's default. */
function ocrTimeoutMsFromConfig(config: OmnesisConfig): number | undefined {
  const seconds = config.inference?.ocr?.requestTimeoutSeconds;
  return seconds === undefined ? undefined : seconds * 1000;
}

function ocrEnabledFromConfig(config: OmnesisConfig): boolean {
  const assignment = config.inference?.assignments?.ocr;
  return (
    typeof assignment === "string" &&
    assignment.trim().length > 0 &&
    assignment.trim() !== "disabled"
  );
}

/**
 * How long the device WebSocket may hear nothing before it reconnects. A
 * collector that reaches its gateway through the paired transport notices a
 * dead route sooner (see the tunable); every other collector keeps the
 * client's default.
 */
export function wsHeartbeatTimeoutMs(): number | undefined {
  return pairedGatewayRequestUrl() ? PAIRED_TRANSPORT_WS_HEARTBEAT_TIMEOUT_MS : undefined;
}

/**
 * Resolve the gateway URL the collector should connect to.
 *
 * Priority:
 *   1. `OMNESIS_GATEWAY_URL` env var — explicit operator override, used as-is.
 *   2. `OMNESIS_MDNS_DISABLE=1` — skip discovery, fall straight to localhost.
 *   3. mDNS / Bonjour LAN discovery — find an `_omnesis._tcp` gateway on
 *      the same LAN. On a hit, use its URL (and surface the advertised TLS
 *      fingerprint for the TOFU flow); on a miss, fall back to localhost.
 *
 * The discovered fingerprint is returned so `main()` can hand it to the
 * trust flow as the first-sight fingerprint — a non-interactive collector on
 * a fresh host can then trust the discovered gateway without a TTY prompt.
 */
export interface GatewayUrlResolution {
  url: string;
  /**
   * Where the URL came from: this device's relay pairing, the operator's
   * setting, the LAN, or the built-in default.
   */
  source: "paired" | "env" | "mdns" | "default";
  fingerprint?: string;
}

export async function resolveGatewayUrl(): Promise<GatewayUrlResolution> {
  const paired = pairedGatewayRequestUrl();
  if (paired) return { url: paired, source: "paired" };
  const override = process.env.OMNESIS_GATEWAY_URL;
  if (override) return { url: override, source: "env" };

  if (process.env.OMNESIS_MDNS_DISABLE === "1")
    return { url: DEFAULT_GATEWAY_URL, source: "default" };

  const discovered = await discoverGatewayViaMdns({ timeoutMs: 3000 });
  if (discovered) {
    log.info(`Discovered gateway via mDNS at ${discovered.url}`);
    return { url: discovered.url, source: "mdns", fingerprint: discovered.fingerprint };
  }
  return { url: DEFAULT_GATEWAY_URL, source: "default" };
}

/**
 * The gateway URLs the Cloudflare Access service token may be offered to:
 * only one the operator named. A gateway found over mDNS is whatever answered
 * on the LAN, and the default is this machine, which Access never fronts.
 */
export function gatewayAccessTargets(resolution: GatewayUrlResolution): string[] {
  return resolution.source === "env" ? [resolution.url] : [];
}

/** Convert the engine's source-id buckets into the numeric WS acknowledgement contract. */
function toSourceSyncResponse(result: TriggerSyncResult): WsResponsePayload<"source.sync"> {
  return {
    ok: !result.error,
    triggered: result.triggered.length,
    skipped: result.skipped.length,
    disabled: result.disabled.length,
    restarting: result.restarting.length,
    ...(result.error ? { error: result.error } : {}),
  };
}

/** How often a source that could not be set up here is tried again. */
const UNHOSTED_RETRY_INTERVAL_MS = 5 * 60_000;

/**
 * Answer a `source.sync` command: route the requested source to the engine and
 * map its result buckets to the protocol's counts. A source this host could
 * not set up is tried again first, so asking for a sync recovers it once the
 * cause is gone. A `restart` starts the source over, aborting a run already in
 * flight; the answer comes back at once, before that run has unwound.
 */
export async function handleSourceSyncCommand(
  engine: Pick<SyncEngine, "triggerSync">,
  manager: Pick<SourceManager, "retryUnhostedSources">,
  payload: WsRequestPayload<"source.sync">,
): Promise<WsResponsePayload<"source.sync">> {
  await manager.retryUnhostedSources(payload.sourceId);
  return toSourceSyncResponse(
    engine.triggerSync(payload.sourceId, { restart: payload.restart === true }),
  );
}

/**
 * Register the gateway-owned source update path on the collector dispatcher.
 * Updates must flow through snapshot reconciliation: toggling enabled state
 * alone would discard persisted source metadata such as multi-device mode.
 */
export function registerSourceUpdatedCommand(
  dispatch: CommandDispatch,
  manager: Pick<SourceManager, "applySourcesSnapshot">,
): void {
  dispatch.register("source.updated", async ({ source }) => {
    if (!source) return { ok: true, applied: false };
    log.info(`Gateway → collector source.updated: ${source.id} enabled=${source.enabled}`);
    try {
      await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: true };
    } catch (err) {
      log.error(`source.updated handler failed for ${source.id}: ${toErrorMessage(err)}`);
      return { ok: false, error: toErrorMessage(err) };
    }
  });
}

/**
 * Block until the gateway responds to /health, and return the URL that
 * answered. Token-independent — used before the auto-pair probe so we don't
 * fail-fast on startup race.
 *
 * A gateway on this machine is tried over loopback first. `OMNESIS_GATEWAY_URL`
 * records the address other machines use, which may not resolve here: a
 * collector unit written before installs recorded loopback for it still names
 * `omnesis.local`, which Homebrew's node cannot resolve on macOS. The check
 * runs on every attempt because at boot the collector can start before its
 * gateway holds the config directory. The recorded address is still tried
 * when loopback does not answer — a certificate that does not name localhost
 * (an operator-supplied or tailnet one) is reached by the name it carries —
 * and only the recorded address runs the trust flow, so loopback never pins
 * a certificate.
 *
 * Trust-aware: when a supervisor starts collector and gateway together on
 * the same host, the collector's startup trust step can run before the
 * gateway has generated its self-signed cert — the saved cert appears on
 * disk only after the gateway boots. On a TLS cert error this loop re-runs
 * the trust flow so the freshly written `<configDir>/tls/cert.pem` gets
 * picked up instead of looping on an untrusted handshake forever.
 *
 * Each probe is bounded by `PROBE_TIMEOUT_MS`: a connection the gateway
 * accepted but never answered would otherwise hold this loop forever, since
 * an unanswered request neither succeeds nor fails. An abandoned probe counts
 * as no answer, and the next attempt opens a fresh connection.
 */
export async function waitForGateway(
  gatewayUrl: string,
  configDir: string,
  discoveredFingerprint: string | undefined,
): Promise<string> {
  const deadlineLog = 5000;
  // Once a rotation has been refused nothing changes without the operator;
  // the probe that re-reads the served certificate then runs every 30 s.
  const refusedRetryMs = 30_000;
  let lastLog = 0;
  let nextTrustAttempt = 0;
  let certificateChanged: GatewayCertificateChangedError | null = null;
  let accessRefused: string | null = null;
  while (true) {
    const local = localGatewayRequestUrl(gatewayUrl, configDir);
    if (local !== gatewayUrl) {
      try {
        const res = await boundedProbe(`${local}/health`);
        if (res.ok) {
          log.info(
            `The gateway on this machine answers at ${local}; using it instead of ${gatewayUrl}`,
          );
          return local;
        }
      } catch {
        // Not over loopback; the recorded address is tried next.
      }
    }
    try {
      const res = await boundedProbe(`${gatewayUrl}/health`);
      // Access answers a refused request with its login page, a 200 that is
      // not the gateway; the gateway is only up when it answers itself.
      const refusal = await cloudflareAccessRefusal(`${gatewayUrl}/health`, res);
      accessRefused = refusal?.message ?? null;
      if (refusal && !res.bodyUsed) await res.body?.cancel().catch(() => undefined);
      else if (res.ok) return gatewayUrl;
    } catch (err) {
      if (isTlsCertError(err) && Date.now() >= nextTrustAttempt) {
        try {
          // A saved certificate the gateway no longer serves is followed only
          // when the operator's OMNESIS_TRUST_FINGERPRINT names the new one;
          // the refusal says what to check before re-trusting.
          await ensureGatewayTrust({
            gatewayUrl,
            configDir,
            discoveredFingerprint,
            verifyServed: true,
          });
        } catch (trustErr) {
          if (trustErr instanceof GatewayCertificateChangedError) {
            if (certificateChanged?.servedFingerprint !== trustErr.servedFingerprint) {
              log.error(trustErr.message);
            }
            certificateChanged = trustErr;
            nextTrustAttempt = Date.now() + refusedRetryMs;
          }
        }
      }
    }
    if (Date.now() - lastLog > deadlineLog) {
      const where = local === gatewayUrl ? gatewayUrl : `${gatewayUrl} (or ${local})`;
      if (accessRefused) log.error(accessRefused);
      else
        log.warn(
          certificateChanged
            ? `Waiting for gateway at ${where}: its certificate changed (sha256:${certificateChanged.servedFingerprint}) and is not trusted here`
            : `Waiting for gateway at ${where}...`,
        );
      lastLog = Date.now();
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * GET `url`, abandoned after `PROBE_TIMEOUT_MS` without an answer. The bound
 * is a timer rather than `AbortSignal.timeout` so it runs on the same clock as
 * the retry loops around it.
 */
async function boundedProbe(url: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`No answer from ${url} within ${PROBE_TIMEOUT_MS}ms`)),
    PROBE_TIMEOUT_MS,
  );
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * HTTP status the gateway answered a token probe with, or null on no answer.
 * The body is discarded without being read — only the status matters, and
 * `/config` is large enough that draining it every minute would be waste.
 * Bounded, because a blackholed link never answers and never errors either.
 */
async function probeTokenStatus(gatewayUrl: string, token: string): Promise<number | null> {
  try {
    const res = await fetch(`${gatewayUrl}/config`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // Cloudflare turning the probe away says nothing about the device token:
    // the gateway never saw it, so it is no answer rather than a 401 or a 200.
    const refused = (await cloudflareAccessRefusal(`${gatewayUrl}/config`, res)) !== null;
    if (!res.bodyUsed) await res.body?.cancel().catch(() => undefined);
    return refused ? null : res.status;
  } catch {
    return null;
  }
}

/** What a token probe learned: the status, and the device the gateway says it is. */
export interface TokenIdentity {
  status: number | null;
  /** The gateway's name for the device the token belongs to, when it said. */
  deviceName?: string;
  deviceId?: string;
}

/**
 * Probe a token by asking the gateway who it is (`/whoami`, readable by any
 * token). The answer names the device the gateway registered — which a
 * collector paired with a code does not otherwise know: the code's name, or
 * the one the redeem suggested, not the `<host>-collector` this process would
 * derive. A gateway without the route answers 404, and is probed the old way.
 */
export async function probeTokenIdentity(
  gatewayUrl: string,
  token: string,
): Promise<TokenIdentity> {
  let res: Response;
  try {
    res = await fetch(`${gatewayUrl}/whoami`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch {
    return { status: null };
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => undefined);
    return { status: await probeTokenStatus(gatewayUrl, token) };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { status: res.status };
  }
  const body = (await res.json().catch(() => null)) as {
    deviceId?: unknown;
    deviceName?: unknown;
  } | null;
  return {
    status: res.status,
    ...(typeof body?.deviceName === "string" && body.deviceName.trim()
      ? { deviceName: body.deviceName }
      : {}),
    ...(typeof body?.deviceId === "string" && body.deviceId ? { deviceId: body.deviceId } : {}),
  };
}

/** What `resolveCollectorToken` concluded. */
export type CollectorTokenResolution =
  | { outcome: "token"; token: string }
  /** The gateway refused a credential that used to work: revoked device. */
  | { outcome: "needs-pairing" };

/**
 * Resolve the collector's auth token, self-pairing if necessary.
 *
 * Priority:
 *   1. `<configDir>/collector-token` (the token written by a prior
 *      self-pair). If it still authenticates, use it.
 *   2. Fall back to `OMNESIS_TOKEN` / `<configDir>/token` (bootstrap admin)
 *      and self-pair a `kind=collector` device under this host's name with
 *      the collector kind's canonical grant (`defaultScopesForDeviceKind`).
 *      Save the returned token to `collector-token` so subsequent runs skip
 *      pairing. The gateway adopts a revoked row of the same name and kind,
 *      so a revoked local collector comes back onto its own identity.
 *
 * The self-pair branch covers two real scenarios:
 *   - First run after `omnesis devices revoke <this-collector>` on the
 *     gateway host: the prior collector token is dead but the bootstrap
 *     admin token is intact.
 *   - Fresh install: only the bootstrap token exists; the collector should
 *     self-register rather than the operator running curl by hand.
 *
 * Self-pairing needs an admin credential, which a revoked device does not
 * have — deliberately, because letting one back in is exactly what revoking
 * exists to prevent. When the credential that used to work is refused and no
 * admin credential is at hand, this returns `needs-pairing` so the caller can
 * say so once and stop, rather than retrying a token that will never be
 * accepted again. The recovery is an operator-minted repair code.
 */
export async function resolveCollectorToken(
  gatewayUrl: string,
  configDir: string,
  opts: { selfPairRetryDelaysMs?: readonly number[]; allowSelfPair?: boolean } = {},
): Promise<CollectorTokenResolution> {
  const persisted = readCollectorPairingState(configDir);
  // The name this collector last paired as is the identity the gateway knows
  // it by: a revoked row is adopted back by name, so registering under a name
  // derived afresh — a renamed host, or a container that now reports the
  // host's name instead of its own — would leave that row and its sources
  // behind and add a second one.
  const deviceName = persisted?.deviceName || collectorDeviceName();

  // A saved collector token from a prior self-pair is always preferred.
  const existing = await readPairingTokenFile(configDir, "collector-token");
  let existingWasRefused = false;
  if (existing) {
    const identity = await probeTokenIdentity(gatewayUrl, existing);
    const verdict = classifyCollectorAuth({
      status: identity.status,
      everAuthenticated: credentialEverAuthenticated(persisted, {
        token: existing,
        gatewayUrl: pairedLogicalGatewayUrl(gatewayUrl),
      }),
    });
    if (verdict === "authenticated") {
      // The gateway's name for this device is the one every command and the
      // installer's banner must use; the derived one is only a fallback.
      recordCollectorPaired({
        configDir,
        gatewayUrl,
        deviceName: identity.deviceName ?? deviceName,
        deviceId: identity.deviceId ?? persisted?.deviceId,
        token: existing,
      });
      return { outcome: "token", token: existing };
    }
    existingWasRefused = verdict === "needs-pairing";
  }

  if (opts.allowSelfPair === false) return { outcome: "needs-pairing" };

  // Find a bootstrap/admin token to self-pair with. OMNESIS_TOKEN env var
  // takes priority (remote collectors where the token file isn't local),
  // then the local token file.
  const bootstrap = process.env.OMNESIS_TOKEN || (await readPairingTokenFile(configDir, "token"));
  if (!bootstrap) {
    if (existingWasRefused) return { outcome: "needs-pairing" };
    throw new Error(
      "No auth token found. Start the gateway first (auto-generates one), or set OMNESIS_TOKEN.",
    );
  }

  log.info(
    `No valid collector token found — self-pairing as ${deviceName} using bootstrap admin token`,
  );

  const res = await withSelfPairRetries(
    () =>
      fetch(`${gatewayUrl}/admin/devices`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bootstrap}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: deviceName,
          kind: "collector",
          scopes: defaultScopesForDeviceKind("collector"),
          capabilities: {
            hostname: collectorHostname(),
            platform: process.platform,
            version: COLLECTOR_VERSION,
          },
        }),
      }),
    opts.selfPairRetryDelaysMs ?? SELF_PAIR_RETRY_DELAYS_MS,
  );
  await assertNotCloudflareAccessRefusal(`${gatewayUrl}/admin/devices`, res);
  if (!res.ok) {
    // The credential offered as bootstrap is not an admin one either. If some
    // credential here used to be accepted by this gateway, that is a revoke:
    // this host cannot self-pair its way back and must say so once.
    const verdict = classifyCollectorAuth({
      status: res.status,
      everAuthenticated:
        existingWasRefused ||
        credentialEverAuthenticated(persisted, {
          token: bootstrap,
          gatewayUrl: pairedLogicalGatewayUrl(gatewayUrl),
        }),
    });
    if (verdict === "needs-pairing") return { outcome: "needs-pairing" };
    const txt = await res.text().catch(() => "");
    throw new Error(`Self-pair failed (${res.status}): ${txt || "unknown error"}`);
  }
  const body = (await res.json()) as {
    token?: string;
    reclaimed?: boolean;
    device?: { id: string; name: string };
  };
  if (!body.token) throw new Error("Self-pair response missing token");

  const tokenPath = writeCollectorTokenFile(body.token, configDir);
  log.info(
    `${body.reclaimed ? "Reclaimed" : "Self-paired"} collector device id=${body.device?.id} → token saved to ${tokenPath}`,
  );
  recordCollectorPaired({
    configDir,
    gatewayUrl,
    deviceName: body.device?.name ?? deviceName,
    deviceId: body.device?.id,
    token: body.token,
  });
  return { outcome: "token", token: body.token };
}

/**
 * How long apart the self-pair request is tried again when the transport
 * gives out or the gateway answers that it is not ready: about two minutes in
 * all. A gateway that has just answered `/health` can still drop the next
 * request, a busy one closing the kept-alive socket the request went out on
 * ("other side closed"). Exiting there took a combined container down with
 * it, gateway and all, over one dropped connection.
 */
const SELF_PAIR_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000] as const;

/** Statuses a gateway answers while it is starting or overloaded, not refusals. */
const SELF_PAIR_RETRY_STATUSES = new Set([502, 503, 504]);

/** Whether a thrown fetch failure is the transport giving out, read across its cause chain. */
function isTransportFailure(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e: unknown = err; e instanceof Error && !seen.has(e); e = e.cause) {
    seen.add(e);
    const code = (e as { code?: unknown }).code;
    const text = `${e.message} ${typeof code === "string" ? code : ""}`;
    if (
      /fetch failed|other side closed|terminated|socket hang up|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT/.test(
        text,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Send the self-pair request, again after each delay while it fails in
 * transit or the gateway answers 502/503/504. A refusal (401, 403, 409, …)
 * or any other error returns or throws at once. A request whose response was
 * lost after the gateway registered the device is answered 409 on the retry,
 * which surfaces as the failure it is rather than a second device.
 */
export async function withSelfPairRetries(
  send: () => Promise<Response>,
  delaysMs: readonly number[],
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const delay = delaysMs[attempt];
    let res: Response;
    try {
      res = await send();
    } catch (err) {
      if (delay === undefined || !isTransportFailure(err)) throw err;
      log.warn(
        `Self-pair request did not reach the gateway (${err instanceof Error ? err.message : String(err)}); trying again in ${Math.round(delay / 1000)}s`,
      );
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }
    if (delay === undefined || !SELF_PAIR_RETRY_STATUSES.has(res.status)) return res;
    await res.body?.cancel().catch(() => undefined);
    log.warn(
      `Gateway answered the self-pair with ${res.status}; trying again in ${Math.round(delay / 1000)}s`,
    );
    await new Promise((r) => setTimeout(r, delay));
  }
}

/** Persist "this credential authenticated" so a later 401 is classifiable. */
function recordCollectorPaired(input: {
  configDir: string;
  gatewayUrl: string;
  deviceName: string;
  deviceId?: string | undefined;
  token: string;
}): void {
  writeCollectorPairingState(input.configDir, {
    state: "paired",
    deviceName: input.deviceName,
    ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    gatewayUrl: pairedLogicalGatewayUrl(input.gatewayUrl),
    tokenFingerprint: tokenFingerprint(input.token),
    lastAuthenticatedAt: Date.now(),
    unauthorizedAt: null,
    repairCommand: null,
  });
}

/**
 * Record the lockout, say it once, and stop. There is nothing this process
 * can do without a credential, and a daemon that keeps knocking on a 401
 * buries the one line that explains the fix. A clean exit parks the unit on
 * both platforms — systemd's `Restart=on-failure` and launchd's
 * `KeepAlive { SuccessfulExit: false }` — leaving the reason on disk for
 * `omnesis service status` to read, so the operator starts the collector
 * again once the repaired credential is saved.
 */
async function haltForRepair(input: {
  configDir: string;
  gatewayUrl: string;
  deviceName: string;
  token: string | null;
  lastAuthenticatedAt: number | null;
}): Promise<never> {
  writeCollectorPairingState(input.configDir, {
    state: "needs-pairing",
    deviceName: input.deviceName,
    gatewayUrl: pairedLogicalGatewayUrl(input.gatewayUrl),
    tokenFingerprint: input.token ? tokenFingerprint(input.token) : "",
    lastAuthenticatedAt: input.lastAuthenticatedAt,
    unauthorizedAt: Date.now(),
    repairCommand: repairCommandFor(input.deviceName),
  });
  log.error(
    needsPairingLogLine({
      deviceName: input.deviceName,
      gatewayUrl: pairedLogicalGatewayUrl(input.gatewayUrl),
      configDir: input.configDir,
    }),
  );
  // Writes to a pipe — which is what stderr is under a service manager — are
  // asynchronous on POSIX, and `process.exit` does not flush them. The line
  // above is the whole recovery path, so wait for it to leave the process.
  await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
  return ownedShutdown.finish(0);
}

/**
 * Collector daemon entrypoint. Exported so `omnesis collector run` can host
 * the collector inside the CLI binary; also launched directly when this
 * module is the process entrypoint (see the guard at the bottom).
 */
export async function main() {
  // Under launchd, a guard beside this process starts it again however it
  // dies other than a clean exit: launchd itself may not.
  void startRelaunchGuard();
  // Before the rest of startup, so a stall anywhere in it is bounded too.
  startEventLoopWatchdog({ exitHold: ownedShutdown.exitHold });
  const configDir = process.env.OMNESIS_CONFIG_DIR ?? DEFAULT_CONFIG_DIR;
  const sourceCommit = runningSourceCommit(configDir, import.meta.url, COLLECTOR_STARTED_AT);
  await primeSecretFileKeyCache({ configDir }).catch((err) => {
    if (ownedShutdown.observeFailure(err)) throw err;
    log.warn(
      `Could not prime secret-file root key cache: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  // The keys the provider stores open with must exist on this host before
  // the first sync; a collector that cannot honour armed encryption refuses
  // to start rather than opening a store plaintext.
  await prepareCollectorStorageEncryption(configDir).catch(async (err) => {
    ownedShutdown.observeFailure(err);
    log.error(`Cannot start: ${err instanceof Error ? err.message : String(err)}`);
    // The line above is the whole remedy; let it leave the stderr pipe.
    await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
    return ownedShutdown.finish(1);
  });

  const resolution = await resolveGatewayUrl();
  const { url: requestedGatewayUrl, fingerprint } = resolution;

  // A gateway discovered over mDNS publishes its TLS fingerprint in the
  // service TXT record. It stands in for OMNESIS_TRUST_FINGERPRINT on first
  // sight, so the self-signed cert is accepted non-interactively — and for
  // first sight only: trust already saved is never moved by a LAN record.
  const discoveredFingerprint = fingerprint ?? undefined;

  // A gateway behind Cloudflare Access is reached with this machine's service
  // token on every request and on the WebSocket upgrade. Read before the first
  // request, so the trust probe below already carries it.
  try {
    await enableGatewayAccess(gatewayAccessTargets(resolution), configDir);
  } catch (err) {
    ownedShutdown.observeFailure(err);
    log.error(`Cannot start: ${toErrorMessage(err)}`);
    return ownedShutdown.finish(1);
  }

  try {
    const tofu = await ensureGatewayTrust({
      gatewayUrl: requestedGatewayUrl,
      configDir,
      discoveredFingerprint,
    });
    if (tofu.action === "insecure-mode") {
      log.warn("OMNESIS_INSECURE_TLS is set — TLS certificate verification disabled");
    }
  } catch (err) {
    ownedShutdown.observeFailure(err);
    log.error(`TLS trust failed: ${toErrorMessage(err)}`);
    return ownedShutdown.finish(1);
  }

  const gatewayUrl = await waitForGateway(requestedGatewayUrl, configDir, discoveredFingerprint);
  // Later parts of split documents withheld from a gateway that does not
  // store them, and whether the gateway the last check reached does.
  const withheldParts = new WithheldDocumentPartsLedger(configDir);
  let gatewayStoresParts: boolean | undefined;
  const onGatewayStoresParts: Array<() => void> = [];
  const requireSourceContract = async () => {
    const peer = await requireGatewaySourceContract(gatewayUrl);
    const gained = peer.documentItems && gatewayStoresParts === false;
    gatewayStoresParts = peer.documentItems;
    if (gained) for (const listener of onGatewayStoresParts) listener();
    return peer;
  };
  // Refuse before pairing, loading sources, or starting authentication. The
  // same check guards requests and commands for a gateway replaced at runtime.
  await requireSourceContract();

  const deviceName = readCollectorPairingState(configDir)?.deviceName || collectorDeviceName();
  const halt = async (): Promise<never> =>
    haltForRepair({
      configDir,
      gatewayUrl,
      deviceName,
      token: await readPairingTokenFile(configDir, "collector-token"),
      lastAuthenticatedAt: readCollectorPairingState(configDir)?.lastAuthenticatedAt ?? null,
    });

  let resolved: CollectorTokenResolution;
  try {
    resolved = await resolveCollectorToken(gatewayUrl, configDir, {
      allowSelfPair: process.env.OMNESIS_DESKTOP_COLLECTOR_RESTART !== "1",
    });
  } catch (err) {
    ownedShutdown.observeFailure(err);
    log.error(toErrorMessage(err));
    return ownedShutdown.finish(1);
  }
  // `halt` exits the process; returning it also narrows `resolved` below.
  if (resolved.outcome === "needs-pairing") return halt();
  const token = resolved.token;

  log.info(`Starting collector → ${gatewayUrl}`);

  const gateway = new HttpGatewayClient(gatewayUrl, token, {
    beforeRequest: requireSourceContract,
    withheldParts,
  });
  log.info(`Connected to gateway at ${gatewayUrl}`);

  const ingestionContext = detectDocumentIngestionContext();
  setDefaultPhoneRegion(ingestionContext.phoneRegion);
  log.info(
    `Phone region ${ingestionContext.phoneRegion} (${ingestionContext.phoneRegionSource}, locale ${ingestionContext.locale ?? "unknown"})`,
  );

  // Fetch the unified config from the gateway. Retries forever with backoff;
  // returns a cached copy (<24h old) as a stopgap if the gateway is briefly
  // unreachable at boot. WS `config.changed` drives live updates.
  let configStatus: ConfigStatusResult = {
    ok: true,
    version: 0,
    lastLoadedAt: 0,
    lastWrittenAt: null,
    lastError: null,
  };
  const configFetchContext = {
    gateway,
    configDir,
    onLoaded: (version: number) => {
      configStatus = {
        ok: true,
        version,
        lastLoadedAt: Date.now(),
        lastWrittenAt: null,
        lastError: null,
      };
    },
    onLoadError: (error: Error) => {
      configStatus = {
        ...configStatus,
        ok: false,
        lastError: { at: Date.now(), message: error.message },
      };
    },
  };
  const unifiedConfig = await fetchConfigWithBackoff(configFetchContext);
  let ocrEnabled = ocrEnabledFromConfig(unifiedConfig);
  let transcriptionVocabularyEnabled = isTranscriptionVocabularyEnabled(unifiedConfig);
  gateway.setOcrRequestTimeoutMs(ocrTimeoutMsFromConfig(unifiedConfig));
  const config = toLegacyConfig(unifiedConfig);

  const engine = new SyncEngine(gateway, {
    ingestionContext,
    enforceReadAccess: runsInManagedRuntime(),
    // A source whose later parts were withheld reads everything again in
    // place once the gateway stores parts, on its next run.
    inPlaceRereads: {
      begin: (sourceId) =>
        gatewayStoresParts === true ? withheldParts.beginReread(sourceId) : undefined,
      settle: (sourceId, token) => withheldParts.settle(sourceId, token),
    },
  });
  // A gateway upgraded while this collector runs: start those runs now.
  onGatewayStoresParts.push(() => {
    for (const sourceId of withheldParts.pendingSources()) {
      engine.triggerSync(sourceId, { reason: "resync" });
    }
  });
  ownedShutdown.attach(engine.permissionAccess);
  // Voice notes are transcribed through the gateway. Image / scanned-PDF OCR is
  // additionally gated by the live config assignment so "OCR disabled" never
  // turns into a sync-time call to /inference/ocr.
  const transcribeAudio: AudioTranscribeFn = (data, mimeType, opts) =>
    gateway.transcribe(data, mimeType, opts);
  const ocr: OcrFn = (data, mimeType, opts) => gateway.ocr(data, mimeType, opts);
  const manager = new SourceManager(engine, gateway, config, {
    // STT feeds two paths from the same gateway fn: conversation sources get
    // `transcribeAudio` for inline transcription (threaded per-source by the
    // instantiator), and document sources get it inside the shared extractor as
    // `transcribe` so audio attachments become child docs.
    extractAttachment: createAttachmentExtractor({
      ocr,
      ocrEnabled: () => ocrEnabled,
      transcribe: transcribeAudio,
    }),
    transcribeAudio,
    isTranscriptionVocabularyEnabled: () => transcriptionVocabularyEnabled,
    configDir,
    ingestionContext,
  });

  // Source registry is owned by the gateway. The collector waits for
  // the `sources.snapshot` WS command below to learn which sources to host.

  // Gateway WebSocket: bidirectional. Used for:
  //   - sync.status events emitted upstream (gateway sync-status registry)
  //   - source.add/remove/update/sync/debug commands from gateway (Phase 2)
  //   - sources.snapshot push from gateway on connect (Phase 2)
  //
  // IMPORTANT: connect to the gateway BEFORE starting the initial sync loop.
  // engine.startSyncLoop() awaits Promise.allSettled across every source's
  // initial sync — for users with large backlogs (e.g. 100k+ Gmail messages)
  // that can take hours. Without an upstream WS connection during that time,
  // the gateway's SyncStatusRegistry stays empty and reconnection after a
  // gateway restart never happens (wsClient.connect() would be queued behind
  // the unfinished sync).
  // A gateway that rotates its certificate while this collector is up: the
  // socket fails to verify, and before the next attempt the saved copy is
  // re-read (on the gateway host that is the gateway's own file, so the new
  // certificate is followed at once) or the refusal is logged, once per
  // certificate.
  let refusedFingerprint: string | null = null;
  let retrustInFlight = false;
  const retrustOnCertError = (error: unknown): void => {
    if (!isTlsCertError(error) || retrustInFlight) return;
    retrustInFlight = true;
    void ensureGatewayTrust({ gatewayUrl, configDir, discoveredFingerprint, verifyServed: true })
      .then(() => {
        refusedFingerprint = null;
      })
      .catch((trustErr: unknown) => {
        if (trustErr instanceof GatewayCertificateChangedError) {
          if (refusedFingerprint !== trustErr.servedFingerprint) {
            refusedFingerprint = trustErr.servedFingerprint;
            log.error(trustErr.message);
          }
        } else {
          log.warn(`Gateway certificate could not be re-checked: ${toErrorMessage(trustErr)}`);
        }
      })
      .finally(() => {
        retrustInFlight = false;
      });
  };

  const wsClient = new GatewayWsClient(gatewayUrl, token, {
    heartbeatTimeoutMs: wsHeartbeatTimeoutMs(),
    onSocketError: retrustOnCertError,
    onAuthenticated: (identity) => {
      if (runsInManagedRuntime() && process.connected && process.send) {
        process.send({ type: "desktop-collector-ready", deviceId: identity.deviceId }, () => {});
      }
    },
    capabilities: {
      sourceContract: SOURCE_CONTRACT_WIRE_RANGE,
      hostname: collectorHostname(),
      platform: process.platform,
      version: COLLECTOR_VERSION,
      ...(sourceCommit ? { sourceCommit } : {}),
      locale: ingestionContext.locale,
      phoneRegion: ingestionContext.phoneRegion,
      hostableSourceTypes: manager.getDescriptors().map((d) => d.id),
      syncLease: true,
      deviceDoctor: true,
      sourcePermissions: true,
      ...(process.env.OMNESIS_REQUIRE_ENCRYPTED_STORAGE === "1"
        ? { requiresEncryptedStorage: true as const }
        : {}),
      sourceSettings: true,
      pushBasedSourceTypes: manager
        .getDescriptors()
        .filter((d) => d.pushBased)
        .map((d) => d.id),
      multiDeviceModes: Object.fromEntries(
        manager
          .getDescriptors()
          .flatMap((d) =>
            d.multiDevice && d.multiDevice.mode !== "exclusive"
              ? [[d.id, d.multiDevice.mode] as const]
              : [],
          ),
      ),
      resyncContents: Object.fromEntries(
        manager
          .getDescriptors()
          .flatMap((d) =>
            d.resyncContents?.length ? [[d.id, [...d.resyncContents]] as const] : [],
          ),
      ),
      sourceFrontiers: Object.fromEntries(
        manager
          .getDescriptors()
          .filter((d) => !d.pushBased)
          .map((d) => [d.id, { vouches: d.frontier?.vouches === true }]),
      ),
      replicaVersionPolicies: Object.fromEntries(
        manager
          .getDescriptors()
          .flatMap((descriptor) =>
            descriptor.multiDevice?.replicaVersionPolicy
              ? [[descriptor.id, descriptor.multiDevice.replicaVersionPolicy] as const]
              : [],
          ),
      ),
      memberScopedParams: Object.fromEntries(
        manager.getDescriptors().map((descriptor) => [
          descriptor.id,
          // The source's whole member-scoped declaration, not the subset a
          // form renders: an advanced setting is still one this device owns,
          // and leaving it out of the contract makes it unwritable.
          // No fallback to the form's parameter list: that is the shape this
          // replaced, and reinstating it for a descriptor arriving without the
          // field would quietly bring the defect back.
          descriptor.memberScopedParamNames ?? [],
        ]),
      ),
    },
  });

  const refreshConfig = createConfigRefreshQueue(configFetchContext, async (next) => {
    ocrEnabled = ocrEnabledFromConfig(next);
    transcriptionVocabularyEnabled = isTranscriptionVocabularyEnabled(next);
    gateway.setOcrRequestTimeoutMs(ocrTimeoutMsFromConfig(next));
    await manager.handleConfigChange(toLegacyConfig(next));
  });
  wsClient.onEvent((event, payload) => {
    if (event === "config.changed") {
      // Gateway broadcasts this on every successful config write (file edit,
      // PATCH /admin/config, PUT /admin/config). Re-fetch and apply.
      void (async () => {
        try {
          await refreshConfig();
          log.info("Config updated from gateway");
        } catch (err) {
          log.warn(`Failed to refresh config after gateway event: ${toErrorMessage(err)}`);
        }
      })();
    }
  });

  // Forward sync engine status changes upstream as `sync.status` events
  // so the gateway's SyncStatusRegistry can serve /admin/sync/status.
  engine.onStatusChange((change) => {
    wsClient.emitEvent("sync.status", toSyncStatusPayload(change));
  });

  // Source / auth command handlers are factored out so they can be reused
  // (and unit-tested). They cover source.descriptors / source.discover /
  // source.validate-param / source.add / sources.snapshot.request
  // and auth.begin / auth.cancel / auth.code.
  const sourceHandlers = createSourceWsHandlers({
    sourceManager: manager,
    gateway,
    emitEvent: (type, payload) => wsClient.emitEvent(type, payload),
    onOwnershipChanged: () => ownedShutdown.ownershipChanged(),
    onSourcesChanged: () => {
      void engine.refreshAllSourceMeta();
      // Same per-source metadata pushes the sources.snapshot handler fires:
      // a source added mid-session must contribute its URL canonicalizer,
      // score prior, URL graph roles, and self-identity hook immediately,
      // not on next reconnect.
      engine.pushLinkDeclarations(manager.getKnownUrlPatterns()).catch((err) => {
        log.warn(`pushLinkDeclarations failed: ${toErrorMessage(err)}`);
      });
      engine.pushSourcePriorDefaults().catch((err) => {
        log.warn(`pushSourcePriorDefaults failed: ${toErrorMessage(err)}`);
      });
      engine.pushSelfIdentitySources().catch((err) => {
        log.warn(`pushSelfIdentitySources failed: ${toErrorMessage(err)}`);
      });
    },
  });
  ownedShutdown.attach(sourceHandlers);

  // Commands this collector answers itself, registered through the same typed
  // table the source/auth handlers use: a handler whose answer disagrees with
  // the command's response schema is a compile error rather than a runtime
  // rejection the gateway reports as a failure on a command that succeeded.
  const engineCommands = createCommandDispatch();

  const doctorVitals = new CollectorDoctorVitals();
  doctorVitals.start();
  const collectorDoctor = new CollectorDoctor({
    configDir,
    getIdentity: () => wsClient.getIdentity(),
    getConfigStatus: () => configStatus,
    getSourceStatuses: () => engine.getStatuses(),
    getReadAccessSources: () => {
      const enabled = new Set(
        engine
          .getStatuses()
          .filter((source) => source.state !== "disabled")
          .map((source) => source.sourceId),
      );
      return engine
        .registeredSources()
        .filter(({ source }) => enabled.has(source.id))
        .map(({ source }) => ({ sourceId: source.id, instance: source.instance }));
    },
    getProcessVitals: () => doctorVitals.snapshot(),
    emitResult: (payload) => wsClient.emitEvent("device.doctor.result", payload),
    onOwnershipChanged: () => ownedShutdown.ownershipChanged(),
  });
  ownedShutdown.attach(collectorDoctor);

  engineCommands.register("device.doctor", ({ runId }) => collectorDoctor.start(runId));

  engineCommands.register("source.sync", (payload) =>
    handleSourceSyncCommand(engine, manager, payload),
  );

  // Known bug: #98 — the reply carries no cursor, so `sources debug` never shows one.
  engineCommands.register("source.debug", (payload) => ({
    status: engine.getStatuses().find((s) => s.sourceId === payload.sourceId) ?? null,
  }));

  engineCommands.register("sources.snapshot", async ({ sources, lab }) => {
    // Gateway is authoritative for the source registry. Reconcile
    // local state to match: register new, unregister removed, toggle
    // enabled. Idempotent — safe to receive on every reconnect.
    // The gateway sends it on every connection, so it is also where a source
    // whose previews this gateway refused gets to offer them again: the
    // gateway may have been updated, or this collector's descriptors re-read.
    engine.previews.resumeAll();
    try {
      await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
      await manager.applySourcesSnapshot(sources);
      await engine.refreshAllSourceMeta();
      // Providers are now registered. Push per-source URL canonicalizers so
      // the gateway can canonicalize URLs at ingest + lookup time without
      // holding source-specific knowledge itself. Fire-and-forget — the push
      // includes a recompute-source-urls call that re-derives stored URLs;
      // failing here would just delay canonicalization to the next boot.
      log.info(`sources.snapshot: publishing atomic link declarations (sources=${sources.length})`);
      engine.pushLinkDeclarations(manager.getKnownUrlPatterns()).catch((err) => {
        log.warn(`pushLinkDeclarations failed: ${toErrorMessage(err)}`);
      });
      // Per-source-type score priors, so the gateway can apply
      // source-advertised defaults without source-specific knowledge. The
      // gateway falls back to user-config-only priors if this fails.
      engine.pushSourcePriorDefaults().catch((err) => {
        log.warn(`pushSourcePriorDefaults failed: ${toErrorMessage(err)}`);
      });
      // The independent traversal-hub, fallback-representation, and
      // reference-only URL roles. Until the complete declaration arrives, the
      // gateway postpones URL target repair; traversal keeps hub edges visible.
      // Per-source self-identity hooks, so the gateway's self-detection pass
      // can pair a synced account to the self LID alias the source emits
      // without source-name branching. A hook that doesn't make it across just
      // contributes no alias.
      engine.pushSelfIdentitySources().catch((err) => {
        log.warn(`pushSelfIdentitySources failed: ${toErrorMessage(err)}`);
      });
      // The url-id patterns of every KNOWN source type, not just the added
      // ones, so the link-extraction keep-gate retains a link to a
      // not-yet-added source and resolves it once that source arrives.
      // The gateway falls back to the registered-pattern set on failure.
      // The web hosts owned by every KNOWN source type, so browser capture
      // skips any visited host a dedicated source already ingests. The
      // gateway falls back to an empty set — skip nothing extra — on failure.
      manager.pushOwnedWebDomains().catch((err) => {
        log.warn(`pushOwnedWebDomains failed: ${toErrorMessage(err)}`);
      });
      // Push what every KNOWN source type's documents can be asked about, so
      // subscription compilation can turn a natural-language watch condition
      // into a deterministic document predicate. Fire-and-forget; the gateway
      // keeps the set it persisted on the last successful push.
      manager.pushDocumentEventProfiles().catch((err) => {
        log.warn(`pushDocumentEventProfiles failed: ${toErrorMessage(err)}`);
      });
      // External widget-vendor origins of every KNOWN `link-widget` source, so
      // the gateway can fold them into the portal CSP and a hosted widget can
      // load its SDK + iframe. The gateway keeps a strictly self-hosted
      // CSP on failure.
      manager.pushWidgetOrigins().catch((err) => {
        log.warn(`pushWidgetOrigins failed: ${toErrorMessage(err)}`);
      });
      // Provider-owned hosted-widget renderer modules; the portal imports
      // these by opaque widget kind, keeping vendor SDK details inside
      // provider packages.
      manager.pushWidgetRenderers().catch((err) => {
        log.warn(`pushWidgetRenderers failed: ${toErrorMessage(err)}`);
      });
      // Every structured source's analytics table schema, so the gateway's
      // catalog reflects the running collector's descriptors instead of the
      // schema last written during an ingest. Without it the catalog
      // simply waits for that source's next ingest.
      engine.pushAnalyticsSchemas().catch((err) => {
        log.warn(`pushAnalyticsSchemas failed: ${toErrorMessage(err)}`);
      });
      return { ok: true, applied: sources.length };
    } catch (err) {
      log.error(`applySourcesSnapshot failed: ${toErrorMessage(err)}`);
      return { ok: false, error: toErrorMessage(err) };
    }
  });

  engineCommands.register("source.added", async ({ source }) => {
    // The payload carries the full source record — merge it into the local
    // set so the collector instantiates and starts syncing without waiting
    // for a restart. Merge, not replace: this is one record, not the
    // device's full source list, so treating it as an authoritative
    // snapshot would unregister every other source this collector hosts.
    // Idempotent: if the local `source.add` handler already registered this
    // key, the diff is empty.
    if (!source) return { ok: true, applied: false };
    log.info(`Gateway → collector source.added: ${source.id}`);
    try {
      await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: true };
    } catch (err) {
      log.error(`source.added handler failed for ${source.id}: ${toErrorMessage(err)}`);
      return { ok: false, error: toErrorMessage(err) };
    }
  });

  engineCommands.register("source.removed", async ({ sourceId }) => {
    log.info(`Gateway → collector source.removed: ${sourceId}`);
    try {
      const { deleted, failures } = await manager.removeSources([sourceId]);
      log.info(`Removed ${sourceId}: ${deleted} documents deleted from the gateway`);
      return buildSourceRemovedAck({ sourceId, failures });
    } catch (err) {
      log.error(`source.removed handler failed for ${sourceId}: ${toErrorMessage(err)}`);
      return { ok: false, error: toErrorMessage(err) };
    }
  });

  registerSourceUpdatedCommand(engineCommands, manager);

  // Set once shutdown begins; declared before the self-update hand-over,
  // which reads it.
  let shuttingDown = false;

  // The fleet update. The gateway names a version; the CLI beside this daemon
  // does the work and refuses a version its own remote has no tag for. This
  // process then asks its own service unit for a restart onto the new build,
  // or, when it runs under no unit it can identify, exits non-zero so its
  // supervisor brings it back — a clean exit would park the unit instead. Its
  // next hello is what tells the gateway the update landed.
  registerSelfUpdateCommand(engineCommands, {
    updater: createCliUpdater(),
    currentVersion: COLLECTOR_VERSION,
    acquireLock: () =>
      acquireUpdateLock(configDir, {
        owner: "collector self-update",
        currentStep: "starting collector self-update",
      }),
    emitResult: (payload) => wsClient.emitEvent("device.update.result", payload),
    handOver: () => {
      void handOverToServiceManager({
        isShuttingDown: () => shuttingDown,
        exit: () => {
          void (async () => {
            // stderr is a pipe under a service manager and `process.exit` does
            // not flush it, so the hand-over's log line would be lost without this.
            await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
            return ownedShutdown.finish(1);
          })();
        },
      });
    },
  });

  // Handle gateway → collector commands (Phase 2 source management bridge).
  wsClient.onCommand(
    createGatewayCommandHandler(requireSourceContract, [sourceHandlers, engineCommands]),
  );

  wsClient.connect();

  // A device revoked while this collector is running loses its socket and
  // every HTTP call at once, and the WS reconnect cannot tell a revoked
  // credential from an unreachable gateway — both are just a closed socket.
  // Probe over HTTP, where the gateway answers with a status code, and only
  // while the socket is down so a healthy collector never adds traffic.
  let probing = false;
  let settlingPairing = false;
  const pairingWatchdog = setInterval(() => {
    if (wsClient.isAuthenticated() || probing || settlingPairing) return;
    probing = true;
    void (async () => {
      try {
        const verdict = classifyCollectorAuth({
          // This credential authenticated on the way here — `main` only gets
          // a token from a probe the gateway accepted or a fresh self-pair.
          status: await probeTokenStatus(gatewayUrl, token),
          everAuthenticated: true,
        });
        if (verdict !== "needs-pairing" || settlingPairing) return;
        settlingPairing = true;
        clearInterval(pairingWatchdog);
        wsClient.disconnect();
        const drained = await engine
          .stopSyncLoopAndDrain(SHUTDOWN_DRAIN_MS)
          .catch(() => ({ inflight: 0, timedOut: false, undisposed: [] }));
        if (drained.inflight > 0) {
          log.info(
            `Drained ${drained.inflight} in-flight sync${drained.inflight === 1 ? "" : "s"}${drained.timedOut ? " (hit the drain cap)" : ""}`,
          );
        }
        // Take the same route a fresh boot would: on the gateway host the
        // bootstrap admin token is still there and reclaims the revoked row,
        // so the two paths cannot disagree about what a revoke means here.
        const recovered = await resolveCollectorToken(gatewayUrl, configDir, {
          allowSelfPair: process.env.OMNESIS_DESKTOP_COLLECTOR_RESTART !== "1",
        }).catch(() => ({ outcome: "needs-pairing" }) as CollectorTokenResolution);
        if (recovered.outcome === "token") {
          log.info("Re-paired with the gateway — restarting to pick up the new credential");
          await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
          // Non-zero so the service manager restarts us: every client below
          // holds the credential that has just been replaced.
          return ownedShutdown.finish(1);
        }
        await halt();
      } finally {
        probing = false;
      }
    })();
  }, PAIRING_WATCHDOG_INTERVAL_MS);
  pairingWatchdog.unref();

  // Now kick off the initial sync. Fire-and-forget — startSyncLoop awaits
  // Promise.allSettled over every source's initial sync, which can run for
  // a long time on large backlogs. Letting main() await would block all the
  // post-init wiring below (config watcher, SIGINT handlers).
  engine.startSyncLoop(manager.getConfig()).catch((err) => {
    log.error(`Initial sync failed, will retry on next interval: ${toErrorMessage(err)}`);
  });

  // Config is driven entirely by the gateway now — live updates arrive via
  // the `config.changed` WS event above. No local file to watch.

  // What kept a source from being set up can go away on its own: a drive is
  // mounted, a permission granted, a file no longer held by another program.
  const unhostedRetry = setInterval(() => {
    manager.retryUnhostedSources().catch((err) => {
      log.warn(`Retrying the sources not running here failed: ${toErrorMessage(err)}`);
    });
  }, UNHOSTED_RETRY_INTERVAL_MS);
  unhostedRetry.unref();

  // Graceful shutdown — await in-flight syncs (cursor writes, status
  // emits) before exiting. Without the drain, Ctrl-C during a sync
  // could leave a successfully-committed page un-cursored, so the next
  // collector start re-fetches the same page. 30s wallclock cap keeps
  // a hung sync from blocking SIGTERM forever.
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(unhostedRetry);
    const ownedCleanup = ownedShutdown.close();
    void ownedCleanup.catch(() => {});
    log.info("Shutting down collector...");
    try {
      const { inflight, timedOut, undisposed } =
        await engine.stopSyncLoopAndDrain(SHUTDOWN_DRAIN_MS);
      if (inflight > 0) {
        log.info(
          `Drained ${inflight} in-flight sync${inflight === 1 ? "" : "s"}${timedOut ? " (hit the drain cap)" : ""}`,
        );
      }
      if (undisposed.length > 0) {
        log.warn(
          `Stopped without closing ${undisposed.length} source(s): ${undisposed.join(", ")}`,
        );
      }
    } catch (err) {
      log.error(`stopSyncLoopAndDrain threw: ${toErrorMessage(err)}`);
    }
    clearInterval(pairingWatchdog);
    doctorVitals.dispose();
    try {
      wsClient.disconnect();
    } catch (err) {
      log.error(`wsClient.disconnect threw: ${toErrorMessage(err)}`);
    }
    // Diagnostic probes, source commands, imports and auth cleanup each close
    // independently; every accepted operation must join before process exit.
    try {
      await ownedCleanup;
    } catch (err) {
      ownedShutdown.observeFailure(err);
      log.error(`Collector cleanup failed: ${toErrorMessage(err)}`);
    }
    if (ownedProcessCleanupReceipt(ownedShutdown.cleanupFailure())) return ownedShutdown.finish(0);
    log.info("Collector stopped");
    return ownedShutdown.finish(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
  installParentShutdownHandler(() => void shutdown());
}

// Errors nobody caught. An unhandled rejection is reported and the collector
// keeps running; an uncaught exception exits so the supervisor restarts it. A
// rejection is a lost error report from code that has already moved on, and
// exiting on one turns a deterministic library rejection (pdf.js on a corrupt
// file) into a crash loop that stops every source's sync. An exception unwound
// a stack mid-update, so in-memory state can't be trusted. The full reasoning
// and its truth table live in `process-failure-policy.ts`.

process.on("unhandledRejection", (reason) => {
  if (ownedShutdown.observeFailure(reason)) {
    log.error("Unhandled diagnostic cleanup uncertainty; retaining the collector for review");
    void ownedShutdown.finish(1);
    return;
  }
  if (processFailureVerdict("unhandledRejection", reason) === "suppress") {
    log.warn(`Suppressing benign Baileys auth-state ENOENT race: ${toErrorMessage(reason)}`);
    return;
  }
  log.error(`Unhandled rejection (continuing): ${toErrorMessage(reason)}`);
});
process.on("uncaughtException", (err) => {
  if (ownedShutdown.observeFailure(err)) {
    log.error("Uncaught diagnostic cleanup uncertainty; retaining the collector for review");
    void ownedShutdown.finish(1);
    return;
  }
  if (processFailureVerdict("uncaughtException", err) === "suppress") {
    log.warn(`Suppressing benign Baileys auth-state ENOENT race: ${toErrorMessage(err)}`);
    return;
  }
  log.error(`Uncaught exception: ${toErrorMessage(err)}`);
  void ownedShutdown.finish(1);
});

// Only launch the daemon when run as the entrypoint (`tsx src/main.ts`),
// not when a unit test imports this module to exercise an exported helper
// like `resolveGatewayUrl`. tsx sets argv[1] to the resolved script path.
const isEntrypoint = process.argv[1]
  ? import.meta.url === pathToFileURL(process.argv[1]).href
  : false;
if (isEntrypoint) {
  main().catch((err) => {
    ownedShutdown.observeFailure(err);
    log.error(`Fatal error: ${toErrorMessage(err)}`);
    return ownedShutdown.finish(1);
  });
}
