// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import {
  computeSelfCandidate,
  mergeSelfConfig,
  previewSelfChoice,
  previewSelfTarget,
  SelfChoiceError,
  type ElectedSelf,
  type SelfChoice,
} from "../../domain/SelfIdentity.js";
import { TaskExecutionError } from "../../scheduler/types.js";
import { BadRequestError, NotFoundError, configChangeRefused, type HttpError } from "../errors.js";
import type { OmnesisConfig } from "@omnesis/config";
import type { ConfigMutationResult } from "../../config-store.js";
import type { WriteGate } from "../../write-gate.js";
import type Database from "better-sqlite3";

const log = createLogger("gateway:people").child("self");

/** The config store operations the owner's identity needs. */
export interface SelfIdentityConfigPort {
  get(): OmnesisConfig;
  check(transform: (current: OmnesisConfig) => OmnesisConfig): ConfigMutationResult;
  update(transform: (current: OmnesisConfig) => OmnesisConfig): Promise<ConfigMutationResult>;
}

export interface SelfIdentityServiceDeps {
  db: Database.Database;
  writeGate: Pick<WriteGate, "electSelf">;
  /** Absent where no configuration file backs the gateway; the choice then lives in the database only. */
  config?: SelfIdentityConfigPort;
}

/**
 * Who the owner is: the suggestion offered when nobody is self yet, and the owner's answer,
 * which changes the canonical self in the database and `config.self` together.
 */
export class SelfIdentityService {
  constructor(private readonly deps: SelfIdentityServiceDeps) {}

  candidate(): ReturnType<typeof computeSelfCandidate> {
    return computeSelfCandidate(this.deps.db, this.deps.config?.get().self);
  }

  /**
   * Make `choice` the canonical self and record its identity in `config.self`, keeping the
   * addresses and numbers the owner configured that belong to no other person
   * (`mergeSelfConfig`).
   *
   * The config change is checked first (validation, and the managing program's guard), so a
   * refused change leaves the database as it was: boot reconciliation reads `config.self`, and a
   * self elected without it would be undone at the next start.
   */
  async elect(choice: SelfChoice): Promise<ElectedSelf> {
    const config = this.deps.config;
    if (config) {
      const db = this.deps.db;
      const [identity, target] = selfChoiceOrHttpError(
        () => [previewSelfChoice(db, choice), previewSelfTarget(db, choice)] as const,
      );
      const check = config.check((current) => ({
        ...current,
        self: mergeSelfConfig(db, current.self, identity, target),
      }));
      if (!check.ok) throw configChangeRefused(check);
    }
    let elected: ElectedSelf;
    try {
      elected = await this.deps.writeGate.electSelf(choice);
    } catch (error) {
      throw selfChoiceHttpError(error) ?? error;
    }
    if (config) {
      const { id: _id, ...identity } = elected;
      const res = await config.update((current) => ({
        ...current,
        self: mergeSelfConfig(this.deps.db, current.self, identity, elected.id),
      }));
      if (!res.ok) {
        // Only a config change made between the check and this write can get here.
        log.error(
          `Person ${elected.id} is self, but config.self could not record it: ${res.errors
            .map((e) => e.message)
            .join("; ")}`,
        );
        throw configChangeRefused(res);
      }
    }
    return elected;
  }
}

function selfChoiceOrHttpError<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw selfChoiceHttpError(error) ?? error;
  }
}

/** The HTTP error for a `SelfChoiceError`, thrown here or on the writer worker. */
function selfChoiceHttpError(error: unknown): HttpError | undefined {
  const cause = error instanceof TaskExecutionError ? error.cause : error;
  if (!(cause instanceof Error) || cause.name !== SelfChoiceError.name) return undefined;
  const code = (cause as Error & { code?: unknown }).code;
  return code === "not-found"
    ? new NotFoundError(cause.message)
    : new BadRequestError(cause.message);
}
