// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  AUTO_LOCAL_ROLES,
  createLogger,
  planLocalModel,
  type AutoLocalRole,
  type CatalogEntry,
  type HostResources,
} from "@omnesis/core";
import type { ProgressBroadcast } from "./manager.js";

const log = createLogger("gateway:models:local-setup");

/** What a kind of work's automatic private model is doing, as every client shows it. */
export type LocalModelSetupStatus =
  | { state: "downloading"; modelId: string; name: string; sizeBytes: number }
  | { state: "failed"; modelId: string; name: string; sizeBytes: number; reason: string }
  | { state: "unavailable"; reason: string };

export interface LocalModelSetupDeps {
  /** The saved assignment of a role: undefined when never set, null when the owner turned it off. */
  assignment(role: AutoLocalRole): string | null | undefined;
  /** Saves `value` for `role` only while the role is still unassigned; false when the owner chose first. */
  assignIfUnassigned(role: AutoLocalRole, value: string): Promise<boolean>;
  resources(): HostResources;
  catalog(): readonly CatalogEntry[];
  isInstalled(modelId: string): boolean;
  isDownloading(modelId: string): boolean;
  install(modelId: string): void;
  /** Built-in runtimes have no model download and use bare assignment ids. */
  nativeOcr(): Promise<"apple-vision" | "tesseract" | undefined>;
  /** Whether this installation can run a private model for the role at all. */
  runtimeAvailable?(role: AutoLocalRole): Promise<boolean>;
}

/**
 * Sets up a private model, sized to this computer, for each kind of work in
 * {@link AUTO_LOCAL_ROLES} that the owner has never assigned. A role the owner
 * turned off (null) or chose a model for is never touched, and nothing here
 * chooses a service outside the computer. Downloads run in the background and
 * resume from their partial file after a restart; the model is assigned once
 * its download completes, again only if the role is still unassigned.
 */
export class LocalModelSetup {
  private readonly statuses = new Map<AutoLocalRole, LocalModelSetupStatus>();
  private running: Promise<void> | null = null;

  constructor(private readonly deps: LocalModelSetupDeps) {}

  /** Model ids this computer is setting up, so their partial downloads are kept across a restart. */
  plannedModelIds(): Set<string> {
    const ids = new Set<string>();
    for (const role of AUTO_LOCAL_ROLES) {
      if (this.deps.assignment(role) !== undefined) continue;
      const plan = planLocalModel(role, this.deps.resources(), this.deps.catalog());
      if (plan.kind === "model") ids.add(plan.modelId);
    }
    return ids;
  }

  /** The current state of every role still waiting for its automatic model. */
  status(): Partial<Record<AutoLocalRole, LocalModelSetupStatus>> {
    const result: Partial<Record<AutoLocalRole, LocalModelSetupStatus>> = {};
    for (const role of AUTO_LOCAL_ROLES) {
      const status = this.statuses.get(role);
      if (status && this.deps.assignment(role) === undefined) result[role] = status;
    }
    return result;
  }

  /** Plans, downloads or assigns for every unassigned role. Concurrent calls share one pass. */
  run(): Promise<void> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Follows the model manager's download events for the models planned here. */
  onDownloadEvent(event: ProgressBroadcast): void {
    for (const role of AUTO_LOCAL_ROLES) {
      const status = this.statuses.get(role);
      if (!status || status.state === "unavailable" || status.modelId !== event.modelId) continue;
      if (event.kind === "completed") {
        void this.assign(role, status.modelId);
      } else if (event.kind === "failed") {
        this.statuses.set(role, {
          state: "failed",
          modelId: status.modelId,
          name: status.name,
          sizeBytes: status.sizeBytes,
          reason: "The download stopped. Omnesis tries again shortly.",
        });
      } else if (event.kind === "cancelled") {
        this.statuses.delete(role);
      }
    }
  }

  private async pass(): Promise<void> {
    for (const role of AUTO_LOCAL_ROLES) {
      if (this.deps.assignment(role) !== undefined) {
        this.statuses.delete(role);
        continue;
      }
      try {
        await this.setUp(role);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        log.warn(`Automatic private model for ${role} not started: ${reason}`);
      }
    }
  }

  private async setUp(role: AutoLocalRole): Promise<void> {
    if (role === "ocr") {
      const runtime = await this.deps.nativeOcr();
      if (runtime) {
        await this.deps.assignIfUnassigned(role, runtime);
        this.statuses.delete(role);
        return;
      }
    }
    if (this.deps.runtimeAvailable && !(await this.deps.runtimeAvailable(role))) {
      this.statuses.set(role, {
        state: "unavailable",
        reason: "This installation can’t run a private model for this.",
      });
      return;
    }
    const plan = planLocalModel(role, this.deps.resources(), this.deps.catalog());
    if (plan.kind === "none") {
      this.statuses.set(role, { state: "unavailable", reason: plan.reason });
      return;
    }
    const model = { modelId: plan.modelId, name: plan.name, sizeBytes: plan.sizeBytes };
    if (this.deps.isInstalled(plan.modelId)) {
      await this.assign(role, plan.modelId);
      return;
    }
    this.statuses.set(role, { state: "downloading", ...model });
    if (this.deps.isDownloading(plan.modelId)) return;
    try {
      this.deps.install(plan.modelId);
      log.info(`Setting up ${plan.modelId} for ${role} on this computer`);
    } catch (error) {
      this.statuses.set(role, {
        state: "failed",
        ...model,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async assign(role: AutoLocalRole, modelId: string): Promise<void> {
    const saved = await this.deps.assignIfUnassigned(role, `local/${modelId}`);
    this.statuses.delete(role);
    if (saved) log.info(`Assigned ${modelId} to ${role}`);
  }
}
