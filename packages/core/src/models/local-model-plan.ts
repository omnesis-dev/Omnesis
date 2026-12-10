// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which private model a computer can run for a kind of work, sized to that
 * computer: the largest catalog model that fits a safe share of its memory
 * and leaves room on its disk, or none with the reason a person can act on.
 *
 * Pure, so the gateway, the portal and the desktop app all read the same
 * answer from `GET /admin/models`. Only roles listed in
 * {@link AUTO_LOCAL_ROLES} are planned: the embedder is set up at install time
 * and changing it re-indexes everything, so it is never chosen here.
 */

import { CATALOG_ROLE_CAPABILITY } from "./types.js";
import type { CapabilityRole } from "./capabilities.js";
import type { CatalogEntry, GgufCatalogEntry, ModelRole } from "./types.js";

/** Kinds of work a private model is set up for automatically. */
export const AUTO_LOCAL_ROLES = ["transcriber", "ocr"] as const satisfies readonly CapabilityRole[];
export type AutoLocalRole = (typeof AUTO_LOCAL_ROLES)[number];

/** What the planner needs to know about the computer that keeps the library. */
export interface HostResources {
  totalMemoryBytes: number;
  /** Free space on the volume that holds the models directory. */
  freeDiskBytes: number;
  /** Apple silicon shares memory with its GPU; other machines run these models more slowly. */
  appleSilicon: boolean;
}

export type LocalModelPlan =
  | { kind: "model"; modelId: string; name: string; sizeBytes: number }
  | { kind: "none"; reason: string };

const GIB = 1024 ** 3;
/** Disk left free after a model is downloaded, so the library itself can keep growing. */
export const LOCAL_MODEL_DISK_RESERVE_BYTES = 8 * GIB;

/**
 * The memory a private model may use: a quarter of an 8 GB computer, a third
 * of a larger one, and half that on a computer without Apple silicon.
 */
export function localModelMemoryBudgetGb(resources: HostResources): number {
  const totalGb = resources.totalMemoryBytes / GIB;
  const share = totalGb <= 8.5 ? 0.25 : 0.35;
  return totalGb * share * (resources.appleSilicon ? 1 : 0.5);
}

function catalogRoleFor(role: CapabilityRole): ModelRole | undefined {
  return (Object.keys(CATALOG_ROLE_CAPABILITY) as ModelRole[]).find(
    (catalogRole) => CATALOG_ROLE_CAPABILITY[catalogRole] === role,
  );
}

function formatGb(bytes: number): string {
  const gb = bytes / GIB;
  return gb >= 10 ? `${Math.round(gb)} GB` : `${Math.round(gb * 10) / 10} GB`;
}

/** The private model this computer should use for `role`, or why there is none. */
export function planLocalModel(
  role: CapabilityRole,
  resources: HostResources,
  catalog: readonly CatalogEntry[],
): LocalModelPlan {
  const catalogRole = catalogRoleFor(role);
  const candidates = catalog.filter(
    (entry): entry is GgufCatalogEntry =>
      entry.kind === "gguf" && catalogRole !== undefined && entry.roles.includes(catalogRole),
  );
  if (!candidates.length)
    return { kind: "none", reason: "No private model can do this on this computer yet." };
  const budgetGb = localModelMemoryBudgetGb(resources);
  const memoryGb = (entry: GgufCatalogEntry) =>
    entry.recommendedRamGb ?? (entry.sizeBytes * 2) / GIB;
  const fitting = candidates
    .filter((entry) => memoryGb(entry) <= budgetGb)
    .sort((a, b) => b.sizeBytes - a.sizeBytes);
  if (!fitting.length)
    return {
      kind: "none",
      reason: `This computer’s ${formatGb(resources.totalMemoryBytes)} of memory is too little for a private model to do this alongside everything else.`,
    };
  const room = resources.freeDiskBytes - LOCAL_MODEL_DISK_RESERVE_BYTES;
  const chosen = fitting.find((entry) => entry.sizeBytes <= room);
  if (!chosen) {
    const smallest = fitting[fitting.length - 1]!;
    return {
      kind: "none",
      reason: `A private model needs ${formatGb(smallest.sizeBytes + LOCAL_MODEL_DISK_RESERVE_BYTES)} free on this computer; it has ${formatGb(Math.max(0, resources.freeDiskBytes))}.`,
    };
  }
  return { kind: "model", modelId: chosen.id, name: chosen.name, sizeBytes: chosen.sizeBytes };
}
