// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { homedir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import { defineCommand } from "citty";
import { desktopProfile } from "../desktop/environment.js";
import { desktopPlatform } from "../desktop/platform/index.js";
import { answerDesktopStartRefusal, desktopStartRefusal } from "../desktop/start-refusal.js";

/** The engine, or why it can't start when the owner can do something about that. */
async function openEngine() {
  try {
    const { DesktopCoordinator } = await import("../desktop/coordinator.js");
    const { runDesktopProtocol } = await import("../desktop/protocol.js");
    return { coordinator: new DesktopCoordinator(desktopProfile()), runDesktopProtocol };
  } catch (error) {
    const reason = desktopStartRefusal(error);
    if (reason === undefined) throw error;
    createLogger("cli:desktop").error(`The engine can't start: ${String(error)}`);
    return reason;
  }
}

export const desktopCommand = defineCommand({
  meta: { name: "desktop", description: "Manage the native desktop application's private runtime" },
  subCommands: {
    bridge: defineCommand({
      meta: {
        name: "bridge",
        description: "Serve the native application's private JSON-line channel",
      },
      async run() {
        const engine = await openEngine();
        if ("message" in engine)
          return answerDesktopStartRefusal(engine, {
            input: process.stdin,
            output: process.stdout,
            // Only another process looks again for files that were missing here.
            recovered: () => true,
          });
        const { coordinator, runDesktopProtocol } = engine;
        const controller = new AbortController();
        const abort = () => controller.abort();
        process.once("SIGINT", abort);
        process.once("SIGTERM", abort);
        try {
          await runDesktopProtocol({
            input: process.stdin,
            output: process.stdout,
            signal: controller.signal,
            handle: (request, context) => coordinator.handle(request, context),
          });
        } finally {
          process.off("SIGINT", abort);
          process.off("SIGTERM", abort);
          await coordinator.close();
        }
      },
    }),
    ui: defineCommand({
      meta: {
        name: "ui",
        description: "Serve the interface of the Linux and Windows applications",
      },
      async run() {
        const { serveApp } = await import("@omnesis/desktop-ui").catch((cause: unknown) => {
          throw new Error("Only the Linux and Windows applications contain this interface.", {
            cause,
          });
        });
        const { BridgeLifecycle } = await import("../desktop/ui-lifecycle.js");
        const log = createLogger("cli:desktop:ui");
        const record = (error: unknown): void =>
          log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
        // Work nobody waits for must not end the application the owner is using.
        process.on("unhandledRejection", record);
        const settings = desktopPlatform.settingsDirectory(homedir(), process.env);
        await serveApp(
          {
            input: process.stdin,
            output: process.stdout,
            onError: record,
            onNote: (line) => log.info(line),
            preferencesPath: join(settings, "window.json"),
            // The session's own directory, where there is one, never reaches a disk.
            handoverPath: join(
              process.env.XDG_RUNTIME_DIR ?? settings,
              "omnesis-desktop-restart.json",
            ),
          },
          new BridgeLifecycle(),
        );
      },
    }),
    "system-stop": defineCommand({
      meta: {
        name: "system-stop",
        description: "Stop this application's background service before an installer replaces it",
      },
      args: {
        "forget-login": {
          type: "boolean",
          default: false,
          description: "Also stop it from starting at login, before the application is removed",
        },
      },
      async run({ args }) {
        const { stopDesktopDaemon } = await import("../desktop/daemon-control.js");
        const profile = desktopProfile();
        if (args["forget-login"] === true) {
          const { unregisterDesktopBackgroundService } =
            await import("../desktop/background-service.js");
          await unregisterDesktopBackgroundService(profile);
        }
        // Throws when a running service does not confirm; none running needs nothing.
        await stopDesktopDaemon(profile, AbortSignal.timeout(80_000));
      },
    }),
    "system-start": defineCommand({
      meta: {
        name: "system-start",
        description: "Start the background service again after an installer replaced its files",
      },
      async run() {
        const { desktopBackgroundService } = await import("../desktop/background-service.js");
        await (await desktopBackgroundService())?.start(desktopProfile());
      },
    }),
    "system-retire": defineCommand({
      meta: {
        name: "system-retire",
        description: "Keep this application's library stopped after its shell is removed",
      },
      args: {
        "background-owner": {
          type: "boolean",
          default: false,
          description: "Internal native retirement entry",
        },
      },
      async run({ args }) {
        const { runDesktopRetirementEntry } = await import("../desktop/background-retirement.js");
        await runDesktopRetirementEntry(desktopProfile(), {
          backgroundOwner: args["background-owner"] === true,
          signal: AbortSignal.timeout(80_000),
        });
      },
    }),
    daemon: defineCommand({
      meta: {
        name: "daemon",
        description: "Supervise only this native application's owned processes",
      },
      args: {
        "restore-start": { type: "string", description: "Internal restore activation record" },
        "background-owner": {
          type: "boolean",
          default: false,
          description: "Internal native background-owner entry",
        },
        keep: {
          type: "boolean",
          default: false,
          description: "Internal entry that restarts the supervisor when it fails",
        },
      },
      async run({ args }) {
        const { runDesktopDaemonEntry } = await import("../desktop/background-owner.js");
        const { readDesktopRestoreActivationArguments } =
          await import("../desktop/restore-start-arguments.js");
        const restoreActivation = readDesktopRestoreActivationArguments(
          args["restore-start"] === undefined ? [] : ["--restore-start", args["restore-start"]],
        );
        if (args.keep) {
          const { runDesktopKeeperEntry } = await import("../desktop/background-keeper.js");
          return runDesktopKeeperEntry(desktopProfile(), restoreActivation);
        }
        const outcome = await runDesktopDaemonEntry(desktopProfile(), {
          backgroundOwner: args["background-owner"] === true,
          restoreActivation,
        });
        if (outcome === "replaced") {
          const { DESKTOP_CODE_CHANGED_EXIT } = await import("../desktop/installed-runtime.js");
          process.exitCode = DESKTOP_CODE_CHANGED_EXIT;
        }
      },
    }),
  },
});
