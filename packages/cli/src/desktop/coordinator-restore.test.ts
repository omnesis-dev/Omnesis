// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { handleDesktopRestore } from "./coordinator-restore.js";
import type { DesktopBackupRestoreService } from "./restore-service.js";

const importId = "00000000-0000-4000-8000-0000000000b1";

it.each([
  ["no code was given", {}, "RESTORE_BACKUP_DAMAGED"],
  ["an empty code was given", { recoveryCode: "" }, "RESTORE_BACKUP_DAMAGED"],
  ["a code was given", { recoveryCode: "MAPLE" }, "RESTORE_PREVIEW_REFUSED"],
])("says what to check about an unreadable backup when %s", async (_, given, code) => {
  const service = { preview: vi.fn().mockRejectedValue(new Error("fictional")) };
  await expect(
    handleDesktopRestore(
      service as unknown as DesktopBackupRestoreService,
      "restorePreview",
      { importId, ...given },
      new AbortController().signal,
      () => Promise.resolve(),
    ),
  ).rejects.toMatchObject({ code });
  expect(service.preview).toHaveBeenCalledOnce();
});
