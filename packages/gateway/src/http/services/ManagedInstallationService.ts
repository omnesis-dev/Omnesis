// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  managedDeviceIds,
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
    return declaration ? { by: declaration.by, owns: declaration.owns } : undefined;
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
    throw new ManagedSettingError(refusal.message, refusal.by);
  }

  /** The devices that must stay paired, for flows that pick devices in bulk. */
  ownedDeviceIds(): Set<string> {
    return managedDeviceIds(this.source.declaration());
  }

  /** The config-store guard: a write that changes a fixed value is refused. */
  readonly configGuard = (before: unknown, after: unknown): void =>
    this.assert({ action: "config.write", before, after });
}
