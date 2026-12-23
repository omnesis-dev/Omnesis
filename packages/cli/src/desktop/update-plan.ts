// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { valid } from "semver";
import { assessUpdate } from "../update/detect.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import type { DesktopUpdateRelease } from "./update-release.js";

const generation = z.number().int().nonnegative().max(1_000_000);
export const desktopUpdateMetadataSchema = z
  .object({
    format: z.literal(1),
    handoffVersion: generation.optional(),
    bundleIdentifier: z.literal("dev.omnesis.desktop"),
    productVersion: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .refine((value) => valid(value) !== null),
    architecture: z.enum(["arm64", "x64"]),
    compat: z.object({
      productVersion: z.string(),
      stores: z.object({
        mainDb: z.object({
          policy: z.literal("keyed-migrations"),
          version: generation,
          migrations: z.object({
            numberedHead: generation,
            head: z.string().min(1).max(200).nullable(),
            count: generation,
          }),
        }),
        config: z.object({ policy: z.literal("in-place"), version: generation }),
      }),
      protocols: z.object({ ws: generation }),
    }),
  })
  .refine(
    (value) => value.productVersion === value.compat.productVersion,
    "Product versions must agree",
  );
export type DesktopUpdateMetadata = z.infer<typeof desktopUpdateMetadataSchema>;
export interface DesktopUpdatePlan {
  source: "official-release" | "current-application";
  currentVersion: string;
  targetVersion: string;
  architecture: "arm64" | "x64";
  migration: boolean;
  backupRequired: false;
  requiredFreeBytes: number;
  recovery: "resume-before-start-only";
}

/** Call only with metadata read by the native adapter AFTER source signature and notary assessment. */
interface DesktopUpdateInputs {
  current: unknown;
  candidate: unknown;
  mode: "home" | "joined";
  observed: { mainDbVersion: number; configVersion: number; remoteWsVersion?: number };
  payloadBytes: number;
  applicationBytes: number;
  oldApplicationBytes: number;
  freeBytes: number;
  separateCodeFreeBytes?: number;
}

export function planDesktopUpdate(
  options: DesktopUpdateInputs & { release: DesktopUpdateRelease },
): DesktopUpdatePlan {
  return buildDesktopUpdatePlan(options, options.release, "official-release");
}

/** Native must bind these metadata/epochs to the currently executing application, never a pipe path. */
export function planDesktopCurrentApplicationReplacement(
  options: DesktopUpdateInputs & { oldEpoch: string; candidateEpoch: string },
): DesktopUpdatePlan {
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  digest.parse(options.oldEpoch);
  digest.parse(options.candidateEpoch);
  if (options.oldEpoch === options.candidateEpoch)
    throw new DesktopUpdateFailure("UPDATE_ALREADY_ACTIVE");
  const candidate = desktopUpdateMetadataSchema.parse(options.candidate);
  return buildDesktopUpdatePlan(
    options,
    {
      version: candidate.productVersion,
      architecture: candidate.architecture,
      bytes: 0,
    },
    "current-application",
  );
}

function buildDesktopUpdatePlan(
  options: DesktopUpdateInputs,
  artifact: Pick<DesktopUpdateRelease, "version" | "architecture" | "bytes">,
  source: DesktopUpdatePlan["source"],
): DesktopUpdatePlan {
  const current = desktopUpdateMetadataSchema.parse(options.current);
  const candidate = desktopUpdateMetadataSchema.parse(options.candidate);
  const assessment = assessUpdate(current.productVersion, candidate.productVersion);
  if (
    assessment.requiresForce ||
    assessment.direction === "downgrade" ||
    (source === "official-release" && assessment.direction !== "upgrade")
  )
    throw new DesktopUpdateFailure(
      assessment.direction === "downgrade" ? "UPDATE_OLDER_APPLICATION" : "UPDATE_NOT_NEWER",
    );
  if (
    candidate.productVersion !== artifact.version ||
    candidate.architecture !== artifact.architecture ||
    current.architecture !== candidate.architecture
  )
    throw new DesktopUpdateFailure("UPDATE_UNVERIFIED");
  // Only a downloaded candidate runs a different controller after replacement.
  // A higher product version alone says nothing about its journal reader.
  if (source === "official-release" && candidate.handoffVersion !== 2)
    throw new DesktopUpdateFailure("UPDATE_HANDOFF_INCOMPATIBLE");
  const observed = z
    .object({
      mainDbVersion: generation,
      configVersion: generation,
      remoteWsVersion: generation.optional(),
    })
    .parse(options.observed);
  if (
    candidate.compat.stores.mainDb.version < observed.mainDbVersion ||
    candidate.compat.stores.config.version < observed.configVersion
  )
    throw new DesktopUpdateFailure("UPDATE_DATA_NEWER");
  if (
    options.mode === "joined" &&
    (observed.remoteWsVersion === undefined ||
      observed.remoteWsVersion !== candidate.compat.protocols.ws)
  )
    throw new DesktopUpdateFailure("UPDATE_CONNECTED_MAC");
  const quantities = [
    artifact.bytes,
    options.payloadBytes,
    options.applicationBytes,
    options.oldApplicationBytes,
    options.freeBytes,
    ...(options.separateCodeFreeBytes === undefined ? [] : [options.separateCodeFreeBytes]),
  ];
  if (
    quantities.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    (source === "official-release" && artifact.bytes === 0) ||
    options.payloadBytes === 0 ||
    options.applicationBytes < options.payloadBytes ||
    options.oldApplicationBytes === 0
  )
    throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNMEASURABLE");
  // Downloads live beside the library. Application archives
  // and the immutable runtime cache stay on the Mac, sometimes on the same volume.
  const codeBytes = options.payloadBytes + options.applicationBytes + options.oldApplicationBytes;
  const reserve = 512 * 1024 ** 2;
  const requiredFreeBytes =
    artifact.bytes + reserve + (options.separateCodeFreeBytes === undefined ? codeBytes : 0);
  if (
    !Number.isSafeInteger(requiredFreeBytes) ||
    options.freeBytes < requiredFreeBytes ||
    (options.separateCodeFreeBytes !== undefined &&
      options.separateCodeFreeBytes < codeBytes + reserve)
  )
    throw new DesktopUpdateFailure("UPDATE_DISK_SPACE");
  return {
    source,
    currentVersion: current.productVersion,
    targetVersion: candidate.productVersion,
    architecture: candidate.architecture,
    migration:
      candidate.compat.stores.mainDb.version > observed.mainDbVersion ||
      knowsOtherMigrations(current, candidate) ||
      candidate.compat.stores.config.version > observed.configVersion,
    backupRequired: false,
    requiredFreeBytes,
    recovery: "resume-before-start-only",
  };
}

/**
 * Keyed migrations leave `user_version` unchanged, so a candidate migrates the
 * database when its list of keyed migrations differs from the running build's.
 */
function knowsOtherMigrations(
  current: DesktopUpdateMetadata,
  candidate: DesktopUpdateMetadata,
): boolean {
  const from = current.compat.stores.mainDb.migrations;
  const to = candidate.compat.stores.mainDb.migrations;
  return from.numberedHead !== to.numberedHead || from.head !== to.head || from.count !== to.count;
}
