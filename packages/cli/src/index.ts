#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNodeRuntimeSupported } from "@omnesis/core/runtime-node";
import { compileOnMainThread } from "./exit-deadlock.js";
import { runsUntilStopped } from "./invocation.js";

assertNodeRuntimeSupported();
// Await transport bootstrap before evaluating any CLI module that captures URLs.
// Sibling static imports can evaluate while an asynchronous dependency is suspended.
// Match main's command selection before any headless configuration is read.
const args = process.argv.slice(2).filter((argument) => argument !== "--");
if (!runsUntilStopped(args)) compileOnMainThread();
if (args[0] === "desktop") {
  // This module imports only Node builtins. The managed directory and key
  // namespace must be selected before configuration defaults or dotenv load.
  const { desktopProfile, initializeDesktopEnvironment, initializeDesktopInterface } =
    await import("./desktop/environment.js");
  try {
    initializeDesktopEnvironment();
  } catch (error) {
    // The interface opens anyway and tells the owner what its engine answers here.
    if (args[1] === "ui") initializeDesktopInterface();
    else if (args[1] === "bridge") {
      const { answerDesktopStartRefusal, desktopStartRefusal } =
        await import("./desktop/start-refusal.js");
      const reason = desktopStartRefusal(error);
      if (reason === undefined) throw error;
      process.stderr.write(`${String(error)}\n`);
      await answerDesktopStartRefusal(reason, {
        input: process.stdin,
        output: process.stdout,
        recovered: () => {
          try {
            initializeDesktopEnvironment();
            return true;
          } catch {
            return false;
          }
        },
      });
      process.exit(0);
    } else if (args[1] === "daemon" && args.includes("--keep")) {
      const { awaitDesktopLibrary } = await import("./desktop/library-wait.js");
      if (!(await awaitDesktopLibrary(error, desktopProfile))) process.exit(0);
      initializeDesktopEnvironment();
    } else throw error;
  }
}
await import("./load-env.js");
await import("./main.js");
