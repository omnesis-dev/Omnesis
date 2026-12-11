// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  managedRefusal,
  ManagedInstallationReader,
  type ManagedChange,
  type ManagedInstallation,
  type ManagedRefusal,
} from "@omnesis/core";
import { ManagedSettingError } from "../errors.js";

const log = createLogger("gateway:managed-installation");

/** What `/status` and `/health` say about a managed installation. */
export interface ManagedInstallationStatus {
  managerId?: string;
  by: string;
  owns: ManagedInstallation["owns"];
}

/**
 * The one place the gateway asks whether a change would break the program that manages this
 * installation (`managed-installation.json`, see `@omnesis/core`). Routes and stores describe
 * the change; this service refuses it with `MANAGED_SETTING` or lets it through.
 */
export class ManagedInstallationService {
  constructor(private readonly source: Pick<ManagedInstallationReader, "declaration">) {}

  static forConfigDir(configDir: string | undefined): ManagedInstallationService {
    if (!configDir) return new ManagedInstallationService({ declaration: () => undefined });
    return new ManagedInstallationService(
      new ManagedInstallationReader(configDir, (reason) =>
        log.warn(
          `The managed-installation declaration is unreadable (${reason}); the account link and the runtime stay managed until it is repaired`,
        ),
      ),
    );
  }

  status(): ManagedInstallationStatus | undefined {
    const declaration = this.source.declaration();
    if (!declaration) return undefined;
    const { managerId, by, owns } = declaration;
    return { ...(managerId ? { managerId } : {}), by, owns };
  }

  /** The refusal `change` would meet, for flows that report it instead of throwing. */
  refusal(change: ManagedChange): ManagedRefusal | undefined {
    return managedRefusal(this.source.declaration(), change);
  }

  /** Throws `ManagedSettingError` when `change` would break what the manager owns. */
  assert(change: ManagedChange): void {
    const refusal = this.refusal(change);
    if (!refusal) return;
    log.info(`Refused ${change.action}: managed by ${refusal.by}`);
    throw new ManagedSettingError(refusal.message, refusal.by, refusal.managerId);
  }

  /**
   * The config-store guard: a write that changes a fixed value is refused. It returns the
   * refusal rather than throwing, so the store reports it as a failed write to every caller,
   * including the internal ones that are not answering a request.
   */
  readonly configGuard = (before: unknown, after: unknown): ManagedRefusal | undefined => {
    const refusal = this.refusal({ action: "config.write", before, after });
    if (refusal) log.info(`Refused config.write: managed by ${refusal.by}`);
    return refusal;
  };
}
