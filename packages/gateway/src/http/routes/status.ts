// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { statSync } from "node:fs";
import {
  DEFAULT_CONFIG_DIR,
  SOURCE_CONTRACT_WIRE_RANGE,
  cleanupConfigSecretMaterialization,
  createLogger,
  devModeEnabled,
  experimentalVisible,
  experimentalEnabled,
  materializeConfigSecrets,
  CAPABILITY_ROLES,
  type AssignmentValue,
  type CapabilityRole,
  type ConfigHealth,
  type ModelHealth,
  type ConfigSecretMaterialization,
} from "@omnesis/core";
import { applyMergePatch, describeConfigSchema, type OmnesisConfig } from "@omnesis/config";
import { resolveViewingTtlMs } from "../../agent/conversation-read-state-service.js";
import { type LatestActivity } from "../../db.js";
import {
  getIndexedDocumentCount,
  getChunkCount,
  getWatermark,
  getIndexGenerationStatus,
} from "../../indexer/db.js";
import {
  configMaxAgeResolver,
  indexableCountsBySource,
} from "../../indexer/indexable-documents.js";
import { readScanProgressView } from "../../indexer/scan-progress.js";
import { resolveSearchSettings } from "../../search/search-config.js";
import { scope } from "../scope.js";
import { readTestInstance } from "../services/test-instance.js";
import { telemetryStatus } from "../services/telemetry.js";
import { GATEWAY_VERSION } from "../../version.js";
import { GATEWAY_COMPAT } from "../../compat.js";
import { BadRequestError, ValidationError, configChangeRefused } from "../errors.js";
import { inactiveDictationStatus, type DictationFeatureStatus } from "../../dictation/index.js";
import type { ReleaseCheckSnapshot } from "@omnesis/core/release-check";
import type { DiskUsageSnapshot } from "@omnesis/core/doctor";
import type { BriefsFeatureStatus } from "../../brain/index.js";
import type { NoteAgentStatus } from "../../brain/note-agent/runner.js";
import type { ImageCaptionService } from "../../image-captions/service.js";
import type { ImageSearchService } from "../../image-search/service.js";
import type { DeviceService } from "../services/DeviceService.js";
import type { ConfigStore } from "../../config-store.js";
import type { StatusCache } from "../services/StatusCache.js";
import type { RouteApp } from "./types.js";
import type Database from "better-sqlite3";
import type { LabFlags } from "../../lab/store.js";
import type { ManagedInstallationService } from "../services/ManagedInstallationService.js";

type Db = Database.Database;

const log = createLogger("gateway:http").child("routes:status");

export interface StatusRoutesDeps {
  /** What a managing program owns; `/status` names it so clients can mark its controls. */
  managedInstallation?: Pick<ManagedInstallationService, "status">;
  storageProtection?: import("../../storage-protection.js").GatewayStorageProtection;
  /** Whether this installation has the gateway's own Tailscale device (its helper program). */
  tailscaleEmbed?: boolean;
  getLabStatus?: () => LabFlags;
  db: Db;
  dbPath?: string;
  config?: OmnesisConfig;
  configStore?: ConfigStore;
  configDir?: string;
  indexDb?: Db;
  statusCache: StatusCache;
  deviceService: DeviceService;
  /**
   * Inference config-health getter — degraded (typo'd / dangling) role
   * assignments. When omitted (e.g. a test gateway with no inference
   * registry), `/status` reports a healthy `configHealth`.
   */
  getConfigHealth?: () => ConfigHealth;
  getModelHealth?: () => ModelHealth;
  /** Last successful install-aware release check, or null before one succeeds. */
  getReleaseCheck?: () => ReleaseCheckSnapshot | null;
  /** Encrypting legacy prose and history at rest; absent where it is not required. */
  getContentProtection?: () => import("../../content-protection.js").ContentProtectionStatus;
  /**
   * Briefs feature-gate getter (experimental). When omitted (e.g. a test
   * gateway with no inference registry), `/status` advertises the feature
   * as visible-per-experimental-mode but with no model assigned — i.e.
   * inactive.
   */
  getBriefsStatus?: () => BriefsFeatureStatus;
  /** Effective compiler model, including its interactive Agent fallback. */
  getWatchCompilerStatus?: () => { modelAssigned: boolean };
  /** Decision routing for phone controls and shortcuts, independent of Watch. */
  getCaptureStatus?: () => { supported: boolean; enabled: boolean; active: boolean };
  getWatchCaptureStatus?: () => { supported: boolean; enabled: boolean; active: boolean };
  /**
   * Gateway dictation gate. When omitted, `/status` advertises
   * the feature inactive, so clients keep on-device dictation.
   */
  getDictationStatus?: () => DictationFeatureStatus;
  /** Whether a Tell Omnesis note runs an agent turn that can change tasks, and why not. */
  getNoteAgentStatus?: () => NoteAgentStatus;
  /** Image search; `/status` carries its state only while Image Understanding is on. */
  imageSearch?: Pick<ImageSearchService, "status">;
  /** Image descriptions; carried the same way. */
  imageCaptions?: Pick<ImageCaptionService, "status">;
  /** Whether the owner has had any source save previews of its attachments. */
  keepsAttachmentPreviews?: () => boolean;
  /** Corpus vocabulary is independent of whether the gateway transcribes audio. */
  getTranscriptionVocabularyEnabled?: () => boolean;
  /**
   * Whether a capability assignment may be written, with the reason when it
   * may not. Runs before a `PATCH /admin/config` that sets one, so an
   * assignment the gateway can already tell will not work (a transcriber on a
   * backend with no transcription endpoint) is refused with that reason
   * instead of accepted and left to fail in a log line.
   */
  vetAssignment?: (
    role: CapabilityRole,
    value: AssignmentValue,
    /** The whole config write, so a check can tell what else it changes. */
    body: unknown,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * The gateway's whole on-disk footprint, by store. When omitted, `/status`
   * reports `diskUsage: null` and clients fall back to `dbSizeBytes`.
   */
  getDiskUsage?: () => DiskUsageSnapshot | null;
  getStoragePressure?: () => import("../../storage/pressure.js").StoragePressureSnapshot | null;
}

/**
 * Wire features every gateway of this version serves, advertised on both
 * `/health` and `/status` so a client shows an action only where it works.
 * `taskConversations`: `POST /tasks/:id/conversation` ("Chat about this").
 * `taskNoteCapture`: text and voice captures accept their originating task ID.
 * `deviceKeyBinding`: `POST /devices/key/challenge` and `/devices/key/bind`,
 * which a paired app calls only when this is advertised.
 * `phoneWebCapture`: a phone may capture web pages into the gateway-hosted web
 * source with a token for its own device that writes web pages only. The
 * gateway keeps that token to its one scope and refuses a resync of a source it
 * hosts, which no capturing client can replay. An app asks for the token only
 * when this is advertised.
 * `appStepUp`: an app refused with 428 `STEP_UP_REQUIRED` can confirm the request with the
 * owner's passkey on the gateway's own page (`POST /admin/step-up/page`, see step-up-page.ts).
 * An app offers that confirmation only when this is advertised.
 * `accessLevelEditing`: a paired phone may create and change access levels
 * (`POST /admin/access/levels`, `PATCH` and `DELETE /admin/access/levels/:id`).
 * `ownerActions`: a paired phone may take the owner decisions a portal session
 * takes: privacy policies, a connection's or device's access level,
 * disconnecting an app, connection and watch hooks, host agents, browser note
 * and find approvals, and updating the gateway's own host.
 * `sourceSettings`: `GET`/`PATCH /admin/sources/:id/settings`, one source's
 * settings with what changing each does, and `settings` on
 * `POST /admin/sources/add`. A client offers a source's settings only when this
 * is advertised.
 * `documentItems`: `GET /documents/:id` carries `items` (the separately
 * authored pieces of the body, each with its range, time, author and parent)
 * and `continuation` (the other parts of a split document) on a document that
 * has them. `POST /documents/with-cursor` stores both, and accepts a page sent
 * in slices: a slice without a `cursor` (and with `hasMore`) writes only its
 * documents, so a page whose parts outgrow one request commits with its last
 * slice.
 * `modelPending`: `GET /admin/models/pending`, the work waiting for each model
 * that enriches the library. An app asks for it only when this is advertised.
 */
const GENERAL_CAPABILITIES = {
  taskConversations: { min: 1, max: 1 },
  taskNoteCapture: { min: 1, max: 1 },
  phoneWebCapture: { min: 1, max: 1 },
  deviceKeyBinding: { min: 1, max: 1 },
  appStepUp: { min: 1, max: 1 },
  accessLevelEditing: { min: 1, max: 1 },
  ownerActions: { min: 1, max: 1 },
  sourceSettings: { min: 1, max: 1 },
  documentItems: { min: 1, max: 1 },
  modelPending: { min: 1, max: 1 },
} as const;

/**
 * The general capabilities plus the experimental wire features an
 * authenticated app decides about. `recordings`: the chunked
 * conversation-recording routes, served once Recordings is on in Omnesis Lab
 * and a transcriber is wired. `attachmentPreviews`: some source keeps previews
 * of its attachments, so documents have pictures to show whether or not Image
 * Understanding is on. The watch capabilities, once Watches is on.
 */
function appCapabilities(
  transcriberWired: boolean,
  lab: LabFlags,
  attachmentPreviews = false,
): Record<string, { min: number; max: number }> {
  return {
    ...GENERAL_CAPABILITIES,
    ...(attachmentPreviews ? { attachmentPreviews: { min: 1, max: 1 } } : {}),
    ...(lab.recordings && transcriberWired ? { recordings: { min: 1, max: 1 } } : {}),
    // The owner's pause and resume (`POST /admin/watch/watches/:id/pause|resume`),
    // `X-Omnesis-App-Step-Up` on watch approvals, and deciding an agent's
    // change of a watch's instructions with an app's admin token
    // (`POST /admin/watch/watches/:id/instructions/decide`), and a connected
    // app's request read on its watch page while it compiles, with the
    // compile's transcript live (`GET /admin/watch/watches/:id/compile[/events]`),
    // and confirming or removing a Claude task an agent supplied with an app's
    // admin token (`POST /admin/watch/watches/:id/hook/confirm`,
    // `DELETE /admin/watch/watches/:id/hook`).
    ...(lab.watches
      ? {
          watchOwnerPause: { min: 1, max: 1 },
          watchApprovalStepUp: { min: 1, max: 1 },
          watchInstructionsDecide: { min: 1, max: 1 },
          watchCompileTranscript: { min: 1, max: 1 },
          watchTaskConfirm: { min: 1, max: 1 },
        }
      : {}),
  };
}

/**
 * Health/config/status/db-size routes. Mirrors the original blocks at
 * server.ts:702-1161 and 1275-1283 (excluding the Portal block in between).
 */
export function mountStatusRoutes(app: RouteApp, deps: StatusRoutesDeps): void {
  const {
    db,
    dbPath,
    config,
    configStore,
    configDir = DEFAULT_CONFIG_DIR,
    indexDb,
    statusCache,
    deviceService,
    getConfigHealth,
    getReleaseCheck,
    getBriefsStatus,
    getDictationStatus,
    getNoteAgentStatus,
    getTranscriptionVocabularyEnabled,
    getDiskUsage,
    vetAssignment,
  } = deps;
  const labStatus = (): LabFlags =>
    deps.getLabStatus?.() ?? {
      brain: false,
      tasks: false,
      watches: false,
      recordings: false,
      realtimeCalling: false,
      imageUnderstanding: false,
    };

  /**
   * Refuse a config write whose capability assignments include one the
   * gateway can tell will not work. Only assignments the body sets are vetted,
   * each against the backends loaded now.
   */
  const vetAssignments = async (body: unknown): Promise<void> => {
    if (!vetAssignment) return;
    const assignments = (body as { inference?: { assignments?: unknown } } | null)?.inference
      ?.assignments;
    if (!assignments || typeof assignments !== "object") return;
    for (const [role, value] of Object.entries(assignments as Record<string, unknown>)) {
      if (!CAPABILITY_ROLES.includes(role as CapabilityRole)) continue;
      if (value !== null && typeof value !== "string") continue;
      const verdict = await vetAssignment(role as CapabilityRole, value, body);
      if (!verdict.ok) {
        throw new ValidationError(verdict.reason, [
          { path: `/inference/assignments/${role}`, message: verdict.reason },
        ]);
      }
    }
  };
  // Health check + version. Public so liveness probes and clients can
  // reconcile versions without a token (the CLI's `--version` compares
  // itself against this). The `compat` subset lets a client check the wire
  // protocols and main-DB schema head without a token; the full manifest is
  // at /admin/compat. `experimental` lets a not-yet-paired external agent
  // verify that its integration is enabled before redeeming a one-time code;
  // authenticated clients continue to receive the same flag on `/status`.
  // Additive — existing consumers read only `status` + `version`.
  //
  // `capabilities` names the optional halves of a feature a client must decide
  // about before it builds anything. `subscriptions` is the one an external
  // agent harness needs: `omnesis connect` reads it to decide whether to write
  // the Watch-management tools into the generated skill, and the installed
  // plugin reads it to decide whether to register them. It is public for the
  // same reason `experimental` is — a harness asks before it holds a token.
  app.get("/health", scope.public(), (c) => {
    return c.json({
      status: "ok",
      version: GATEWAY_VERSION,
      experimental: experimentalVisible(),
      ...(deps.tailscaleEmbed ? { tailscaleEmbed: true } : {}),
      capabilities: {
        sourceContract: SOURCE_CONTRACT_WIRE_RANGE,
        // Devices may report how current they leave a source on its own route.
        sourceFrontiers: { min: 1, max: 1 },
        ...appCapabilities(getDictationStatus !== undefined, labStatus()),
        ...(experimentalEnabled()
          ? {
              browserFeatures: { min: 1, max: 1 },
              browserNotes: { min: 1, max: 1 },
              browserFind: { min: 1, max: 2 },
              browserFindSuggest: { min: 1, max: 1 },
              browserFindMode: { min: 1, max: 1 },
              browserNotesEdit: { min: 1, max: 1 },
            }
          : {}),
        // Watch management and Watch-reaction delivery sit on the Watch
        // runtime, which is still experimental. The rest of the agent
        // integration — transcript ingestion and Answer through /mcp — is
        // generally available, so this is the seam that keeps a default
        // gateway's integration honest instead of half-installed.
        subscriptions: labStatus().watches,
      },
      compat: {
        schema: GATEWAY_COMPAT.stores.mainDb.version,
        schemaHead: GATEWAY_COMPAT.stores.mainDb.migrations?.head ?? null,
        ws: GATEWAY_COMPAT.protocols.ws,
        pairing: GATEWAY_COMPAT.protocols.pairing,
        watchPrivacyPolicy: 1,
      },
    });
  });

  // Full compatibility manifest — what product version this is, how each
  // persisted store is versioned and recovered, and which wire protocols it
  // speaks. Admin-scoped: it is an operational/diagnostic surface, the
  // machine-readable companion to the "Versioning and compatibility" docs.
  app.get("/admin/compat", scope.admin(), (c) => {
    return c.json(GATEWAY_COMPAT);
  });

  // Identity of the calling token. Read-scoped so any token can call it —
  // lets `omnesis whoami` show users + agents which scopes their token has
  // before they try a command. Returns the tokenId (UUID), the deviceId, the
  // device name (when known), and the scope list. A portal cookie session
  // carries a null deviceId on the auth context (the hot path in server.ts
  // doesn't resolve it), so fall back to the session token's device — this is
  // what lets the portal pin its "This device" card.
  app.get("/whoami", scope.read(), (c) => {
    // Whether the library is encrypted at rest travels with the caller's
    // identity: a device that opted into requiring it reads here why its other
    // requests are refused, and nobody without a token learns it.
    return c.json({
      ...deviceService.resolveWhoAmI(c.get("auth")),
      ...(deps.storageProtection ? { storageProtection: deps.storageProtection } : {}),
    });
  });

  // Read-only config view (writes live at /admin/config).
  //
  // `config` is the operator's OVERRIDES — what `omnesis.json` actually says,
  // so an untouched knob is simply absent. `resolvedSearch` is what the search
  // pipeline runs with once those overrides are layered onto the defaults
  // (`resolveSearchSettings`, the same call `pipeline.ts` makes). A caller
  // recording the settings behind a measurement — a bench snapshot — needs the
  // resolved values: overrides alone read identically across two versions
  // whose defaults differ.
  app.get("/config", scope.read(), (c) => {
    if (!configStore) {
      return c.json({
        config: { dataRetention: config?.dataRetention ?? {} },
        version: 0,
        resolvedSearch: resolveSearchSettings(config?.search),
      });
    }
    const stored = configStore.get();
    return c.json({
      config: stored,
      version: configStore.getStatus().version,
      resolvedSearch: resolveSearchSettings(stored.search),
    });
  });

  // /admin/config read/write (admin scope) — only mounted when a configStore
  // is wired in. Mirrors the conditional block at server.ts:739-793.
  if (configStore) {
    const store = configStore;

    app.get("/admin/telemetry", scope.admin(), (c) => c.json(telemetryStatus(store.get())));

    app.get("/admin/config", scope.admin(), (c) => {
      return c.json({
        config: store.get(),
        version: store.getStatus().version,
      });
    });

    app.get("/admin/config/raw", scope.admin(), (c) => {
      return new Response(store.getRaw(), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    });

    app.get("/admin/config/status", scope.admin(), (c) => {
      return c.json(store.getStatus());
    });

    app.get("/admin/config/events", scope.admin(), (c) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          let closed = false;
          let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

          const send = (data: unknown): void => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
            } catch {
              teardown();
            }
          };

          const heartbeat = (): void => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(": hb\n\n"));
            } catch {
              teardown();
            }
          };

          const unsubscribe = store.onChange((_before, _after, changedPaths) => {
            send({ changedPaths, version: store.getStatus().version });
          });

          const teardown = (): void => {
            if (closed) return;
            closed = true;
            unsubscribe();
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          };

          heartbeat();
          heartbeatTimer = setInterval(heartbeat, 30_000);

          const signal = c.req.raw.signal;
          if (signal?.aborted) teardown();
          else signal?.addEventListener("abort", teardown, { once: true });
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    });

    // Schema descriptor that drives the portal's structured config form. The
    // form is *generated* from this tree (see `@omnesis/config` describe), so
    // every knob in `omnesisConfigSchema` surfaces automatically — minus the
    // subtrees declared as owned by another portal page. Schema-derived, so
    // each of its two forms, with and without what Image Understanding adds,
    // is computed once. Mounted with the rest of `/admin/config*` so
    // the family appears or 404s as a unit — the form is only useful when a
    // store backs the PUT/PATCH it drives.
    const configSchemaDescriptor = describeConfigSchema();
    const withImageUnderstanding = describeConfigSchema({ imageUnderstanding: true });
    app.get("/admin/config/schema", scope.admin(), (c) => {
      return c.json(
        labStatus().imageUnderstanding ? withImageUnderstanding : configSchemaDescriptor,
      );
    });

    app.put("/admin/config", scope.admin(), async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new BadRequestError("Invalid JSON body");
      }
      let materialized: ConfigSecretMaterialization | null = null;
      const res = await putConfigWithSecretCleanup(
        () =>
          store.update((current) => {
            materialized = materializeConfigSecrets(body, current, configDir, "put");
            return materialized.body;
          }),
        () => materialized,
        configDir,
      );
      if (!res.ok) throw configChangeRefused(res);
      return c.json({
        ok: true,
        version: res.version,
        changedPaths: res.changedPaths,
        config: res.config,
      });
    });

    app.patch("/admin/config", scope.admin(), async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new BadRequestError("Invalid JSON body");
      }
      await vetAssignments(body);
      let materialized: ConfigSecretMaterialization | null = null;
      const res = await putConfigWithSecretCleanup(
        () =>
          store.update((current) => {
            materialized = materializeConfigSecrets(body, current, configDir, "patch");
            return applyMergePatch(current, materialized.body);
          }),
        () => materialized,
        configDir,
      );
      if (!res.ok) throw configChangeRefused(res);
      return c.json({
        ok: true,
        version: res.version,
        changedPaths: res.changedPaths,
        config: res.config,
      });
    });
  }

  // Gateway status endpoint — high-frequency poll target. Most heavy reads
  // are served from the StatusCache (refreshed every 2s); a few (source_stats
  // SELECTs) run inline.
  app.get("/status", scope.read(), async (c) => {
    const tStart = Date.now();
    const tSegments: Record<string, number> = {};
    const seg = <T>(name: string, fn: () => T): T => {
      const s = Date.now();
      const r = fn();
      tSegments[name] = Date.now() - s;
      return r;
    };

    let sourceRows = seg("sourceStats", () =>
      db
        .prepare<[], { source_id: string; count: number; totalUnits: number | null }>(
          "SELECT source_id, doc_count AS count, total_units AS totalUnits FROM source_stats",
        )
        .all(),
    );
    if (sourceRows.length === 0) {
      sourceRows = seg("sourceStatsFallback", () =>
        db
          .prepare<[], { source_id: string; count: number; totalUnits: number | null }>(
            `SELECT source_id,
                  COUNT(*) as count,
                  SUM(COALESCE(
                    json_extract(metadata, '$.extra.unitCount'),
                    json_extract(metadata, '$.extra.messageCount')
                  )) as totalUnits
           FROM documents GROUP BY source_id`,
          )
          .all(),
      );
    }
    const bySource: Record<string, number> = {};
    const unitCountBySource: Record<string, number | null> = {};
    let total = 0;
    for (const row of sourceRows) {
      bySource[row.source_id] = row.count;
      unitCountBySource[row.source_id] = row.totalUnits;
      total += row.count;
    }

    const analyticsCountByType = statusCache.analyticsByType;
    tSegments["analyticsCatalog"] = 0;

    let index: Record<string, unknown> = { enabled: false };
    if (indexDb) {
      const totalIndexed = seg("idx.totalIndexed", () => getIndexedDocumentCount(indexDb));
      const totalChunks = seg("idx.totalChunks", () => getChunkCount(indexDb));
      const watermark = seg("idx.watermark", () => getWatermark(indexDb, "last_updated_at"));
      // Active + building generations as first-class fields, so a
      // graceful embedder swap surfaces as an upgrade-in-flight rather than the
      // existing index regressing. Computed in the gateway; clients render the
      // neutral payload with no inference.
      const indexVersions = seg("idx.versions", () => getIndexGenerationStatus(indexDb));
      // The catch-up an operator watches: documents the indexer is expected to
      // index but has no row for, and the scan in progress with its position,
      // rate and pace. Documents a source keeps from before its retention
      // cutoff are skipped by the indexer, so they are not backlog; how many
      // there are is a cached figure (`excludedCountsBySource`), not a count
      // of the corpus on every poll.
      const scan = seg("idx.scan", () => readScanProgressView(indexDb));
      const liveConfig = configStore?.get() ?? config ?? {};
      const indexable = seg("idx.indexable", () =>
        Object.values(
          indexableCountsBySource(db, bySource, configMaxAgeResolver(liveConfig)),
        ).reduce((a, b) => a + b, 0),
      );
      const backlog = Math.max(0, indexable - totalIndexed);
      index = { enabled: true, totalIndexed, totalChunks, watermark, indexVersions, backlog, scan };
    }

    let dbSizeBytes: number | null = null;
    if (dbPath) {
      try {
        dbSizeBytes = seg("dbSize", () => statSync(dbPath).size);
      } catch {
        /* ignore */
      }
    }

    const latestActivityBySource: Record<string, LatestActivity> = {
      ...statusCache.latestActivity,
    };
    for (const src of statusCache.listSources) {
      if (latestActivityBySource[src.id]) continue;
      const analytics =
        statusCache.latestAnalyticsActivity[src.id] ??
        statusCache.latestAnalyticsActivity[src.type];
      if (!analytics) continue;
      latestActivityBySource[src.id] = {
        kind: "analytics",
        latestActivityAt: analytics.latestActivityAt,
        tableName: analytics.tableName,
        tableDisplayName: analytics.tableDisplayName,
      };
    }
    tSegments["latestActivity"] = 0;

    const tookMs = Date.now() - tStart;
    if (tookMs > 2000) {
      const breakdown = Object.entries(tSegments)
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${v}ms`)
        .join(" ");
      log.warn(`slow /status in ${tookMs}ms — ${breakdown}`);
    }

    // Config-health: degraded (typo'd / dangling) inference role assignments.
    // A healthy default when no registry is wired keeps the field's shape
    // stable for clients regardless of how the gateway was constructed.
    const configHealth: ConfigHealth = getConfigHealth
      ? getConfigHealth()
      : { degradedRoles: [], lastConfigError: null };

    const lab = labStatus();
    const brainGate = getBriefsStatus
      ? getBriefsStatus()
      : {
          visible: lab.brain,
          enabled: false,
          modelAssigned: false,
          active: false,
        };
    const noteAgent: NoteAgentStatus = getNoteAgentStatus?.() ?? {
      enabled: false,
      modelAssigned: false,
      active: false,
    };
    return c.json({
      documents: { total, bySource, unitCountBySource },
      analyticsCountByType,
      latestActivityBySource,
      index,
      // The main database file alone, kept for clients that predate
      // `diskUsage`, which is the whole footprint with its breakdown.
      dbSizeBytes,
      diskUsage: getDiskUsage?.() ?? null,
      storagePressure: deps.getStoragePressure?.() ?? null,
      uptime: Math.floor(process.uptime()),
      configHealth,
      modelHealth: deps.getModelHealth?.() ?? { warnings: [] },
      release: getReleaseCheck?.() ?? null,
      ...contentProtectionStatus(deps.getContentProtection),
      testInstance: readTestInstance(),
      // Presentation only: suppress setup and release cards during demonstrations.
      demo: process.env.OMNESIS_DEMO === "1",
      // Gateway-wide experimental mode. Clients (portal / iOS / Android / CLI)
      // read this to decide whether to surface experimental features —
      // experimental sources, Watches, Briefs, and other gated tools. Off by default.
      experimental: experimentalVisible(),
      ...(deps.tailscaleEmbed ? { tailscaleEmbed: true } : {}),
      // Present only when a program manages this installation: who, and what it owns, so a
      // client marks exactly the controls whose changes the gateway would refuse.
      ...managedStatus(deps.managedInstallation),
      // Gateway-wide developer mode (OMNESIS_DEV_MODE). Separate from
      // experimental. Clients read this to reveal the "developer annotations"
      // capture affordance (portal ⚑ button, mobile shake-to-annotate). Off by
      // default, so the channel stays hidden even with experimental on.
      developer: devModeEnabled(),
      // The Omnesis Brain feature gate (experimental): whether its surfaces may
      // show, whether the operator switched it on, whether a background-agent
      // model is assigned, and whether the engine is active — so a client never
      // renders a dead screen, and only flags a missing model on an install
      // that asked for the feature. Inactive unless the composition root wires
      // the gate in.
      brain: brainGate,
      ...(lab.watches
        ? { watchCompiler: deps.getWatchCompilerStatus?.() ?? { modelAssigned: false } }
        : {}),
      // Apps that predate the Morning brief open a Briefs screen when this
      // reads enabled or active; that screen's routes are gone, so it always reads off.
      briefs: { ...brainGate, enabled: false, visible: false, active: false },
      // External phone capture and Watch complication routing are independent.
      capture: deps.getCaptureStatus?.() ?? {
        supported: false,
        enabled: false,
        active: false,
      },
      watchCapture: deps.getWatchCaptureStatus?.() ?? {
        supported: false,
        enabled: false,
        active: false,
      },
      // Tell Omnesis voice notes: whether the setting may show,
      // whether the operator switched it on, whether a runnable transcriber is
      // assigned, and whether the mobile apps should send a voice note's audio
      // to `POST /notes/voice`. A client that finds no field, or finds it
      // inactive, saves the phone's own transcript as a plain note.
      dictation: getDictationStatus?.() ?? inactiveDictationStatus(),
      // Tasks require their Lab opt-in; `noteAgent` says whether a Tell
      // Omnesis note is read by an agent that can add and change them.
      labAvailable: experimentalEnabled(),
      lab,
      tasks: { available: lab.tasks, noteAgent: noteAgent.active && lab.tasks },
      // The note agent's setting beside that verdict: whether the owner leaves
      // it on, and whether a background-agent model can run.
      noteAgent,
      // The optional wire features an authenticated client decides about,
      // the same entries `/health` names, and what an unauthenticated caller
      // is not told: whether the owner has a source save attachment previews.
      capabilities: appCapabilities(
        getDictationStatus !== undefined,
        lab,
        deps.keepsAttachmentPreviews?.() ?? false,
      ),
      // Presence tells a client this gateway keeps small copies of a phone's
      // pictures and can search them.
      ...(lab.imageUnderstanding && deps.imageSearch
        ? { imageSearch: deps.imageSearch.status() }
        : {}),
      ...(lab.imageUnderstanding && deps.imageCaptions
        ? { imageCaptions: deps.imageCaptions.status() }
        : {}),
      transcriptionVocabulary: getTranscriptionVocabularyEnabled?.() ?? false,
      // How long the gateway believes a client's "I am showing this
      // conversation" mark without a refresh. Clients pace their own refresh
      // off this rather than hardcoding a second number that has to stay
      // under it — a config change then propagates without a client release.
      conversationViewingTtlMs: resolveViewingTtlMs(configStore?.get() ?? config),
      // The owner's interface language for apps that have no choice of their
      // own; `auto` leaves each app on its device's language.
      locale: (configStore?.get() ?? config)?.locale ?? "auto",
    });
  });
}

function managedStatus(service: StatusRoutesDeps["managedInstallation"]) {
  const managed = service?.status();
  return managed ? { managed } : {};
}

async function putConfigWithSecretCleanup<T extends { ok: boolean; config?: OmnesisConfig }>(
  write: () => Promise<T>,
  materialized: () => ConfigSecretMaterialization | null,
  configDir: string,
): Promise<T> {
  try {
    const res = await write();
    cleanupConfigSecretMaterialization(materialized(), res.ok, configDir, res.config);
    return res;
  } catch (err) {
    cleanupConfigSecretMaterialization(materialized(), false, configDir);
    throw err;
  }
}

/**
 * /db-size GET — registered after the portal block in the original
 * (server.ts:1275-1284). Kept separate from mountStatusRoutes so the
 * portal block can sit between them, preserving registration order.
 */
export function mountDbSizeRoute(app: RouteApp, deps: { dbPath?: string }): void {
  const { dbPath } = deps;
  app.get("/db-size", scope.read(), (c) => {
    if (!dbPath) {
      return c.json({ sizeBytes: null });
    }
    try {
      return c.json({ sizeBytes: statSync(dbPath).size });
    } catch {
      return c.json({ sizeBytes: null });
    }
  });
}

/**
 * Present only on an installation whose secret files must be encrypted: how
 * far encrypting what older builds left in plaintext has got, and what it
 * could not protect.
 */
function contentProtectionStatus(get: StatusRoutesDeps["getContentProtection"]): {
  contentProtection?: import("../../content-protection.js").ContentProtectionStatus;
} {
  const status = get?.();
  return status && status.state !== "not-required" ? { contentProtection: status } : {};
}
