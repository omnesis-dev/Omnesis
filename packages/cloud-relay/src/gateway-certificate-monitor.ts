// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { z } from "zod";
import { cleanupReceipt, OwnedCleanupLifecycle } from "./owned-cleanup-lifecycle.js";
import { bindingOrigin } from "./gateway-binding.js";
import { caaBinding, caaObservationDigest, lookupCaa, type CaaLookup } from "./acme-caa.js";
import { readPrivateJson, savePrivateJson } from "./google-credentials.js";
import { gatewayCredentialOptions } from "./gateway-secret-storage.js";
import { isJoinedPrivateFileError } from "./private-file-errors.js";
import type {
  CertificateIncident,
  CertificateMonitorOptions,
  CertificateMonitorStatus,
  CertificateIssuanceMonitor,
} from "./certificate-monitor.js";
import type { startCertificateMonitorPoller } from "./certificate-monitor-poller.js";

export type GatewayCertificateMonitorStatus = Omit<
  CertificateMonitorStatus,
  "hostname" | "state" | "lastError"
> & {
  enabled: boolean;
  hostname?: string;
  state: CertificateMonitorStatus["state"] | "disabled";
  lastError?: CertificateMonitorStatus["lastError"] | "ct-configuration-invalid";
};
const caaSeenSchema = z
  .object({ version: z.literal(1), hostname: z.string(), accountUri: z.string() })
  .strict();
type Monitor = Pick<CertificateIssuanceMonitor, "check" | "status">;
export interface GatewayCertificateMonitorOptions {
  env: NodeJS.ProcessEnv;
  configDir: string;
  identity(): { publicOrigin?: string; spkiFingerprint?: string } | undefined;
  /**
   * Every incident the journal holds when the monitor opens, then each new one before it is
   * recorded. Called again for incidents it was already told about, so it must be idempotent.
   */
  onIncident?(incidents: CertificateIncident[]): Promise<void>;
  create?: (options: Omit<CertificateMonitorOptions, "provider">) => Promise<Monitor>;
  now?: () => number;
  /**
   * The ACME account the name's CAA record binds, once the gateway published it. Checked at the
   * monitor's interval; anything else at the name is drift.
   */
  caa?(): Promise<{ hostname: string; accountUri: string } | undefined>;
  /** Called with a digest of what DNS showed, the same digest for the same records. */
  onCaaDrift?(digest: string): Promise<void>;
  caaLookup?: CaaLookup;
}

/** An https base path from the environment, so relative API paths resolve below it. */
function baseUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error();
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

/**
 * Gateway-owned observer. Status polling can initialize it after setup. It has no relay
 * dependency; what an incident changes is decided by `onIncident`.
 */
export class GatewayCertificateMonitor {
  private readonly cleanup = new OwnedCleanupLifecycle();
  private readonly enabled: boolean;
  private readonly now: () => number;
  private poller: NonNullable<ReturnType<typeof startCertificateMonitorPoller>> | undefined;
  private initializing: Promise<void> | undefined;
  private closed = false;
  private retryAt = 0;
  private failure: GatewayCertificateMonitorStatus["lastError"] | undefined;
  private hostname: string | undefined;
  private caaTimer: ReturnType<typeof setInterval> | undefined;
  constructor(private readonly options: GatewayCertificateMonitorOptions) {
    // Automatic enrollment relies on this to spot a substituted certificate, so opting out is explicit.
    this.enabled = options.env.OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED !== "0";
    this.now = options.now ?? Date.now;
  }
  start(): void {
    if (!this.enabled || this.closed || this.cleanup.uncertain) return;
    if (this.options.caa && !this.caaTimer) {
      const configured = Number(
        this.options.env.OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_INTERVAL_MS,
      );
      this.caaTimer = setInterval(
        () => void this.checkCaa().catch(() => {}),
        configured >= 60_000 && configured <= 86_400_000 ? configured : 900_000,
      );
      this.caaTimer.unref();
    }
    if (this.initializing || this.now() < this.retryAt) return;
    if (this.poller) {
      try {
        const identity = this.options.identity();
        this.failure = undefined;
        if (identity?.spkiFingerprint !== undefined && this.poller.status().state === "pending")
          void this.poller.check().catch((error: unknown) => {
            this.cleanup.observe(error);
            this.failure = "ct-provider-unavailable";
          });
      } catch {
        this.failure = "ct-configuration-invalid";
      }
      return;
    }
    let hostname: string,
      interval: number | undefined,
      providerUrl: string | undefined,
      fallbackUrl: string | undefined;
    try {
      const identity = this.options.identity();
      if (!identity?.publicOrigin || identity.spkiFingerprint === undefined) return;
      hostname = bindingOrigin(identity.publicOrigin).hostname;
      if (!/^[a-f0-9]{64}$/.test(identity.spkiFingerprint)) throw new Error();
      const configured = this.options.env.OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_INTERVAL_MS;
      if (configured !== undefined) {
        interval = Number(configured);
        if (
          !/^\d+$/.test(configured) ||
          !Number.isSafeInteger(interval) ||
          interval < 60000 ||
          interval > 86400000
        )
          throw new Error();
      }
      providerUrl = baseUrl(this.options.env.OMNESIS_CLOUD_RELAY_CERTSPOTTER_URL);
      fallbackUrl = baseUrl(this.options.env.OMNESIS_CLOUD_RELAY_CRTSH_URL);
    } catch {
      this.failure = "ct-configuration-invalid";
      this.retryAt = this.now() + 60000;
      return;
    }
    this.hostname = hostname;
    const expectedSpkiFingerprint = () => {
      try {
        const current = this.options.identity();
        return current?.publicOrigin && bindingOrigin(current.publicOrigin).hostname === hostname
          ? current.spkiFingerprint
          : undefined;
      } catch {
        return undefined;
      }
    };
    this.initializing = this.cleanup
      .run(async () => {
        const { startCertificateMonitorPoller } = await import("./certificate-monitor-poller.js");
        this.cleanup.assertAdmitting();
        const input = {
          hostname,
          expectedSpkiFingerprint,
          journalFile: join(this.options.configDir, "cloud-relay/certificate-incidents.json"),
          ...(this.options.onIncident ? { onIncident: this.options.onIncident } : {}),
        };
        let monitor: Monitor;
        if (this.options.create) monitor = await this.options.create(input);
        else {
          const [{ CertificateIssuanceMonitor }, { CertSpotterProvider }, { CrtShProvider }] =
            await Promise.all([
              import("./certificate-monitor.js"),
              import("./certificate-monitor-certspotter.js"),
              import("./certificate-monitor-crtsh.js"),
            ]);
          this.cleanup.assertAdmitting();
          monitor = await CertificateIssuanceMonitor.open({
            ...input,
            provider: new CertSpotterProvider({
              apiKeyFile: this.options.env.OMNESIS_CLOUD_RELAY_CERTSPOTTER_API_KEY_FILE,
              ...(providerUrl ? { baseUrl: providerUrl } : {}),
            }),
            // A Cert Spotter stand-in gets a crt.sh one only if named too.
            ...(providerUrl === undefined || fallbackUrl !== undefined
              ? { fallback: new CrtShProvider(fallbackUrl ? { baseUrl: fallbackUrl } : {}) }
              : {}),
          });
        }
        if (this.closed) return;
        // Incidents recorded before a restart, or before a version that acted on them, count too.
        const recorded = monitor.status().incidents;
        if (recorded.length) await this.options.onIncident?.(recorded);
        if (this.closed || this.cleanup.uncertain) return;
        this.poller = startCertificateMonitorPoller({ monitor, intervalMs: interval });
        this.failure = undefined;
      })
      .catch((error: unknown) => {
        this.cleanup.observe(error);
        this.failure = "ct-provider-unavailable";
        if (!this.cleanup.uncertain) this.retryAt = this.now() + 60000;
      })
      .finally(() => {
        this.initializing = undefined;
      });
  }
  /**
   * Whether the name's CAA record still binds the gateway's own account. A record rewritten to
   * name another account is drift. A missing record is drift only once this gateway has seen the
   * record bind its account: until then a resolver may still serve the "no such record" answer
   * it cached before the record was published (for as long as the zone's negative TTL, half an
   * hour on common providers), or may not serve CAA records at all, and neither is evidence that
   * anyone removed it. A lookup DNS couldn't answer is never drift.
   */
  async checkCaa(): Promise<void> {
    if (!this.enabled || this.closed || this.cleanup.uncertain) return;
    try {
      await this.cleanup.run(async () => {
        const expected = await this.options.caa?.();
        this.cleanup.assertAdmitting();
        if (!expected) return;
        const issue = await (this.options.caaLookup ?? lookupCaa)(
          expected.hostname,
          AbortSignal.timeout(15_000),
        );
        this.cleanup.assertAdmitting();
        if (issue === undefined) return;
        const binding = caaBinding(issue, expected.accountUri);
        if (binding === "bound") {
          await this.recordCaaSeen(expected);
          return;
        }
        if (binding === "unbound" && !(await this.caaSeen(expected))) return;
        this.cleanup.assertAdmitting();
        await this.options.onCaaDrift?.(caaObservationDigest(expected.hostname, issue));
        this.cleanup.assertAdmitting();
      });
    } catch (error) {
      this.cleanup.observe(error);
      if (this.cleanup.uncertain) throw error;
      // Ordinary lookup failures are checked again at the next interval.
    }
  }

  private get caaSeenFile(): string {
    return join(this.options.configDir, "cloud-relay/caa-observed.json");
  }
  /** Whether this gateway has seen the name's CAA record bind this account. */
  private async caaSeen(expected: { hostname: string; accountUri: string }): Promise<boolean> {
    let value: unknown;
    try {
      value = await readPrivateJson(
        this.caaSeenFile,
        gatewayCredentialOptions(this.options.configDir, this.options.env),
      );
    } catch (error) {
      if (isJoinedPrivateFileError(error, "ENOENT")) return false;
      throw error;
    }
    const seen = caaSeenSchema.safeParse(value);
    return (
      seen.success &&
      seen.data.hostname === expected.hostname &&
      seen.data.accountUri === expected.accountUri
    );
  }
  private async recordCaaSeen(expected: { hostname: string; accountUri: string }): Promise<void> {
    if (await this.caaSeen(expected)) return;
    this.cleanup.assertAdmitting();
    await savePrivateJson(
      this.caaSeenFile,
      { version: 1, hostname: expected.hostname, accountUri: expected.accountUri },
      gatewayCredentialOptions(this.options.configDir, this.options.env),
    );
  }

  status(): GatewayCertificateMonitorStatus {
    this.start();
    if (!this.enabled || this.closed)
      return { enabled: this.enabled, provider: "certspotter", state: "disabled", incidents: [] };
    return this.poller
      ? {
          enabled: true,
          ...this.poller.status(),
          ...(this.failure ? { state: "unavailable" as const, lastError: this.failure } : {}),
        }
      : {
          enabled: true,
          provider: "certspotter",
          hostname: this.hostname,
          state: this.failure ? "unavailable" : "pending",
          lastError: this.failure,
          incidents: [],
        };
  }
  cleanupFailure(): unknown | undefined {
    return cleanupReceipt(this.cleanup.receipt(), this.poller?.cleanupFailure());
  }
  close(): Promise<void> {
    this.closed = true;
    clearInterval(this.caaTimer);
    return this.cleanup.close(async () => {
      await this.poller?.stop();
      this.poller = undefined;
    });
  }
}
