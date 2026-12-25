// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID, X509Certificate } from "node:crypto";
import { readFile, access, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLogger, ownedProcessCleanupReceipt } from "@omnesis/core";
import { z } from "zod";
import {
  PublicRouteProbe,
  PUBLIC_ROUTE_REFRESH_MS,
  publicRouteProbeDelay,
  type PublicRouteBinding,
} from "./public-route-probe.js";
import {
  cleanupReceipt,
  combinedCleanupErrors,
  OwnedCleanupLifecycle,
} from "./owned-cleanup-lifecycle.js";
import { GatewayCertificateMonitor } from "./gateway-certificate-monitor.js";
import { gatewayRecoveryReceiptStatus } from "./gateway-recovery-status.js";
import { probePublicMcp as defaultPublicProbe } from "./management-probe.js";
import { GatewayGoogleWeb } from "./google-gateway-web.js";
import { GatewayAccountLink } from "./gateway-account-link.js";
import {
  GatewaySignupClient,
  GatewaySignupInviteRefused,
  relayInviteStatus,
  relaySignupAccess,
  type GatewaySignupPending,
} from "./gateway-signup-client.js";
import {
  publicGatewayCertificateFile,
  publicGatewayPrivateKeyFile,
  publicGatewayOrigin,
} from "./gateway-certificate.js";
import { bindingOrigin } from "./gateway-binding.js";
import { relayOrigin } from "./network.js";
import { installationRelayUrl } from "./installation-relay.js";
import { readPrivateJson, savePrivateJson } from "./google-credentials.js";
import { readPrivateText, identityArtifactPresent } from "./private-inputs.js";
import {
  GatewayUnregistered,
  prepareGatewayOwner,
  readOrCreateGatewayOwnerKey,
  registerGatewayKey,
} from "./gateway-key-client.js";
import {
  DnsBrokerNameTaken,
  DnsBrokerAdmissionRefused,
  DnsBrokerVerificationRequired,
  type DnsBrokerVerification,
  dnsBrokerClient,
  dnsBrokerSelection,
  type DnsBrokerSelection,
} from "./dns-broker-client.js";
import { createGatewayAcmeController } from "./acme-integration.js";
import {
  GATEWAY_RELEASE_DAYS,
  gatewayReleaseSchema,
  releaseGateway,
  type GatewayRelease,
} from "./gateway-release.js";
import { startGatewayCloudTunnel } from "./gateway-integration.js";
import { HostedNameTaken, relayPublicConfiguration } from "./relay-configuration.js";
import {
  CloudRelayManagementFailure,
  type CloudRelayManagement,
  type CloudRelayManagementStatus,
  type CloudRelayConfigureInput,
  type CloudRelayNetworkIdentity,
  type CloudRelayManagementError,
} from "./management.js";
import type { CertificateIncident } from "./certificate-monitor.js";
import type { GatewaySignupAccess } from "./gateway-signup-contract.js";
const log = createLogger("cloud-relay:management");

type ConnectFailure = NonNullable<NonNullable<CloudRelayManagementStatus["connect"]>["error"]>;
/** Failures a person can act on, kept on the status once setup showed a security check. */
const SHOWN_CONNECT_FAILURES: readonly string[] = [
  "dns-capacity",
  "dns-allocation-rate",
  "invite-invalid",
  "invite-expired",
  "invite-used",
  "signup-closed",
] satisfies ConnectFailure[];
function shownConnectFailure(error: unknown): ConnectFailure | undefined {
  return error instanceof CloudRelayManagementFailure && SHOWN_CONNECT_FAILURES.includes(error.code)
    ? (error.code as ConnectFailure)
    : undefined;
}
const PROBE_RETRIES = 20;
const ROUTINE_LAUNCH_MS = 60 * 60_000;
/**
 * When a certificate that could not be issued is tried again, after the address rechecks; then
 * hourly. Few enough to stay under the CA's limit of failed validations per name and hour.
 */
const CERTIFICATE_RETRY_MS = [60_000, 10 * 60_000, 30 * 60_000];
/**
 * How long the relay's answer about who may sign up is kept for showing. Short, because the relay's
 * operator may change it at any time; starting a connection asks again, and the relay still decides.
 */
const SIGNUP_ACCESS_TTL_MS = 30_000;
/** How soon a read the relay did not answer is tried again, keeping the last answer meanwhile. */
const SIGNUP_ACCESS_RETRY_MS = 30_000;
/** A status read waits this long at most for the relay's signup answer; a later read has it. */
const SIGNUP_ACCESS_WAIT_MS = 1500;
/** The default pause between asking the relay whether the owner has signed in. */
const SIGNUP_POLL_MS = 2000;
/** At most one account read the portal asked for per this long. */
const ACCOUNT_REFRESH_MS = 15_000;
/** How long one account read the portal asked for may take before it is given up. */
const ACCOUNT_REFRESH_TIMEOUT_MS = 30_000;
const settingsSchema = z
  .object({
    version: z.literal(1),
    gatewayId: z.string().uuid(),
    enabled: z.boolean(),
    relayUrl: z.string().max(2048),
    publicOrigin: z.string().max(2048),
    acmeDirectoryUrl: z.string().max(2048),
    termsAccepted: z.boolean(),
    invitationRequired: z.boolean(),
    legacyEnvironment: z.record(z.string(), z.string()).optional(),
  })
  .strict();
type Settings = z.infer<typeof settingsSchema>;
const LETS_ENCRYPT_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory";
type AcmeController = NonNullable<Awaited<ReturnType<typeof createGatewayAcmeController>>>;
type Tunnel = NonNullable<ReturnType<typeof startGatewayCloudTunnel>>;
export interface CloudRelayManagerOptions {
  certificateMonitor?: Pick<
    GatewayCertificateMonitor,
    "start" | "status" | "close" | "cleanupFailure"
  >;
  googleCallbackOrigins?(): import("./google-browser-callback.js").GoogleBrowserCallbackOrigins;
  /** Test seam: production always trusts the compiled-in official Google clients. */
  googleTrust?(): import("./google-browser-trust.js").GoogleBrowserTrust;
  configDir: string;
  env: NodeJS.ProcessEnv;
  gatewayUrl(): string;
  activate(
    material: {
      hostname: string;
      cert: string;
      key: string;
    },
    signal: AbortSignal,
  ): Promise<void>;
  directIdentity(): CloudRelayNetworkIdentity;
  directCertificateCoversHostname(hostname: string): boolean;
  /** The SPKI of the certificate served for the public name, including when it isn't managed here. */
  publicSpkiFingerprint?(): string | undefined;
  fetch?: typeof fetch;
  stopLegacy?(): Promise<void>;
  controller?: typeof createGatewayAcmeController;
  startTunnel?: typeof startGatewayCloudTunnel;
  register?: typeof registerGatewayKey;
  prepare?: typeof prepareGatewayOwner;
  discover?: typeof relayPublicConfiguration;
  signupAccess?: typeof relaySignupAccess;
  inviteStatus?: typeof relayInviteStatus;
  probe?(origin: string, signal: AbortSignal): Promise<boolean>;
  /** How long to wait before checking the public address again after a failed check. */
  probeRetryMs?: number;
  /** How long to wait before asking the relay again to drop a gateway its owner disconnected. */
  releaseRetryMs?: number;
  /** At most one account read the portal asks for per this many milliseconds. */
  accountRefreshMs?: number;
  /** The pause between asking the relay whether the owner has signed in. */
  signupPollMs?: number;
  /**
   * The certificate monitor put the gateway on an incident hold for a certificate it hadn't held
   * for before. The gateway tells its administrators; never with the hostname or the certificate.
   */
  onIncidentHold?(): void;
  /** Test seam: production reads CAA records from DNS. */
  caaLookup?: import("./acme-caa.js").CaaLookup;
}
/** Persistent gateway-local control plane. Constructing an unconfigured manager creates no files or jobs. */
export class GatewayCloudRelayManagement implements CloudRelayManagement {
  private readonly cleanup = new OwnedCleanupLifecycle(() => this.stopAdmission());
  private settings: Settings | undefined;
  private revision = 0;
  private busy = false;
  private enrollment: CloudRelayManagementStatus["enrollment"] = { state: "unconfigured" };
  private certificateError: CloudRelayManagementError | undefined;
  private publicReady = false;
  private readonly publicRouteProbe = new PublicRouteProbe();
  private publicRouteTimer: ReturnType<typeof setTimeout> | undefined;
  /** The route the last probe looked at, when it finished, and how many misses in a row it has had. */
  private lastRouteProbe: { identity: string; at: number; misses: number } | undefined;
  private publicError: "public-endpoint-unreachable" | undefined;
  private fingerprint: string | undefined;
  private spkiFingerprint: string | undefined;
  private lastRenewedAt: string | undefined;
  private controller: AcmeController | undefined;
  private monitorClose: Promise<void> | undefined;
  private readonly controllerClosures = new WeakMap<AcmeController, Promise<void>>();
  private tunnel: Tunnel | undefined;
  private readonly tunnelClosures = new WeakMap<Tunnel, Promise<void>>();
  private readonly stoppedTunnels = new WeakSet<Tunnel>();
  private pending: Promise<void> | undefined;
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private registrationRetries = 0;
  private certificateRetries = 0;
  private google: GatewayGoogleWeb | undefined;
  private account: GatewayAccountLink | undefined;
  private connection: NonNullable<CloudRelayManagementStatus["connect"]> = { state: "idle" };
  private signup:
    | {
        client: GatewaySignupClient;
        pending: GatewaySignupPending;
      }
    | undefined;
  private connectAbort = new AbortController();
  private pendingGatewayId: string | undefined;
  private connectPreparation: Promise<void> | undefined;
  private notice: CloudRelayManagementStatus["notice"];
  /**
   * Whether this gateway has registered with the relay at least once. Until it has, the address it
   * reserved is offered nowhere, and an unfinished connection can be started over.
   */
  private connected = false;
  /** The owner's choice behind the connection under way, for its progress and its outcome. */
  private connectIntent: "create" | "existing" | undefined;
  /** The invite the connection under way brought, as the owner pasted it. */
  private connectInvite: string | undefined;
  /** What the launch under way is doing, shown while connecting registers this gateway. */
  private launchStep: NonNullable<NonNullable<CloudRelayManagementStatus["connect"]>["step"]> =
    "registering";
  private forgetting: Promise<void> | undefined;
  /** Whether any answer behind the leaving under way said the gateway was unlinked. */
  private forgetRemoved = false;
  private releasing: Promise<void> | undefined;
  private readonly releaseAbort = new AbortController();
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private signupAccess:
    | {
        relayUrl: string;
        value: GatewaySignupAccess | undefined;
        /** Whether the relay ever answered, so an absent `value` means anyone may sign up. */
        answered: boolean;
        until: number;
      }
    | undefined;
  private signupAccessRead: Promise<void> | undefined;
  /** When the last account read the portal asked for started, the read itself, and one queued. */
  private accountReadAt = 0;
  private accountRead: Promise<void> | undefined;
  private accountReadTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly monitor: Pick<
    GatewayCertificateMonitor,
    "start" | "status" | "close" | "cleanupFailure"
  >;
  private readonly directory: string;
  private readonly file: string;
  private constructor(private readonly options: CloudRelayManagerOptions) {
    this.monitor =
      options.certificateMonitor ??
      new GatewayCertificateMonitor({
        env: options.env,
        configDir: options.configDir,
        identity: () => ({
          publicOrigin: this.publicOrigin(),
          // The key devices are shown for the public name, also when this gateway doesn't manage it.
          spkiFingerprint: options.publicSpkiFingerprint?.() ?? this.spkiFingerprintSha256(),
        }),
        onIncident: (incidents) => this.holdForIncidents(incidents),
        caa: () => this.expectedCaa(),
        onCaaDrift: (digest) =>
          this.hold(
            [digest],
            "The CAA record of this gateway's public name no longer binds its own ACME account",
          ),
        ...(options.caaLookup ? { caaLookup: options.caaLookup } : {}),
      });
    this.directory = join(options.configDir, "cloud-relay");
    this.file = join(this.directory, "management.json");
  }
  static async open(options: CloudRelayManagerOptions): Promise<GatewayCloudRelayManagement> {
    const manager = new GatewayCloudRelayManagement(options);
    try {
      manager.settings = settingsSchema.parse(await readPrivateJson(manager.file));
    } catch (error) {
      if (manager.cleanup.observe(error)) throw error;
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
        throw error;
    }
    if (
      !manager.settings &&
      options.env.OMNESIS_CLOUD_RELAY_URL &&
      options.env.OMNESIS_CLOUD_RELAY_GATEWAY_ID
    ) {
      const e = options.env;
      const names = [
        "OMNESIS_CLOUD_RELAY_URL",
        "OMNESIS_CLOUD_RELAY_GATEWAY_ID",
        "OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN",
        "OMNESIS_CLOUD_RELAY_SESSION_FILE",
        "OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE",
        "OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE",
        "OMNESIS_CLOUD_RELAY_GOOGLE_CREDENTIALS_FILE",
        "OMNESIS_CLOUD_RELAY_GOOGLE_GATEWAY_CLIENT_ID",
        "OMNESIS_CLOUD_RELAY_GOOGLE_DESKTOP_SECRET_FILE",
        "OMNESIS_PUBLIC_BASE_URL",
        "OMNESIS_TLS_CERT",
        "OMNESIS_TLS_KEY",
        "OMNESIS_ACME_DIRECTORY_URL",
        "OMNESIS_ACME_TERMS_ACCEPTED",
        "OMNESIS_ACME_CERT_FILE",
        "OMNESIS_ACME_KEY_FILE",
        "OMNESIS_ACME_ACCOUNT_KEY_FILE",
        "OMNESIS_ACME_DNS_PROVIDER",
        "OMNESIS_ACME_DNS_ZONE_ID",
        "OMNESIS_ACME_DNS_ZONE_NAME",
        "OMNESIS_ACME_DNS_TOKEN_FILE",
      ];
      manager.settings = settingsSchema.parse({
        version: 1,
        gatewayId: e.OMNESIS_CLOUD_RELAY_GATEWAY_ID,
        enabled: true,
        relayUrl: relayOrigin(e.OMNESIS_CLOUD_RELAY_URL!).origin,
        publicOrigin: bindingOrigin(
          e.OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN ?? e.OMNESIS_PUBLIC_BASE_URL!,
        ).origin,
        acmeDirectoryUrl: e.OMNESIS_ACME_DIRECTORY_URL ?? "",
        termsAccepted: e.OMNESIS_ACME_DIRECTORY_URL ? e.OMNESIS_ACME_TERMS_ACCEPTED === "1" : true,
        invitationRequired: true,
        legacyEnvironment: Object.fromEntries(
          names.filter((name) => e[name] !== undefined).map((name) => [name, e[name]!]),
        ),
      });
    }
    manager.google = new GatewayGoogleWeb({
      env: () => (manager.settings ? manager.environment() : options.env),
      configDir: options.configDir,
      metadataFile: join(manager.directory, "google-link.json"),
      callbackOrigins: options.googleCallbackOrigins,
      fetch: options.fetch,
      register: options.register,
      trust: options.googleTrust,
    });
    await manager.google.initialize();
    manager.account = new GatewayAccountLink({
      env: () => (manager.settings ? manager.environment() : options.env),
      configDir: options.configDir,
      metadataFile: join(manager.directory, "account-link.json"),
      callbackOrigins: options.googleCallbackOrigins,
      fetch: options.fetch,
      register: options.register,
      googleTrust: options.googleTrust,
      // Devices sign for the key they were shown, which is whichever certificate serves the public name.
      spkiFingerprint: () => options.publicSpkiFingerprint?.() ?? manager.spkiFingerprintSha256(),
    });
    await manager.account.initialize();
    manager.connected = await manager.everConnected();
    // A gateway that never registered has no certificate for its reserved name to serve.
    if (
      manager.settings &&
      manager.connected &&
      !manager.settings.enabled &&
      manager.managesPublicCertificate()
    ) {
      try {
        manager.requireSeparateHostname(manager.settings);
        const e = manager.environment(),
          cert = await readFile(publicGatewayCertificateFile(e), "utf8"),
          key = await readPrivateText(publicGatewayPrivateKeyFile(e));
        // Served whatever its dates: devices that pinned its key still reach the gateway at home
        // under this name, and nothing renews it while the gateway is not connected.
        const leaf = new X509Certificate(cert);
        if (
          leaf.checkHost(new URL(manager.settings.publicOrigin).hostname, {
            subject: "never",
            wildcards: false,
          }) !== new URL(manager.settings.publicOrigin).hostname
        )
          throw new Error();
        await options.activate(
          { hostname: new URL(manager.settings.publicOrigin).hostname, cert, key },
          AbortSignal.timeout(5000),
        );
        manager.fingerprint = leaf.fingerprint256.replaceAll(":", "").toLowerCase();
        manager.spkiFingerprint = (await import("./pinned-key.js")).tlsSpkiFingerprint(cert);
      } catch (error) {
        if (manager.cleanup.observe(error)) throw error;
        manager.certificateError = "certificate-setup-failed";
      }
    }
    // The listener must be ready before a persisted enabled configuration starts.
    return manager;
  }
  cleanupFailure(): unknown | undefined {
    return cleanupReceipt(
      this.cleanup.receipt(),
      this.controller?.cleanupFailure(),
      this.monitor.cleanupFailure(),
      this.tunnel?.cleanupFailure(),
    );
  }
  private assertAdmitting(cause?: unknown): void {
    const receipt = cleanupReceipt(
      this.controller?.cleanupFailure(),
      this.monitor.cleanupFailure(),
      this.tunnel?.cleanupFailure(),
    );
    if (receipt && !ownedProcessCleanupReceipt(receipt)?.pending) this.cleanup.observe(receipt);
    if (this.closed && !this.cleanup.uncertain)
      throw Object.assign(new CloudRelayManagementFailure(409, "configuration-invalid"), { cause });
    this.cleanup.assertAdmitting();
  }
  private run<T>(work: () => Promise<T>): Promise<T> {
    try {
      this.assertAdmitting();
    } catch (error) {
      return Promise.reject(error);
    }
    return this.cleanup.run(work).catch((error: unknown) => {
      if (this.cleanup.observe(error)) throw error;
      this.assertAdmitting(error);
      throw error;
    });
  }
  private closeMonitor(): Promise<void> {
    if (!this.monitorClose) {
      try {
        this.monitorClose = this.monitor.close();
      } catch (error) {
        this.monitorClose = Promise.reject(error);
      }
    }
    return this.monitorClose;
  }
  private closeController(): Promise<void> {
    const controller = this.controller;
    if (!controller) return Promise.resolve();
    let proof = this.controllerClosures.get(controller);
    if (!proof) {
      try {
        proof = controller.close();
      } catch (error) {
        proof = Promise.reject(error);
      }
      this.controllerClosures.set(controller, proof);
    }
    return proof;
  }
  private async admitted<T>(operation: () => T): Promise<Awaited<T>> {
    this.assertAdmitting();
    const result = await operation();
    this.assertAdmitting();
    return result;
  }
  private stopTunnel(tunnel = this.tunnel): void {
    if (!tunnel || this.stoppedTunnels.has(tunnel)) return;
    this.stoppedTunnels.add(tunnel);
    tunnel.stop();
  }
  private closeTunnel(): Promise<void> {
    const tunnel = this.tunnel;
    if (!tunnel) return Promise.resolve();
    this.stopTunnel(tunnel);
    let proof = this.tunnelClosures.get(tunnel);
    if (!proof) {
      try {
        proof = tunnel.close();
      } catch (error) {
        proof = Promise.reject(error);
      }
      this.tunnelClosures.set(tunnel, proof);
    }
    return proof;
  }
  private stopAdmission(): void {
    this.publicRouteProbe.invalidate();
    clearTimeout(this.publicRouteTimer);
    this.closed = true;
    this.abort.abort();
    this.connectAbort.abort();
    this.releaseAbort.abort();
    this.google?.cancel();
    this.account?.cancel();
    clearTimeout(this.timer);
    clearTimeout(this.releaseTimer);
    clearTimeout(this.accountReadTimer);
    // Close proofs are retained by their actors; later manager.close joins the same proofs.
    void this.closeMonitor().catch(() => {});
    void this.closeController().catch(() => {});
    this.stopTunnel();
    void this.closeTunnel().catch(() => {});
  }
  start(): void {
    if (this.closed || this.cleanup.uncertain) return;
    try {
      this.assertAdmitting();
    } catch {
      return;
    }
    this.monitor.start();
    void this.release().catch(() => {});
    this.launch();
  }
  /** The saved link survives tunnel outages. A reserved name alone never enables a LAN listener. */
  hasLinkedAccount(): boolean {
    return this.account?.status().linked === true;
  }
  isExposing(): boolean {
    return Boolean(this.settings?.enabled || this.tunnel || this.pending);
  }
  hasSavedConfiguration(): boolean {
    return this.settings !== undefined;
  }
  managesPublicCertificate(): boolean {
    return Boolean(this.settings?.acmeDirectoryUrl);
  }
  /** The relay address, once this gateway has registered there: a reserved name isn't one yet. */
  publicOrigin(): string | undefined {
    return this.connected ? this.settings?.publicOrigin : undefined;
  }
  private get registeredFile(): string {
    return join(this.directory, "registered.json");
  }
  /**
   * Whether the saved configuration ever registered with the relay. The marker records it; a
   * gateway that registered before the marker existed still has a session, a pending release, a
   * certificate from its authority or an account link to show for it.
   */
  private async everConnected(): Promise<boolean> {
    const s = this.settings;
    if (!s) return false;
    if (s.legacyEnvironment || this.account!.status().linked || this.google!.status().linked)
      return true;
    if (await identityArtifactPresent(this.registeredFile)) return true;
    const e = this.environment();
    let registered = false;
    for (const file of [e.OMNESIS_CLOUD_RELAY_SESSION_FILE!, this.releaseFile])
      registered ||= await identityArtifactPresent(file);
    if (!registered && s.acmeDirectoryUrl) {
      try {
        const cert = new X509Certificate(await readFile(e.OMNESIS_ACME_CERT_FILE!));
        registered = !cert.checkIssued(cert);
      } catch {
        registered = false;
      }
    }
    // Recorded, so the answer no longer depends on files that unlinking removes.
    if (registered) await this.markConnected();
    return registered;
  }
  /** Recorded once, when the relay first accepts this gateway's registration. */
  private async markConnected(): Promise<void> {
    if (this.connected) return;
    this.connected = true;
    try {
      await this.admitted(() =>
        savePrivateJson(this.registeredFile, { version: 1, registeredAt: Date.now() }),
      );
    } catch (error) {
      if (this.cleanup.observe(error)) throw error;
      // Its session file says the same after a restart; only the marker is missing.
      log.warn(`Recording this gateway's registration failed: ${String(error)}`);
    }
  }
  fingerprintSha256(): string | undefined {
    return this.controller?.fingerprintSha256() ?? this.fingerprint;
  }
  spkiFingerprintSha256(): string | undefined {
    return this.controller?.spkiFingerprintSha256() ?? this.spkiFingerprint;
  }
  private environment(): NodeJS.ProcessEnv {
    const s = this.settings!;
    if (s.legacyEnvironment)
      return {
        ...this.options.env,
        ...s.legacyEnvironment,
        OMNESIS_ACME_DIRECTORY_URL: s.acmeDirectoryUrl || undefined,
        OMNESIS_ACME_TERMS_ACCEPTED: s.termsAccepted ? "1" : "0",
      };
    return {
      ...this.options.env,
      OMNESIS_CLOUD_RELAY_URL: s.relayUrl,
      OMNESIS_CLOUD_RELAY_GATEWAY_ID: s.gatewayId,
      OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN: s.publicOrigin,
      OMNESIS_CLOUD_RELAY_SESSION_FILE: join(this.directory, "session.json"),
      OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE: join(this.directory, "owner.key"),
      OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE: join(this.directory, "invitation.json"),
      OMNESIS_ACME_DIRECTORY_URL: s.acmeDirectoryUrl,
      OMNESIS_ACME_TERMS_ACCEPTED: s.termsAccepted ? "1" : "0",
      OMNESIS_ACME_CERT_FILE: join(this.directory, "public.pem"),
      OMNESIS_ACME_KEY_FILE: join(this.directory, "public.key"),
      OMNESIS_ACME_ACCOUNT_KEY_FILE: join(this.directory, "acme-account.key"),
    };
  }
  private keyOptions(signal?: AbortSignal) {
    const e = this.environment();
    return {
      configDir: this.options.configDir,
      relayUrl: e.OMNESIS_CLOUD_RELAY_URL!,
      gatewayId: e.OMNESIS_CLOUD_RELAY_GATEWAY_ID!,
      publicOrigin: publicGatewayOrigin(e),
      sessionFile: e.OMNESIS_CLOUD_RELAY_SESSION_FILE!,
      ownerKeyFile: e.OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE!,
      certificateFile: publicGatewayCertificateFile(e),
      privateKeyFile: publicGatewayPrivateKeyFile(e),
      enrollmentTokenFile: e.OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE!,
      recoveryReceiptFile: e.OMNESIS_CLOUD_RELAY_RECOVERY_RECEIPT_FILE,
      fetch: this.options.fetch,
      signal,
    };
  }
  /**
   * The certificate directory a connect uses when the request names none: the
   * operator's `OMNESIS_ACME_DIRECTORY_URL` (a staging or private CA), else
   * Let's Encrypt production.
   */
  private defaultAcmeDirectoryUrl(): string {
    return this.options.env.OMNESIS_ACME_DIRECTORY_URL || LETS_ENCRYPT_DIRECTORY;
  }
  private requireSeparateHostname(settings: Settings): void {
    if (
      !(settings.legacyEnvironment && !settings.acmeDirectoryUrl) &&
      this.options.directCertificateCoversHostname(new URL(settings.publicOrigin).hostname)
    )
      throw new CloudRelayManagementFailure(400, "hostname-conflict");
  }
  private async persist(): Promise<void> {
    this.assertAdmitting();
    await this.admitted(() => savePrivateJson(this.file, this.settings));
    this.revision++;
  }
  private serviceError(): CloudRelayManagementStatus["serviceError"] {
    const selected = installationRelayUrl(this.options.env, this.settings?.relayUrl);
    if (!selected) return "relay-service-unavailable";
    if (this.settings && selected !== this.settings.relayUrl) return "relay-service-mismatch";
    return undefined;
  }
  async configure(
    input: CloudRelayConfigureInput,
    signal?: AbortSignal,
    onVerification?: (verification: DnsBrokerVerification | undefined) => void,
  ): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (this.busy || this.settings?.enabled)
        throw new CloudRelayManagementFailure(409, "operation-in-progress");
      this.busy = true;
      try {
        signal?.throwIfAborted();
        const serviceError = this.serviceError();
        if (serviceError)
          throw new CloudRelayManagementFailure(
            serviceError === "relay-service-mismatch" ? 400 : 503,
            serviceError,
          );
        const relayUrl = installationRelayUrl(this.options.env, this.settings?.relayUrl)!;
        let custom: string | undefined, acmeDirectoryUrl: string;
        let broker: DnsBrokerSelection | undefined;
        try {
          if (input.relayUrl !== undefined && relayOrigin(input.relayUrl).origin !== relayUrl)
            throw new CloudRelayManagementFailure(400, "relay-service-mismatch");
          custom = input.publicOrigin ? bindingOrigin(input.publicOrigin).origin : undefined;
          const directory = new URL(input.acmeDirectoryUrl ?? this.defaultAcmeDirectoryUrl());
          relayOrigin(directory.origin);
          if (directory.username || directory.password || directory.hash || directory.search)
            throw new Error();
          acmeDirectoryUrl = directory.href;
          // A custom domain and an environment-configured gateway have no name at the broker.
          broker =
            custom || this.settings?.legacyEnvironment
              ? undefined
              : dnsBrokerSelection(this.options.env, relayUrl);
        } catch (error) {
          if (error instanceof CloudRelayManagementFailure) throw error;
          throw new CloudRelayManagementFailure(400, "configuration-invalid");
        }
        const selection = broker;
        let gatewayId = this.settings?.gatewayId ?? (this.pendingGatewayId ??= randomUUID());
        let metadata;
        for (let attempt = 1; metadata === undefined; attempt++) {
          // The name is claimed before the relay learns the id, so the relay cannot claim it first.
          if (
            selection &&
            (await this.admitted(() =>
              this.claimHostedName(selection, relayUrl, gatewayId, signal, onVerification),
            )) === "taken"
          ) {
            if (this.settings || attempt === 5) {
              if (!this.settings) this.pendingGatewayId = undefined;
              throw new CloudRelayManagementFailure(503, "relay-unreachable");
            }
            gatewayId = this.pendingGatewayId = randomUUID();
            continue;
          }
          try {
            metadata = await this.admitted(() =>
              (this.options.discover ?? relayPublicConfiguration)(
                relayUrl,
                gatewayId,
                AbortSignal.timeout(5000),
                this.options.fetch,
              ),
            );
          } catch (error) {
            if (this.cleanup.observe(error)) throw error;
            this.assertAdmitting(error);
            // A new gateway's id is only a random draw, so a taken hosted name costs a redraw.
            if (!(error instanceof HostedNameTaken) || this.settings || attempt === 5) {
              if (error instanceof HostedNameTaken && !this.settings)
                this.pendingGatewayId = undefined;
              throw new CloudRelayManagementFailure(503, "relay-unreachable");
            }
            gatewayId = this.pendingGatewayId = randomUUID();
          }
        }
        signal?.throwIfAborted();
        const publicOrigin = custom ?? metadata.publicOrigin;
        if (!publicOrigin) throw new CloudRelayManagementFailure(400, "hostname-required");
        // Once a public identity exists, changing its network identity requires an explicit new installation.
        if (
          this.settings &&
          (this.settings.relayUrl !== relayUrl || this.settings.publicOrigin !== publicOrigin)
        )
          throw new CloudRelayManagementFailure(409, "configuration-invalid");
        const next: Settings = {
          ...(this.settings?.legacyEnvironment
            ? { legacyEnvironment: this.settings.legacyEnvironment }
            : {}),
          version: 1,
          gatewayId,
          relayUrl,
          publicOrigin: bindingOrigin(publicOrigin).origin,
          acmeDirectoryUrl,
          termsAccepted: input.termsAccepted ?? false,
          invitationRequired: metadata.invitationRequired,
          enabled: false,
        };
        this.requireSeparateHostname(next);
        if (!next.legacyEnvironment)
          await this.admitted(() =>
            (this.options.prepare ?? prepareGatewayOwner)({
              gatewayId,
              sessionFile: join(this.directory, "session.json"),
              ownerKeyFile: join(this.directory, "owner.key"),
              publicOrigin,
            }),
          );
        const previous = this.settings;
        this.settings = next;
        try {
          signal?.throwIfAborted();
          await this.admitted(() => this.persist());
          this.pendingGatewayId = undefined;
        } catch (error) {
          if (this.cleanup.observe(error)) throw error;
          this.settings = previous;
          throw error;
        }
        this.enrollment = { state: "pending" };
      } finally {
        this.busy = false;
      }
      return this.status();
    });
  }
  /**
   * Binds the hosted name to its owner key at the independent broker before relay discovery.
   * A selected broker must authorize setup; an unavailable broker cannot disclose the id to the relay.
   */
  private async claimHostedName(
    selection: DnsBrokerSelection,
    relayUrl: string,
    gatewayId: string,
    caller?: AbortSignal,
    onVerification?: (verification: DnsBrokerVerification | undefined) => void,
  ): Promise<"claimed" | "taken"> {
    const client = dnsBrokerClient({
      brokerUrl: selection.url,
      relayUrl,
      gatewayId,
      owner: () =>
        this.admitted(() =>
          readOrCreateGatewayOwnerKey(join(this.directory, "owner.key"), !this.settings),
        ),
      fetch: this.options.fetch,
      ...(onVerification ? { onVerificationRequired: onVerification } : {}),
    });
    const signal = caller ?? AbortSignal.timeout(15_000);
    try {
      if (!(await this.admitted(() => client.health(signal))))
        throw new Error("The DNS broker is unavailable");
      await this.admitted(() => client.claim(signal));
      if (!onVerification && this.connection.verification) {
        this.connection = { state: "idle" };
        this.revision++;
      }
      return "claimed";
    } catch (error) {
      if (this.cleanup.observe(error)) throw error;
      this.assertAdmitting(error);
      if (error instanceof DnsBrokerNameTaken) return "taken";
      if (error instanceof DnsBrokerVerificationRequired) {
        this.connection = { state: "waiting", verification: error.verification };
        this.revision++;
        throw new CloudRelayManagementFailure(503, "dns-verification-required");
      }
      caller?.throwIfAborted();
      if (error instanceof DnsBrokerAdmissionRefused)
        throw new CloudRelayManagementFailure(503, error.code);
      throw new CloudRelayManagementFailure(503, "relay-unreachable");
    }
  }
  async enable(
    input: {
      invitation?: string;
    } = {},
  ): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      return this.control(async () => {
        if (!this.settings) throw new CloudRelayManagementFailure(400, "configuration-invalid");
        this.requireSeparateHostname(this.settings);
        if (!this.settings.termsAccepted)
          throw new CloudRelayManagementFailure(400, "ca-terms-required");
        // The gateway keeps its id, so it must be out of its old account before it registers again.
        await this.admitted(() => this.release());
        if (await this.admitted(() => identityArtifactPresent(this.releaseFile)))
          throw new CloudRelayManagementFailure(503, "relay-unreachable");
        if (input.invitation !== undefined) {
          if (!input.invitation || input.invitation.length > 4096)
            throw new CloudRelayManagementFailure(400, "configuration-invalid");
          await this.admitted(() =>
            savePrivateJson(
              this.environment().OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE ??
                join(this.directory, "invitation.json"),
              { enrollmentToken: input.invitation },
            ),
          );
        }
        if (
          this.settings.invitationRequired &&
          !input.invitation &&
          !this.settings.legacyEnvironment
        ) {
          try {
            await this.admitted(() => access(this.environment().OMNESIS_CLOUD_RELAY_SESSION_FILE!));
          } catch {
            try {
              await this.admitted(() =>
                access(this.environment().OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE!),
              );
            } catch {
              throw new CloudRelayManagementFailure(400, "invitation-required");
            }
          }
        }
        const previouslyEnabled = this.settings.enabled;
        this.settings.enabled = true;
        try {
          await this.admitted(() => this.persist());
        } catch (error) {
          if (this.cleanup.observe(error)) throw error;
          this.settings.enabled = previouslyEnabled;
          throw error;
        }
        this.launch();
      });
    });
  }
  private launch(force = false): void {
    if (this.closed || this.pending || !this.settings?.enabled) return;
    this.publicRouteProbe.invalidate();
    clearTimeout(this.publicRouteTimer);
    clearTimeout(this.timer);
    // Ends a recheck still in flight, so it cannot write over what this launch finds.
    this.abort.abort();
    this.abort = new AbortController();
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(150_000)]);
    this.notice = undefined;
    this.pending = this.run(async () => {
      let unregistered: GatewayUnregistered | undefined;
      this.enrollment = { state: "pending" };
      this.launchStep = "registering";
      this.revision++;
      try {
        this.requireSeparateHostname(this.settings!);
        await this.admitted(() => this.options.stopLegacy?.());
        signal.throwIfAborted();
        if (!this.controller) {
          this.assertAdmitting();
          // Adopt the returned owner before checking admission again: close may have begun
          // while its factory was awaiting initialization, and must still join that actor.
          this.controller = await (this.options.controller ?? createGatewayAcmeController)(
            this.environment(),
            {
              configDir: this.options.configDir,
              activate: this.options.activate,
              fetch: this.options.fetch,
              signal,
            },
          );
        }
        this.assertAdmitting();
        signal.throwIfAborted();
        this.monitor.start();
        if (!this.controller && !this.settings!.legacyEnvironment)
          throw new Error("Certificate controller unavailable");
        if (this.controller)
          await this.admitted(() =>
            (this.options.register ?? registerGatewayKey)(this.keyOptions(signal)),
          );
        signal.throwIfAborted();
        this.enrollment = { state: "enrolled" };
        this.registrationRetries = 0;
        // A refusal the relay has since lifted must not keep the Relay page on the old failure.
        if (this.connection.state === "failed" && this.connection.error === "enrollment-refused")
          this.connection = { state: "idle" };
        await this.markConnected();
        await this.admitted(() => this.google!.refreshManaged(signal));
        await this.admitted(() => this.account!.refresh(signal));
        signal.throwIfAborted();
        this.tunnel ??= (this.options.startTunnel ?? startGatewayCloudTunnel)(
          this.options.gatewayUrl(),
          this.environment(),
          (removed) => this.forgotten(removed),
        );
        if (force || !this.publicReady) {
          this.launchStep = "certificate";
          this.revision++;
          if (await this.admitted(() => this.controller?.renew(signal)))
            this.lastRenewedAt = new Date().toISOString();
        }
        signal.throwIfAborted();
        this.certificateError = undefined;
        this.certificateRetries = 0;
        this.launchStep = "tunnel";
        this.revision++;
        // The relay drops public connections until it has accepted the tunnel, so a look taken
        // earlier would call a working address unreachable until the next recheck. A tunnel that
        // does not come online by then is looked at anyway and rechecked as usual.
        await this.tunnel
          ?.online(AbortSignal.any([signal, AbortSignal.timeout(this.recheckMs())]))
          .catch(() => {});
        signal.throwIfAborted();
        this.publicReady = await this.admitted(() => this.reachable(signal));
        // A first miss is not an error yet: the address is looked at again for a few minutes.
        if (this.publicReady) this.publicError = undefined;
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        if (!this.abort.signal.aborted) {
          if (error instanceof GatewayUnregistered) unregistered = error;
          // The page only shows a code; the reason has to be findable in the gateway log.
          log.warn(`Connecting to the relay failed: ${String(error)}`);
          if (this.enrollment.state !== "enrolled")
            this.enrollment = {
              state: "failed",
              error:
                error instanceof CloudRelayManagementFailure ? error.code : "enrollment-refused",
            };
          else this.certificateError = "certificate-renewal-failed";
          this.publicReady = false;
        }
      } finally {
        this.pending = undefined;
        this.revision++;
        if (unregistered) this.forgotten(unregistered.removed);
        else if (this.settings?.enabled && !this.abort.signal.aborted && !this.cleanup.uncertain) {
          this.scheduleNext(0);
          this.schedulePublicRouteRefresh();
        }
      }
    });
    void this.pending.catch(() => {});
  }
  /**
   * The first check can still miss a working address: the tunnel did not come online in time, or
   * the public name does not answer yet. Without a prompt second look the Relay page would call it
   * unreachable for an hour.
   */
  private scheduleNext(attempt: number): void {
    try {
      this.assertAdmitting();
    } catch {
      return;
    }
    const soon = this.recheckMs();
    if (this.enrollment.state !== "enrolled" && this.registrationRetries < PROBE_RETRIES) {
      // A registration that failed is tried again by itself: one hiccup must not cost an hour.
      this.registrationRetries++;
      this.timer = setTimeout(() => this.launch(true), soon);
    } else {
      const recheck = !this.publicReady && attempt < PROBE_RETRIES;
      if (!this.publicReady && !recheck) {
        this.publicError = "public-endpoint-unreachable";
        this.revision++;
      }
      this.timer = recheck
        ? setTimeout(() => {
            void this.recheck(attempt + 1).catch(() => {});
          }, soon)
        : setTimeout(() => this.launch(true), this.nextLaunchMs());
    }
    this.timer.unref();
  }
  private nextLaunchMs(): number {
    if (!this.certificateError) return ROUTINE_LAUNCH_MS;
    return CERTIFICATE_RETRY_MS[this.certificateRetries++] ?? ROUTINE_LAUNCH_MS;
  }
  private recheckMs(): number {
    return this.options.probeRetryMs ?? 15_000;
  }
  private reachable(signal: AbortSignal): Promise<boolean> {
    return this.publicRouteBinding()
      .then(async (binding) => {
        const ready = await this.publicRouteProbe
          .check(binding, signal, (active) =>
            (this.options.probe ?? defaultPublicProbe)(this.settings!.publicOrigin, active),
          )
          .catch((error: unknown) => {
            if (this.cleanup.observe(error)) throw error;
            return false;
          });
        // Network and TLS rejections are misses too; cancellation belongs to the retiring route.
        if (!signal.aborted) this.recordRouteProbe(binding.identity, ready);
        return ready;
      })
      .catch((error: unknown) => {
        if (this.cleanup.observe(error)) throw error;
        return false;
      });
  }
  private async publicRouteBinding(
    certificate?: X509Certificate | null,
  ): Promise<PublicRouteBinding> {
    if (certificate === undefined) {
      try {
        certificate = new X509Certificate(
          await this.admitted(() =>
            readFile(
              this.environment().OMNESIS_ACME_CERT_FILE ??
                this.environment().OMNESIS_TLS_CERT ??
                join(this.directory, "public.pem"),
            ),
          ),
        );
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        certificate = null;
      }
    }
    const tunnel = this.tunnel?.status();
    return {
      identity: JSON.stringify([
        this.settings?.publicOrigin,
        certificate?.fingerprint256,
        this.fingerprintSha256(),
        tunnel?.state,
        tunnel?.lastConnectedAt,
      ]),
      expiresAt:
        certificate && !certificate.checkIssued(certificate) && tunnel?.state === "online"
          ? Date.parse(certificate.validTo)
          : 0,
    };
  }
  private recordRouteProbe(identity: string, ready: boolean): void {
    const last = this.lastRouteProbe;
    const misses = ready ? 0 : last?.identity === identity ? last.misses + 1 : 1;
    this.lastRouteProbe = { identity, at: Date.now(), misses };
  }
  /**
   * Whether the route needs a probe now. A changed route (another name, certificate or tunnel
   * connection) is probed at once; an unchanged one waits by its readiness and misses so far.
   */
  private routeProbeDue(identity: string): boolean {
    const last = this.lastRouteProbe;
    if (!last || last.identity !== identity) return true;
    const elapsed = Date.now() - last.at;
    return elapsed < 0 || elapsed >= publicRouteProbeDelay(this.publicReady, last.misses);
  }
  /**
   * Independent from certificate/enrollment renewal; all paths share one physical probe slot.
   * The timer only looks locally every refresh interval: nothing is sent while enrollment has not
   * succeeded or the tunnel is down, since the relay could not route the probe to this gateway.
   */
  private schedulePublicRouteRefresh(): void {
    clearTimeout(this.publicRouteTimer);
    if (
      this.closed ||
      !this.settings?.enabled ||
      this.abort.signal.aborted ||
      this.cleanup.uncertain
    )
      return;
    const owner = this.abort;
    this.publicRouteTimer = setTimeout(() => {
      void this.run(async () => {
        if (this.enrollment.state !== "enrolled" || this.tunnel?.status().state !== "online")
          return;
        if (!this.routeProbeDue((await this.publicRouteBinding()).identity)) return;
        const ready = await this.reachable(owner.signal);
        if (owner !== this.abort || owner.signal.aborted) return;
        if (this.publicReady !== ready) this.revision++;
        this.publicReady = ready;
        this.publicError = ready ? undefined : "public-endpoint-unreachable";
      })
        .catch(() => undefined)
        .finally(() => {
          if (owner === this.abort && !owner.signal.aborted) this.schedulePublicRouteRefresh();
        });
    }, PUBLIC_ROUTE_REFRESH_MS);
    this.publicRouteTimer.unref();
  }
  private async recheck(attempt: number): Promise<void> {
    return this.run(async () => {
      const abort = this.abort;
      const ready = await this.admitted(() => this.reachable(abort.signal));
      // A stop or a newer launch owns the state from here.
      if (abort.signal.aborted) return;
      if (ready) {
        this.publicReady = true;
        this.publicError = undefined;
        this.revision++;
      }
      this.scheduleNext(attempt);
    });
  }
  private async stop(): Promise<void> {
    this.publicRouteProbe.invalidate();
    this.lastRouteProbe = undefined;
    clearTimeout(this.publicRouteTimer);
    this.abort.abort();
    this.google?.cancel();
    this.account?.cancel();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopTunnel();
    const errors: unknown[] = [];
    try {
      await this.publicRouteProbe.join();
    } catch (error) {
      if (this.cleanup.observe(error)) errors.push(error);
    }
    try {
      await this.pending;
    } catch (error) {
      this.cleanup.observe(error);
      errors.push(error);
    }
    try {
      await this.closeTunnel();
      this.tunnel = undefined;
    } catch (error) {
      this.cleanup.observe(error);
      errors.push(error);
    }
    this.fingerprint = this.fingerprintSha256();
    this.spkiFingerprint = this.spkiFingerprintSha256();
    try {
      await this.closeController();
      this.controller = undefined;
    } catch (error) {
      this.cleanup.observe(error);
      errors.push(error);
    }
    this.publicReady = false;
    try {
      await this.options.stopLegacy?.();
    } catch (error) {
      this.cleanup.observe(error);
      errors.push(error);
    }
    if (errors.length) throw combinedCleanupErrors(errors, "Cloud relay cleanup failed");
  }
  /**
   * The relay answered this gateway's own proven keys that it has no registration for it: its
   * Omnesis account was deleted, or its owner unlinked it on the account page (`removed`). The
   * gateway leaves as if its owner had disconnected it here, so it can be connected again from
   * scratch. Devices already paired stay paired: they belong to the gateway. Nothing else the
   * relay says, and no failure to reach it, leads here.
   */
  private forgotten(removed: boolean): void {
    // An unlink outranks a deletion: whichever answer arrived first, the more specific one shows.
    if (removed && this.notice === "account-deleted") {
      this.notice = "gateway-removed";
      this.revision++;
    }
    this.forgetRemoved ||= removed;
    this.forgetting ??= this.forget()
      .catch((error: unknown) => {
        this.cleanup.observe(error);
        log.warn(`Leaving the account failed: ${String(error)}`);
      })
      .finally(() => {
        this.forgetting = undefined;
        this.forgetRemoved = false;
      });
  }
  private async forget(): Promise<void> {
    return this.run(async () => {
      // A late word from a tunnel that is already stopped changes nothing.
      if (!this.settings!.enabled) return;
      const removed = this.forgetRemoved;
      log.warn(
        removed
          ? "The relay no longer has this gateway: it was unlinked on its Omnesis account page"
          : "The relay no longer has this gateway: its Omnesis account was deleted",
      );
      await this.admitted(() => this.leave(false));
      this.notice = this.forgetRemoved ? "gateway-removed" : "account-deleted";
      this.revision++;
    });
  }
  private get releaseFile(): string {
    return join(this.directory, "release.json");
  }
  /**
   * Out of its account and off the relay: remote access off, the account link with its trusted
   * sign-ins gone (the owner's enrollment policy and refused sign-ins are kept for the next link),
   * and the relay session, invitation and recovery receipt removed.
   *
   * The gateway id, the public certificate and its key stay, and the listener keeps answering
   * for the public name with them. Devices that joined by signing in pinned that key and reach
   * the gateway under that name at home, so they keep working; and a gateway that connects again
   * asks for the same address with the same key. `departing` is the owner disconnecting a
   * gateway the relay still has, which the relay is then asked to drop.
   */
  private async leave(departing: boolean): Promise<void> {
    const settings = this.settings!,
      options = this.keyOptions();
    // A gateway that never registered has nothing on the relay to drop.
    const release =
      departing && (await this.admitted(() => identityArtifactPresent(options.sessionFile)));
    this.connectAbort.abort();
    this.signup = undefined;
    this.connection = { state: "idle" };
    await this.admitted(() => this.stop());
    await this.admitted(() => this.account!.forget());
    await this.admitted(() => this.google!.forget());
    // The session proves this gateway to the relay one last time; otherwise it is dead there.
    if (release)
      await this.admitted(() =>
        savePrivateJson(this.releaseFile, {
          version: 1,
          relayUrl: options.relayUrl,
          gatewayId: options.gatewayId,
          publicOrigin: options.publicOrigin,
          sessionFile: options.sessionFile,
          ownerKeyFile: options.ownerKeyFile,
          certificateFile: options.certificateFile,
          privateKeyFile: options.privateKeyFile,
          createdAt: Date.now(),
        } satisfies GatewayRelease),
      );
    else await this.admitted(() => rm(options.sessionFile, { force: true }));
    for (const spent of [
      options.enrollmentTokenFile ?? join(this.directory, "invitation.json"),
      options.recoveryReceiptFile ?? `${options.sessionFile}.recovery.json`,
    ])
      await this.admitted(() => rm(spent, { force: true }));
    settings.enabled = false;
    await this.admitted(() => this.persist());
    this.enrollment = { state: "unconfigured" };
    this.certificateError = this.publicError = this.lastRenewedAt = undefined;
    this.certificateRetries = 0;
    this.registrationRetries = 0;
  }
  /**
   * Asks the relay to drop the gateway its owner disconnected, until it has: the relay may have
   * been out of reach when the owner did. A relay that never answers is given up after a month.
   */
  private release(): Promise<void> {
    if (this.closed) return this.releasing ?? Promise.resolve();
    return (this.releasing ??= this.run(async () => {
      clearTimeout(this.releaseTimer);
      let record: GatewayRelease;
      try {
        record = gatewayReleaseSchema.parse(
          await this.admitted(() => readPrivateJson(this.releaseFile)),
        );
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        if (
          !this.closed &&
          !(error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        )
          log.warn("The pending cloud relay release could not be read; it remains pending");
        return;
      }
      try {
        this.releaseAbort.signal.throwIfAborted();
        if (record.createdAt > Date.now() - GATEWAY_RELEASE_DAYS * 86400_000)
          await this.admitted(() =>
            releaseGateway(record, {
              configDir: this.options.configDir,
              register: this.options.register ?? registerGatewayKey,
              fetch: this.options.fetch,
              signal: AbortSignal.any([this.releaseAbort.signal, AbortSignal.timeout(20_000)]),
            }),
          );
        this.releaseAbort.signal.throwIfAborted();
        await this.admitted(() => rm(record.sessionFile, { force: true }));
        await this.admitted(() => rm(this.releaseFile, { force: true }));
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        if (this.closed) return;
        log.warn(`The relay has not dropped the disconnected gateway yet: ${String(error)}`);
        this.releaseTimer = setTimeout(
          () => {
            void this.release().catch(() => {});
          },
          this.options.releaseRetryMs ?? 15 * 60_000,
        );
        this.releaseTimer.unref();
      }
    }).finally(() => (this.releasing = undefined)));
  }
  private async control(action: () => Promise<void>): Promise<CloudRelayManagementStatus> {
    if (this.busy) throw new CloudRelayManagementFailure(409, "operation-in-progress");
    this.busy = true;
    try {
      await this.admitted(() => action());
    } finally {
      this.busy = false;
    }
    return this.status();
  }
  async disable(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      return this.control(async () => {
        this.abort.abort();
        try {
          if (this.settings) {
            this.settings.enabled = false;
            await this.admitted(() => this.persist());
          }
        } finally {
          await this.admitted(() => this.stop());
        }
      });
    });
  }
  async reconnect(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      return this.control(async () => {
        if (!this.settings?.enabled)
          throw new CloudRelayManagementFailure(409, "configuration-invalid");
        await this.admitted(() => this.stop());
        this.launch();
      });
    });
  }
  async renew(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      return this.control(async () => {
        if (!this.settings?.enabled)
          throw new CloudRelayManagementFailure(409, "configuration-invalid");
        if (this.pending) throw new CloudRelayManagementFailure(409, "operation-in-progress");
        clearTimeout(this.timer);
        this.launch(true);
      });
    });
  }
  /** The relay a person who is not connected yet would sign up with, when that is settled. */
  private signupRelayUrl(): string | undefined {
    if (this.account!.status().linked || this.serviceError()) return undefined;
    return installationRelayUrl(this.options.env, this.settings?.relayUrl);
  }
  /**
   * Asks the relay whether its accounts need approval, so the page can say where to ask before
   * anyone tries. Public metadata, read only for a gateway that is not linked to an account, at
   * most every thirty seconds unless `fresh` asks again now, as starting a connection does. Never
   * throws: a relay that does not answer keeps the last answer.
   */
  async refreshSignupAccess(options: { fresh?: boolean } = {}): Promise<void> {
    return this.run(async () => {
      const relayUrl = this.signupRelayUrl();
      if (this.closed || !relayUrl) return;
      const known = this.signupAccess?.relayUrl === relayUrl ? this.signupAccess : undefined;
      if (known && known.until > Date.now() && !options.fresh) return;
      this.signupAccessRead ??= (this.options.signupAccess ?? relaySignupAccess)(
        relayUrl,
        AbortSignal.timeout(5000),
        this.options.fetch,
      )
        .then(
          (value) => ({ value, answered: true, until: Date.now() + SIGNUP_ACCESS_TTL_MS }),
          (error: unknown) => {
            if (this.cleanup.observe(error)) throw error;
            log.debug(`Reading the relay's signup access failed: ${String(error)}`);
            return {
              value: known?.value,
              answered: known?.answered ?? false,
              until: Date.now() + SIGNUP_ACCESS_RETRY_MS,
            };
          },
        )
        .then((answer) => {
          this.signupAccess = { relayUrl, ...answer };
        })
        .finally(() => (this.signupAccessRead = undefined));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await this.admitted(() =>
        Promise.race([
          this.signupAccessRead,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, SIGNUP_ACCESS_WAIT_MS);
            timer.unref();
          }),
        ]),
      );
      clearTimeout(timer);
    });
  }
  /** The relay's last answer about who may sign up, for the relay this gateway would connect to. */
  private knownSignupAccess(): GatewaySignupAccess | undefined {
    const relayUrl = this.signupRelayUrl();
    return relayUrl && this.signupAccess?.relayUrl === relayUrl
      ? this.signupAccess.value
      : undefined;
  }
  /** Whether that relay answered that anyone may create an account, rather than not answering. */
  private signupOpenToAnyone(): boolean {
    const relayUrl = this.signupRelayUrl();
    return Boolean(
      relayUrl &&
      this.signupAccess?.relayUrl === relayUrl &&
      this.signupAccess.answered &&
      this.signupAccess.value === undefined,
    );
  }
  async status(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      const s = this.settings,
        direct = this.options.directIdentity();
      const signup = this.knownSignupAccess();
      let certificate: CloudRelayManagementStatus["certificate"] = { state: "unconfigured" };
      let publicCertificate: X509Certificate | null = null;
      if (s) {
        try {
          const cert = new X509Certificate(
            await this.admitted(() =>
              readFile(
                this.environment().OMNESIS_ACME_CERT_FILE ??
                  this.environment().OMNESIS_TLS_CERT ??
                  join(this.directory, "public.pem"),
              ),
            ),
          );
          const expiry = Date.parse(cert.validTo);
          publicCertificate = cert;
          certificate = {
            state:
              expiry <= Date.now()
                ? "expired"
                : cert.checkIssued(cert)
                  ? "bootstrap"
                  : expiry - Date.now() < 30 * 86400_000
                    ? "expiring"
                    : "valid",
            expiresAt: new Date(expiry).toISOString(),
          };
        } catch {
          if (this.certificateError) certificate.state = "failed";
        }
      }
      certificate.lastError = this.certificateError;
      certificate.lastRenewedAt = this.lastRenewedAt;
      // A name reserved by a connection that never finished is not this gateway's address yet.
      const origin = this.publicOrigin();
      const connecting = ["waiting", "registering", "linking"].includes(this.connection.state);
      const cloud: CloudRelayNetworkIdentity = {
        id: "cloud",
        names: origin ? [new URL(origin).hostname] : [],
        kind:
          certificate.state === "unconfigured"
            ? "unconfigured"
            : certificate.state === "bootstrap"
              ? "self-signed"
              : "public-ca",
        state: certificate.state === "bootstrap" ? "valid" : certificate.state,
        expiresAt: certificate.expiresAt,
        pinPolicy: "strict-key-pin-or-public-pki",
      };
      const tunnel = this.tunnel?.status();
      const e = s ? this.environment() : undefined;
      const recovery = s
        ? await this.admitted(() =>
            gatewayRecoveryReceiptStatus({
              relayUrl: s.relayUrl,
              gatewayId: s.gatewayId,
              publicOrigin: s.publicOrigin,
              sessionFile:
                e!.OMNESIS_CLOUD_RELAY_SESSION_FILE ?? join(this.directory, "session.json"),
              ownerKeyFile: e!.OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE,
              recoveryReceiptFile: e!.OMNESIS_CLOUD_RELAY_RECOVERY_RECEIPT_FILE,
            }),
          )
        : undefined;
      return {
        certificateMonitor: this.monitor.status(),
        ...(recovery ? { recovery } : {}),
        revision: this.revision,
        enabled: s?.enabled ?? false,
        configured: Boolean(s),
        serviceConfigured: !this.serviceError(),
        serviceError: this.serviceError(),
        gatewayId: s?.gatewayId,
        hostname: origin ? new URL(origin).hostname : undefined,
        publicOrigin: origin,
        identities: [direct, cloud],
        directCertificate: { state: direct.state, expiresAt: direct.expiresAt },
        config: {
          relayUrl: s?.relayUrl ?? installationRelayUrl(this.options.env),
          // What was saved, for the record; the address offered is `publicOrigin` above.
          publicOrigin: s?.publicOrigin,
          // Before the first connect, the directory a connect would use.
          acmeDirectoryUrl: s?.acmeDirectoryUrl || (s ? undefined : this.defaultAcmeDirectoryUrl()),
          // Terms are shown only for Let's Encrypt; another directory's operator states its own.
          acmeTermsUrl:
            (s ? s.acmeDirectoryUrl : this.defaultAcmeDirectoryUrl()) === LETS_ENCRYPT_DIRECTORY
              ? "https://letsencrypt.org/repository/"
              : undefined,
          termsAccepted: s?.termsAccepted ?? false,
          invitationRequired: s?.invitationRequired ?? true,
        },
        enrollment: { ...this.enrollment },
        tunnel: tunnel ?? { state: s?.enabled ? "connecting" : "disabled" },
        certificate,
        publicMcp: {
          ...this.publicRouteProbe.snapshot(await this.publicRouteBinding(publicCertificate)),
          lastError: this.publicError,
          ready: this.publicReady && tunnel?.state === "online",
          url: origin ? `${origin}/mcp` : undefined,
        },
        google: {
          ...this.google!.status(),
          canLink:
            !this.account!.accountModeActivated() &&
            this.google!.status().configured &&
            Boolean(s?.enabled && this.enrollment.state === "enrolled"),
          canUnlink: this.google!.status().linked && Boolean(s),
        },
        account: {
          ...this.account!.status(),
          canLink:
            this.account!.status().canLink &&
            Boolean(s?.enabled && this.enrollment.state === "enrolled"),
        },
        ...(this.connection.state === "idle"
          ? {}
          : {
              connect: {
                ...this.connection,
                ...(this.connectIntent ? { intent: this.connectIntent } : {}),
                ...(this.connection.state === "registering" ? { step: this.launchStep } : {}),
              },
            }),
        ...(s && !this.connected && !connecting
          ? {
              unfinished: {
                ...(this.connection.state === "failed" && this.connection.error
                  ? { error: this.connection.error }
                  : this.enrollment.state === "failed" && this.enrollment.error
                    ? { error: this.enrollment.error }
                    : {}),
              },
            }
          : {}),
        deviceEnrollment: this.account!.enrollmentStatus(),
        ...(this.account!.incidentHold() ? { incidentHold: this.account!.incidentHold() } : {}),
        ...(this.notice ? { notice: this.notice } : {}),
        ...(signup ? { signup: { ...signup } } : {}),
        can: {
          configure: !this.serviceError() && !this.busy && !s?.enabled,
          enable: Boolean(s && !s.enabled),
          disable: Boolean(s?.enabled),
          reconnect: Boolean(s?.enabled && !this.pending),
          renew: Boolean(s?.enabled && !this.pending),
          startOver: Boolean(
            s &&
            !this.connected &&
            !s.legacyEnvironment &&
            !this.busy &&
            !this.pending &&
            !this.linkingUnderWay(),
          ),
        },
      };
    });
  }
  managedGoogleBrowser() {
    return this.settings?.enabled && this.enrollment.state === "enrolled"
      ? this.google!.managedBrowser()
      : undefined;
  }
  managedAccountBrowser() {
    return this.settings?.enabled && this.enrollment.state === "enrolled"
      ? this.account!.managedBrowser()
      : undefined;
  }
  accountModeActivated(): boolean {
    return this.account!.accountModeActivated();
  }
  accountPairingIdentity() {
    return this.account!.pairingIdentity();
  }
  /**
   * Configure, register and link from one sign-in. The relay's answer only supplies an
   * invitation and an account; the gateway still proves its own keys and checks the link.
   * Connecting accepts the certificate authority's terms the page states; only an explicit
   * `termsAccepted: false` refuses them. A gateway already linked to an account is refused: it
   * is unlinked first.
   *
   * A connection still waiting for its sign-in carries on when asked again with nothing new. One
   * asked for another choice or another invite starts again with them, keeping the reserved name:
   * the relay's operation names the choice and the invite it was started with, so carrying on
   * would sign in without the invite, or create what the owner no longer asked for. Past the
   * sign-in, a connection always carries on.
   */
  async connect(input: {
    termsAccepted?: boolean;
    intent?: "create" | "existing";
    /** The invite link or code that may create the account, as the person pasted it. */
    invite?: string;
  }): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (input.termsAccepted === false)
        throw new CloudRelayManagementFailure(400, "ca-terms-required");
      if (this.account!.status().linked)
        throw new CloudRelayManagementFailure(409, "already-connected");
      await this.refreshSignupAccess({ fresh: true });
      const access = this.knownSignupAccess();
      // Creating an account is refused up front while the relay creates none; signing in to one
      // that exists is not. The relay decides either way when the sign-in happens.
      if (access && "closed" in access && input.intent === "create")
        throw new CloudRelayManagementFailure(400, "signup-closed");
      // Where the relay said anyone may create an account, an invite is not checked first. It is
      // still sent: the relay keeps a good one in case it turns invite-only before the account is
      // created, and spends it only then.
      if (input.invite !== undefined && !this.signupOpenToAnyone())
        await this.checkInvite(input.invite);
      if (
        ["waiting", "registering", "linking"].includes(this.connection.state) &&
        (this.connection.state !== "waiting" || this.connectPreparation || this.signup)
      ) {
        const changed =
          (input.intent !== undefined && input.intent !== this.connectIntent) ||
          (input.invite !== undefined && input.invite !== this.connectInvite);
        if (this.connection.state !== "waiting" || !changed) return this.status();
        await this.admitted(() => this.stopConnecting());
      }
      const intent = input.intent ?? "existing";
      this.connectIntent = intent;
      this.connectInvite = input.invite;
      this.connectAbort = new AbortController();
      const controller = this.connectAbort;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]);
      this.connection = { state: "waiting" };
      let verificationShown = false;
      let exposeVerification!: () => void;
      const verificationReady = new Promise<void>((resolve) => {
        exposeVerification = resolve;
      });
      const onVerification = (verification: DnsBrokerVerification | undefined) => {
        if (signal.aborted || !verification) return;
        // Keep the completed check visible until an actual sign-in destination is ready.
        this.connection = { state: "waiting", verification };
        this.revision++;
        verificationShown = true;
        exposeVerification();
      };
      const preparing: Promise<void> = this.prepareConnect(
        { ...input, intent },
        signal,
        onVerification,
        controller.signal,
      )
        .catch((error: unknown) => {
          if (this.connectAbort !== controller) return;
          if (signal.aborted) {
            if (!controller.signal.aborted) {
              this.connection = { state: "failed", error: "expired" };
              this.revision++;
            }
            return;
          }
          this.connection = verificationShown
            ? {
                state: "failed",
                error: shownConnectFailure(error) ?? "enrollment-refused",
              }
            : { state: "idle" };
          this.revision++;
          if (!verificationShown) throw error;
        })
        .finally(() => {
          if (this.connectPreparation === preparing) this.connectPreparation = undefined;
        });
      this.connectPreparation = preparing;
      // Ordinary setup still returns its sign-in page. A browser check is exposed while
      // the owned preparation keeps waiting, so HTTP requests never wait for a person.
      await Promise.race([preparing, verificationReady]);
      return this.status();
    });
  }
  /**
   * Names a mistyped, expired or spent invite before connecting starts, rather than after this
   * gateway has claimed a name. A relay that can't answer now still checks it when sign-up starts.
   */
  private async checkInvite(invite: string): Promise<void> {
    const relayUrl = installationRelayUrl(this.options.env, this.settings?.relayUrl);
    if (!relayUrl) return;
    let answer;
    try {
      answer = await (this.options.inviteStatus ?? relayInviteStatus)(
        relayUrl,
        invite,
        AbortSignal.timeout(10_000),
        this.options.fetch,
      );
    } catch (error) {
      log.debug(`Checking the invite with the relay failed: ${String(error)}`);
      return;
    }
    if (answer.status === "closed") throw new CloudRelayManagementFailure(400, "signup-closed");
    if (answer.status !== "valid")
      throw new CloudRelayManagementFailure(400, `invite-${answer.status}`);
  }
  private async prepareConnect(
    input: { intent: "create" | "existing"; invite?: string },
    signal: AbortSignal,
    onVerification: (verification: DnsBrokerVerification | undefined) => void,
    lifetime: AbortSignal,
  ): Promise<void> {
    return this.run(async () => {
      this.notice = undefined;
      // A gateway named by its environment is already configured, by its operator.
      if (!this.settings || !(this.settings.enabled || this.settings.legacyEnvironment))
        await this.admitted(() => this.configure({ termsAccepted: true }, signal, onVerification));
      signal.throwIfAborted();
      const env = this.environment();
      const client = new GatewaySignupClient({
        relayUrl: this.settings!.relayUrl,
        gatewayId: this.settings!.gatewayId,
        ownerKeyFile: env.OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE!,
        fetch: this.options.fetch,
      });
      let pending: GatewaySignupPending;
      try {
        pending = await this.admitted(() => client.start(signal, input.intent, input.invite));
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        if (error instanceof GatewaySignupInviteRefused)
          throw new CloudRelayManagementFailure(400, error.reason);
        throw new CloudRelayManagementFailure(503, "relay-unreachable");
      }
      signal.throwIfAborted();
      this.signup = { client, pending };
      this.connection = {
        state: "waiting",
        authorizeUrl: pending.authorizeUrl,
        connectUrl: pending.connectUrl,
        ...(pending.connectShortUrl ? { connectShortUrl: pending.connectShortUrl } : {}),
        code: pending.code,
        expiresAt: pending.expiresAt,
      };
      this.revision++;
      void this.finishConnect(
        client,
        pending,
        lifetime,
        input.intent,
        input.invite !== undefined,
      ).catch(() => {});
    });
  }
  private async finishConnect(
    client: GatewaySignupClient,
    pending: GatewaySignupPending,
    signal: AbortSignal,
    intent: "create" | "existing",
    /** Whether the owner sent an invite with this connection. */
    invited: boolean,
  ): Promise<void> {
    return this.run(async () => {
      // The status carries one word; the log line names the step and the underlying reason.
      let step = "waiting for the sign-in";
      const fail = (
        error: NonNullable<CloudRelayManagementStatus["connect"]>["error"],
        reason?: unknown,
      ) => {
        if (signal.aborted) return;
        if (reason !== undefined)
          log.warn(`Connecting by sign-in failed while ${step}: ${String(reason)}`);
        this.connection = { state: "failed", error };
        this.signup = undefined;
        this.revision++;
      };
      let approved: Extract<
        Awaited<ReturnType<GatewaySignupClient["poll"]>>,
        { status: "approved" }
      >;
      try {
        for (;;) {
          signal.throwIfAborted();
          if (pending.expiresAt * 1000 <= Date.now()) return fail("expired");
          const result = await this.admitted(() =>
            client.poll(pending, signal).catch((error: unknown) => {
              if (this.cleanup.observe(error)) throw error;
              return undefined;
            }),
          );
          if (result?.status === "denied") return fail(result.reason);
          if (result?.status === "approved") {
            approved = result;
            break;
          }
          // Closing, cancelling or starting over ends the wait between polls at once.
          await this.admitted(() =>
            delay(this.options.signupPollMs ?? SIGNUP_POLL_MS, undefined, { signal, ref: false }),
          );
        }
        step = "registering this gateway";
        this.connection = { state: "registering" };
        this.revision++;
        if (!this.settings!.enabled || this.enrollment.state !== "enrolled") {
          await this.admitted(() =>
            savePrivateJson(this.environment().OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE!, {
              enrollmentToken: approved.enrollmentToken,
            }),
          );
          // An earlier attempt may have left the relay turned on but never registered.
          if (this.settings!.enabled) this.launch(true);
          else await this.admitted(() => this.enable());
        }
        await this.admitted(() => this.pending);
        signal.throwIfAborted();
        if (this.enrollment.state !== "enrolled") return fail("enrollment-refused");
        step = "linking the account";
        this.connection = { state: "linking" };
        this.revision++;
        const accountId = await this.admitted(() =>
          client.link(
            pending,
            this.options.register ?? registerGatewayKey,
            this.keyOptions(signal),
          ),
        );
        if (accountId !== approved.accountId)
          return fail(
            "account-link-failed",
            "the relay linked another account than the sign-in approved",
          );
        step = "saving the link";
        await this.admitted(() =>
          this.account!.completeSignup({
            accountId,
            nonce: pending.nonce,
            proof: approved.signInProof,
            ...(approved.credentialPublicKey
              ? { credentialPublicKey: approved.credentialPublicKey }
              : {}),
            signal,
          }),
        );
        await this.admitted(() => this.account!.refresh(signal));
        // The relay says whether this sign-in created the account; an older relay says nothing.
        this.connection =
          intent === "create" && approved.accountCreated === false
            ? { state: "done", existingAccount: true, ...(invited ? { inviteUnused: true } : {}) }
            : { state: "done" };
        this.signup = undefined;
        this.revision++;
      } catch (error) {
        if (this.cleanup.observe(error)) throw error;
        fail(
          this.enrollment.state === "enrolled" ? "account-link-failed" : "enrollment-refused",
          error,
        );
      }
    });
  }
  async cancelConnect(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      await this.admitted(() => this.stopConnecting());
      this.revision++;
      return this.status();
    });
  }
  async acknowledgeConnect(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (this.connection.state === "done" && this.connection.existingAccount) {
        this.connection = { state: "done" };
        this.revision++;
      }
      return this.status();
    });
  }
  /** Ends the connection under way, telling the relay when it still waits for a sign-in. */
  private async stopConnecting(): Promise<void> {
    this.connectAbort.abort();
    const preparing = this.connectPreparation;
    if (preparing) await this.admitted(() => preparing.catch(() => {}));
    const signup = this.signup;
    this.signup = undefined;
    if (signup && this.connection.state === "waiting")
      await this.admitted(() => signup.client.cancel(signup.pending));
    this.connection = { state: "idle" };
    this.connectIntent = undefined;
    this.connectInvite = undefined;
  }
  /** After the sign-in: registering this gateway, then linking it. Starting over waits for it. */
  private linkingUnderWay(): boolean {
    return this.connection.state === "registering" || this.connection.state === "linking";
  }
  /**
   * Discards a connection that never finished: the reserved address, the gateway id, the owner
   * key that claimed the name, the saved choices and anything the attempt left. The gateway is
   * then as if it had never connected, and connecting again starts from scratch. A hosted name
   * stays bound at the DNS broker to a key that no longer exists, and is never drawn again.
   * Refused once the gateway has registered with the relay: unlinking is the way out then.
   */
  async startOver(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (this.connected || this.settings?.legacyEnvironment || this.account!.status().linked)
        throw new CloudRelayManagementFailure(409, "already-connected");
      // A registration in flight may succeed, and a registered gateway is never started over.
      if (this.linkingUnderWay() || this.pending)
        throw new CloudRelayManagementFailure(409, "operation-in-progress");
      // A gateway that never started connecting has nothing to discard, and nothing is touched.
      if (!this.settings && this.connection.state === "idle") return this.status();
      // No retry may start a registration from here on: the next one is cancelled now.
      clearTimeout(this.timer);
      this.timer = undefined;
      return this.control(async () => {
        await this.admitted(() => this.stopConnecting());
        await this.admitted(() => this.stop());
        const settings = this.settings;
        if (settings) {
          const e = this.environment();
          // The configuration goes first: without it, whatever a crash leaves is never read.
          for (const file of [
            this.file,
            e.OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE!,
            e.OMNESIS_CLOUD_RELAY_SESSION_FILE!,
            `${e.OMNESIS_CLOUD_RELAY_SESSION_FILE!}.recovery.json`,
            e.OMNESIS_CLOUD_RELAY_ENROLLMENT_TOKEN_FILE!,
            e.OMNESIS_ACME_CERT_FILE!,
            e.OMNESIS_ACME_KEY_FILE!,
            e.OMNESIS_ACME_ACCOUNT_KEY_FILE!,
            `${e.OMNESIS_ACME_ACCOUNT_KEY_FILE!}.dns-broker.json`,
            this.registeredFile,
          ])
            await this.admitted(() => rm(file, { force: true }));
          log.info("Discarded an unfinished connection to the relay; this gateway starts over");
        }
        this.settings = undefined;
        this.pendingGatewayId = undefined;
        this.enrollment = { state: "unconfigured" };
        this.certificateError = this.publicError = this.lastRenewedAt = undefined;
        this.certificateRetries = 0;
        this.fingerprint = this.spkiFingerprint = undefined;
        this.registrationRetries = 0;
        this.notice = undefined;
        this.revision++;
      });
    });
  }
  async setEnrollmentPolicy(policy: "automatic" | "ask"): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      await this.admitted(() => this.account!.setEnrollmentPolicy(policy));
      this.revision++;
      return this.status();
    });
  }
  /** Saved before the monitor's journal records the incidents, so a crash can't lose the hold. */
  private holdForIncidents(incidents: CertificateIncident[]): Promise<void> {
    return this.hold(
      incidents.map((incident) => incident.certificateFingerprint),
      "A certificate for this gateway's public name has a key it doesn't hold",
    );
  }
  private async hold(evidence: string[], reason: string): Promise<void> {
    return this.run(async () => {
      const added = await this.admitted(() => this.account!.holdForCertificateIncident(evidence));
      if (!added) return;
      this.revision++;
      log.warn(`${reason}: new devices now wait for approval`);
      this.options.onIncidentHold?.();
    });
  }
  /** The name and account the hosted name's CAA record must keep binding, once published. */
  private async expectedCaa(): Promise<
    { hostname: string; accountUri: string; publishedAt?: number } | undefined
  > {
    return this.run(async () => {
      const accountUri = await this.admitted(() => this.controller?.expectedCaa?.());
      const origin = this.publicOrigin();
      if (!accountUri || !origin) return undefined;
      const publishedAt = await this.admitted(() => this.controller?.caaPublishedAt?.());
      return {
        hostname: new URL(origin).hostname,
        accountUri,
        ...(publishedAt === undefined ? {} : { publishedAt }),
      };
    });
  }
  /**
   * The owner looked into a certificate incident. Only callers that know the request didn't come
   * through the relay may call this: the gateway admin route and the local CLI.
   */
  async acknowledgeIncidentHold(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      await this.admitted(() => this.account!.acknowledgeIncidentHold());
      this.revision++;
      return this.status();
    });
  }
  async removeTrustedSignIn(id: string): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      await this.admitted(() => this.account!.removeTrustedSignIn(id));
      this.revision++;
      return this.status();
    });
  }
  /**
   * The owner opened the Omnesis account page, or came back to it, perhaps from adding a passkey
   * on the relay's account page: read the account's sign-ins now instead of at the hourly
   * check-in, so the page follows within seconds. This is the check-in's own read, so it pins only
   * what that would pin and never trusts anything by itself. One read at a time, at most one per
   * `accountRefreshMs`; a call inside that window queues one more read at its end, so coming back
   * soon after opening the page is still noticed. An unlinked gateway has nothing to read.
   */
  async refreshAccount(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (!this.accountRead && this.accountReadable()) {
        const wait =
          this.accountReadAt + (this.options.accountRefreshMs ?? ACCOUNT_REFRESH_MS) - Date.now();
        if (wait <= 0) this.readAccount();
        else
          (this.accountReadTimer ??= setTimeout(() => {
            this.accountReadTimer = undefined;
            void this.refreshAccount().catch(() => {});
          }, wait)).unref();
      }
      await this.accountRead;
      return this.status();
    });
  }
  private accountReadable(): boolean {
    return Boolean(
      this.settings?.enabled &&
      this.enrollment.state === "enrolled" &&
      this.account!.status().linked,
    );
  }
  /** A launch may read the account at the same moment; the account link shares that fetch. */
  private readAccount(): void {
    this.accountReadAt = Date.now();
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(ACCOUNT_REFRESH_TIMEOUT_MS),
    ]);
    this.accountRead = this.account!.refresh(signal)
      .then(() => {
        this.revision++;
      })
      .finally(() => (this.accountRead = undefined));
  }
  async passkeyConfirmation() {
    return this.run(async () => {
      return this.admitted(() => this.account!.passkeyConfirmationOptions());
    });
  }
  async confirmPasskey(proof: unknown): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      await this.admitted(() => this.account!.confirmPasskey(proof));
      this.revision++;
      return this.status();
    });
  }
  verifiedAccountId(): string | undefined {
    return this.account!.verifiedAccountId();
  }
  async accountLink(input: { requestOrigin: string }) {
    return this.run(async () => {
      if (!this.settings?.enabled || this.enrollment.state !== "enrolled")
        throw new CloudRelayManagementFailure(409, "configuration-invalid");
      return this.account!.start(input);
    });
  }
  async accountCallback(input: { url: string; cookie?: string }) {
    return this.run(async () => {
      return this.account!.callback(input);
    });
  }
  /**
   * The owner disconnects this gateway: it leaves its account and can no longer be reached
   * through the relay, whether or not the relay can be told right now.
   */
  async accountUnlink(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (!this.settings) throw new CloudRelayManagementFailure(409, "configuration-invalid");
      return this.control(async () => {
        await this.admitted(() => this.leave(true));
        await this.admitted(() => this.release());
        this.revision++;
      });
    });
  }
  verifiedGoogleOwnerAccountId(): string | undefined {
    return this.google?.verifiedOwnerAccountId();
  }
  async googleLink(input: { requestOrigin: string }) {
    return this.run(async () => {
      if (!this.settings?.enabled || this.account!.accountModeActivated())
        throw new CloudRelayManagementFailure(409, "configuration-invalid");
      return this.google!.start(input);
    });
  }
  async googleCallback(input: { url: string; cookie?: string }) {
    return this.run(async () => {
      return this.google!.callback(input);
    });
  }
  async googleUnlink(): Promise<CloudRelayManagementStatus> {
    return this.run(async () => {
      if (!this.settings) throw new CloudRelayManagementFailure(409, "configuration-invalid");
      await this.admitted(() => this.google!.unlink());
      this.revision++;
      return this.status();
    });
  }
  close(): Promise<void> {
    this.stopAdmission();
    return this.cleanup.close(
      async () => {
        await this.stop();
      },
      async () => {
        await this.closeMonitor();
      },
      async () => {
        await this.releasing;
      },
      async () => {
        await this.forgetting;
      },
      async () => {
        await this.signupAccessRead;
      },
      async () => {
        await this.accountRead;
      },
    );
  }
}
