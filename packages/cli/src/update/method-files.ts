// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFileSync, fsyncDirSync } from "@omnesis/core";
import { refuseSwitch } from "./method-target.js";
import {
  assertFileSnapshot,
  captureOptionalRegularFile,
  replaceFileSnapshot,
  type FileSnapshot,
} from "./package-migration-files.js";

function publishNew(path: string, content: string, mode: number) {
  const staged = path + "." + randomUUID();
  atomicWriteFileSync(staged, content, { mode });
  try {
    linkSync(staged, path);
    fsyncDirSync(dirname(path));
  } finally {
    unlinkSync(staged);
  }
}

const recoveryName = "method-switch-recovery.json";

export function checkRecovery(config: string) {
  const path = join(config, recoveryName);
  if (lstatSync(path, { throwIfNoEntry: false }))
    refuseSwitch(
      `A previous method switch was interrupted. Check the services and private recovery file at ${path} before proceeding. Do not run an older build against migrated data.`,
    );
}

// A hard kill can bypass the in-process undo stack. Preserve both complete
// file sets on disk until the last write is durable. Never execute paths or
// import credentials from a recovery document. A service may have started
// on reboot, so recovering from an unknown runtime boundary is forward only.
export function commitSwitch(config: string, edits: Edit[], current: string, target: string) {
  const path = join(config, recoveryName);
  publishNew(
    path,
    JSON.stringify({
      format: 1,
      current,
      target,
      files: edits.map(({ path, before, after, mode }) => ({
        path,
        before: before?.content ?? null,
        after,
        mode,
      })),
    }) + "\n",
    0o600,
  );
  try {
    commitEdits(edits);
  } catch (error) {
    if (!(error instanceof AggregateError)) unlinkSync(path);
    throw error;
  }
  unlinkSync(path);
  fsyncDirSync(config);
}

export interface Edit {
  path: string;
  before: FileSnapshot | null;
  after: string;
  mode: number;
}
export function edit(path: string, after: string, mode = 0o600): Edit {
  const before = captureOptionalRegularFile(path);
  if (before) {
    const stat = lstatSync(path);
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
      refuseSwitch(
        "Service and setup files must be owned by the service user and protected from writes.",
      );
    mode = stat.mode & 0o777;
  }
  return { path, before, after, mode };
}

// No daemon is allowed to start until every file is committed. Undo only our
// own writes, and never restore old software after a new daemon could migrate.
export function commitEdits(edits: Edit[]) {
  const undo: (() => void)[] = [];
  try {
    for (const { path, before, after, mode } of edits) {
      if (before) {
        const identity = replaceFileSnapshot(path, before, after, mode);
        undo.unshift(() => {
          replaceFileSnapshot(path, { identity, content: after }, before.content, mode);
        });
      } else {
        publishNew(path, after, mode);
        const installed = captureOptionalRegularFile(path)!;
        undo.unshift(() => {
          assertFileSnapshot(path, installed);
          unlinkSync(path);
        });
      }
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const restore of undo)
      try {
        restore();
      } catch (e) {
        failures.push(e);
      }
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        "Installation changed during recovery. Check service definitions before restarting.",
        { cause: error },
      );
    throw error;
  }
}
