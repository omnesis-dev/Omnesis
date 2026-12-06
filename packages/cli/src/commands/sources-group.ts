// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineCommand } from "citty";
import { sourcesListCommand } from "./sources.js";
import { addCommand } from "./add.js";
import { describeSourceCommand } from "./describe.js";
import { removeCommand } from "./remove.js";
import { moveSourceCommand } from "./move.js";
import { membersCommand } from "./members.js";
import { joinSourceCommand } from "./join.js";
import { detachSourceCommand } from "./detach.js";
import { pauseSourceCommand } from "./pause.js";
import { resumeSourceCommand } from "./resume.js";
import { syncCommand } from "./sync.js";
import { syncNowCommand } from "./sync-now.js";
import { resyncCommand } from "./resync.js";
import { reauthCommand } from "./reauth.js";
import { debugCommand } from "./debug.js";
import { reindexMissingCommand } from "./reindex-missing.js";
import { importHistoryCommand } from "./import-history.js";
import { legacyRowsCommand } from "./legacy-rows.js";
import { sourceSettingsCommand } from "./source-settings.js";

export const sourcesCommand = defineCommand({
  meta: {
    name: "sources",
    description: "Manage data sources (admin scope)",
  },
  // Default to the listing when no subcommand is given.
  subCommands: {
    list: sourcesListCommand,
    add: addCommand,
    describe: describeSourceCommand,
    settings: sourceSettingsCommand,
    remove: removeCommand,
    move: moveSourceCommand,
    members: membersCommand,
    join: joinSourceCommand,
    detach: detachSourceCommand,
    pause: pauseSourceCommand,
    resume: resumeSourceCommand,
    sync: syncCommand,
    "sync-now": syncNowCommand,
    resync: resyncCommand,
    reauth: reauthCommand,
    debug: debugCommand,
    "reindex-missing": reindexMissingCommand,
    "import-history": importHistoryCommand,
    "legacy-rows": legacyRowsCommand,
  },
  // When no subcommand: behave like `sources list` (preserves existing UX).
  async run(ctx) {
    if (ctx.rawArgs.filter((a) => !a.startsWith("-")).length === 0) {
      const { runCommand } = await import("citty");
      await runCommand(sourcesListCommand, { rawArgs: [] });
    }
  },
});
