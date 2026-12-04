// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { TaskExecutionError } from "../../scheduler/types.js";
import { epochScope } from "../../source-write-epoch-fence.js";
import { resolveSourceMaxAge } from "@omnesis/core";
import {
  computeSnapshotAbsencePlan,
  type SnapshotAbsencePolicy,
} from "../../data/repositories/AbsenceRepository.js";
import {
  InventoryParamsChangedError,
  sealedInventoryProvider,
  inventoryWasReconciled,
  type InventoryScope,
} from "../../data/repositories/MembershipInventoryRepository.js";
import { getPendingSourcePage } from "../../data/repositories/PendingSourcePageRepository.js";
import type { AbsenceImportPolicy } from "../../absence/import-window.js";
import { runWithPriority } from "../../priority.js";
import { getWipeEpoch } from "../../data/repositories/SyncStateRepository.js";
import { BadRequestError, ConflictError } from "../errors.js";
import type { DocumentServiceDeps } from "./DocumentService.js";

/** Staged membership crosses the durable cursor boundary before reader planning. */
export class MembershipInventoryService {
  constructor(
    private readonly deps: DocumentServiceDeps,
    private readonly policy: () => SnapshotAbsencePolicy,
    private readonly imports: () => AbsenceImportPolicy,
  ) {}
  scope(
    sourceId: string,
    deviceId: string,
    writeEpoch: number,
    providerId?: string,
    leaseGeneration?: string,
    paramsFingerprint?: string,
  ): InventoryScope {
    const mode = this.deps.db
      .prepare<[string], { multi_device_mode: string }>(
        "SELECT multi_device_mode FROM sources WHERE id=?",
      )
      .get(sourceId)?.multi_device_mode;
    if (mode !== "exclusive" && mode !== "handoff")
      throw new BadRequestError(
        "Staged membership requires an existing exclusive or handoff source",
      );
    if (getWipeEpoch(this.deps.db, sourceId) !== writeEpoch)
      throw new ConflictError("Membership inventory attempt was superseded");
    const policy = this.imports();
    return {
      sourceId,
      deviceId,
      writeEpoch,
      providerId,
      leaseGeneration,
      paramsFingerprint,
      policy: resolveSourceMaxAge(policy.config, sourceId) ?? "unlimited",
      authority: policy.authority,
      importPolicy: policy,
    };
  }
  context(
    sourceId: string,
    deviceId: string,
    writeEpoch: number,
    leaseGeneration?: string,
    assertAuthority?: () => void,
    paramsFingerprint?: string,
  ) {
    const read = async () => {
      assertAuthority?.();
      try {
        return await this.deps.writeGate.membershipInventoryContext(
          this.scope(sourceId, deviceId, writeEpoch, undefined, leaseGeneration, paramsFingerprint),
        );
      } catch (error) {
        const cause = error instanceof TaskExecutionError ? error.cause : error;
        if (cause instanceof Error && cause.name === InventoryParamsChangedError.name)
          throw new ConflictError(
            "Source parameters changed; reload the collector source before staging membership",
          );
        throw error;
      }
    };
    return this.deps.sourceWriteEpochFence
      ? this.deps.sourceWriteEpochFence.run(epochScope(sourceId), read)
      : read();
  }
  async reconcile(
    sourceId: string,
    deviceId: string,
    input: { id: string; pendingPageId: string; writeEpoch: number },
    assertAuthority: () => void,
    leaseGeneration?: string,
  ) {
    const apply = async () => {
      assertAuthority();
      const context = await this.deps.writeGate.membershipInventoryContext(
        this.scope(sourceId, deviceId, input.writeEpoch, undefined, leaseGeneration),
      );
      const result = { completed: true as const, membershipInventory: context };
      const pending = getPendingSourcePage(this.deps.db, sourceId, "");
      if (!pending || pending.id !== input.pendingPageId || !pending.cursorCommitted)
        throw new BadRequestError("Membership reconciliation requires its committed durable page");
      const page = (
        pending.payload.result as { inventoryPage?: { id: string; seal?: boolean } } | undefined
      )?.inventoryPage;
      if (!page?.seal || page.id !== input.id)
        throw new BadRequestError("Membership reconciliation does not match the prepared seal");
      if (context.current?.id !== input.id || !context.current.sealed) return result;
      if (inventoryWasReconciled(this.deps.db, input.id)) return result;
      const providerId = sealedInventoryProvider(
        this.deps.db,
        sourceId,
        input.id,
        context.generation,
      );
      if (!providerId) return result;
      const scope = {
        inventory: { id: input.id, generation: context.generation },
        membershipCoverage: "all-history" as const,
        observationId: input.id,
        observedBy: deviceId,
        importPolicy: this.imports(),
      };
      const policy = this.policy();
      const plan = await runWithPriority("background", () =>
        this.deps.ioGate
          ? this.deps.ioGate.snapshotAbsencePlan(providerId, sourceId, [], policy, scope)
          : Promise.resolve(
              computeSnapshotAbsencePlan(this.deps.db, providerId, sourceId, [], policy, scope),
            ),
      );
      assertAuthority();
      const applied = await this.deps.writeGate.applySnapshotAbsencePlan(
        plan,
        input.writeEpoch,
        "",
      );
      return {
        ...result,
        absence: {
          ...applied,
          absent: plan.absentCount,
          deferred: plan.deferredCount,
          missing: plan.missingCount,
          stored: plan.storedCount,
          snapshot: plan.snapshotCount,
        },
      };
    };
    return this.deps.sourceWriteEpochFence
      ? this.deps.sourceWriteEpochFence.run(epochScope(sourceId), apply)
      : apply();
  }
}
