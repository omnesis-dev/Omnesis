// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  acquireGatewayLock,
  applyPrivateUmask,
  createLogger,
  DEFAULT_CONFIG_DIR,
  ensurePrivateDirSync,
  GATEWAY_SHUTDOWN_BUDGET_MS,
  installParentShutdownHandler,
  startFailureExitCode,
} from "@omnesis/core";
import { HostedProcessLauncher, setProcessLauncher } from "./process-launcher/index.js";
import { resolveTlsBundle } from "./tls.js";
import { startParentWatchdogFromEnv } from "./parent-watchdog.js";
import { activitiesInFlight } from "./observability/main-activity.js";
import { StartupManager } from "./startup/manager.js";
import { reportSlowStartup } from "./startup/slow-startup.js";
import { StartupServer } from "./startup/server.js";
import { StartupOperations } from "./startup/operations.js";
import { StartupOwnership } from "./startup/shutdown.js";
import { DEFAULT_MODULE_PREWARM_WAIT_MS, startModulePrewarm } from "./startup/module-prewarm.js";

// Keep the application import below listen(): even the boot page must not wait
// for the gateway's dependency graph, stores, or model services to evaluate.
// That import still holds this thread, so a worker first warms what it reads.
const log = createLogger("gateway:startup");
const startup = new StartupManager();
reportSlowStartup({ startup, inFlight: activitiesInFlight, log });
const controller = new AbortController();
const operations = new StartupOperations();
const listener = new StartupServer(startup);
const launcher = new HostedProcessLauncher();
let runtimeShutdown: ((exitCode?: number) => Promise<void>) | undefined;
let stopping = false;
let bootTimeout: ReturnType<typeof setTimeout> | undefined;
const ownership = new StartupOwnership({
  drainOperations: () => operations.drain(),
  onUncertain() {
    process.exitCode = 1;
    log.error(
      "Owned process cleanup is unconfirmed; the gateway PID and lock are retained for review",
    );
  },
  onCleanupFailure(error) {
    log.warn(
      `Startup owned-service cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  },
});
const ownedProcesses = ownership.fence;
function abortStartup(): void {
  controller.abort();
  ownership.abort();
}
function armBootTimeout(): void {
  bootTimeout ??= setTimeout(() => {
    void ownedProcesses.finish(() => {
      launcher.dispose();
      process.exit(1);
    });
  }, GATEWAY_SHUTDOWN_BUDGET_MS);
  bootTimeout.unref();
}

function stop(): void {
  if (stopping) return;
  stopping = true;
  startup.stop();
  abortStartup();
  if (runtimeShutdown) {
    void runtimeShutdown();
  } else {
    if (listenerIsOpen()) void listener.shutdown.close(listener.server, 1_000);
    ownership.closePartial();
    armBootTimeout();
  }
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
installParentShutdownHandler(stop);
startParentWatchdogFromEnv(process.env, stop);

let fatalPromise: Promise<never> | undefined;
function fatal(error: unknown): Promise<never> {
  fatalPromise ??= finishFatal(error);
  return fatalPromise;
}
async function finishFatal(error: unknown): Promise<never> {
  const exitCode = () => (stopping ? 0 : startFailureExitCode(error));
  for (const step of startup.snapshot().steps) {
    if (step.state === "running") startup.fail(step.id);
  }
  if (!stopping) {
    log.error(
      `Cannot start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }
  ownership.captureFailure(error);
  abortStartup();
  if (!runtimeShutdown) {
    ownership.closePartial();
    armBootTimeout();
  }
  if (listenerIsOpen()) void listener.shutdown.close(listener.server, 1_000);
  const drainingRuntime = runtimeShutdown?.(exitCode());
  await operations.drain();
  if (drainingRuntime || runtimeShutdown) {
    if (bootTimeout) clearTimeout(bootTimeout);
    await (drainingRuntime ?? runtimeShutdown!(exitCode()));
    return await ownedProcesses.finish(() => process.exit(exitCode()));
  }
  // Keep install ownership until process exit: partial runtime worker handles
  // may still exist, so releasing the lock here would admit another writer.
  if (listenerIsOpen()) await listener.shutdown.close(listener.server, 1_000);
  return await ownedProcesses.finish(() => {
    launcher.dispose();
    process.exit(exitCode());
  });
}
function listenerIsOpen(): boolean {
  try {
    return listener.server.listening;
  } catch {
    return false;
  }
}
const reportFatal = (error: unknown): void => {
  void fatal(error).catch((failure: unknown) => {
    ownership.captureFailure(failure);
    void ownedProcesses.finish(() => process.exit(1));
  });
};
process.on("unhandledRejection", reportFatal);
process.on("uncaughtException", reportFatal);

try {
  await operations.track(
    startup.run("launcher", async () => {
      await launcher.start();
      setProcessLauncher(launcher);
    }),
  );
  const configDir = process.env.OMNESIS_CONFIG_DIR ?? DEFAULT_CONFIG_DIR;
  applyPrivateUmask();
  ensurePrivateDirSync(configDir);
  const lockWait = process.env.OMNESIS_GATEWAY_LOCK_WAIT_MS;
  const lock = await operations.track(
    startup.run("ownership", () =>
      acquireGatewayLock(configDir, {
        signal: controller.signal,
        waitMs: lockWait !== undefined && /^\d+$/.test(lockWait) ? Number(lockWait) : undefined,
        onWaiting: (holder) =>
          log.warn(
            `Gateway PID ${holder.pid} still owns ${configDir}; waiting for it to exit before opening any store`,
          ),
      }),
    ),
  );
  // Only the directory's owner warms its modules, while TLS is prepared.
  const prewarm = startModulePrewarm(import.meta.resolve("./runtime.js"), controller.signal);
  const prewarmWait = process.env.OMNESIS_MODULE_PREWARM_WAIT_MS;
  const prewarmWaitMs =
    prewarmWait !== undefined && /^\d+$/.test(prewarmWait)
      ? Number(prewarmWait)
      : DEFAULT_MODULE_PREWARM_WAIT_MS;
  const rawPort = process.env.OMNESIS_GATEWAY_PORT ?? "7600";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("OMNESIS_GATEWAY_PORT must be a valid TCP port");
  }
  const tls = await operations.track(
    startup.run("tls", () =>
      resolveTlsBundle({
        configDir,
        envCertPath: process.env.OMNESIS_TLS_CERT,
        envKeyPath: process.env.OMNESIS_TLS_KEY,
        envExtraNames: process.env.OMNESIS_TLS_EXTRA_NAMES,
        signal: controller.signal,
      }),
    ),
  );
  controller.signal.throwIfAborted();
  await listener.listen({
    port,
    hostname: process.env.OMNESIS_BIND ?? "0.0.0.0",
    cert: tls.cert,
    key: tls.key,
  });
  listener.server.on("error", (error) => void fatal(error));
  log.info(
    `Startup page listening on HTTPS port ${(listener.server.address() as { port: number }).port}`,
  );
  const runtime = await operations.track(
    startup.run("runtime", async () => {
      await prewarm.finish(prewarmWaitMs);
      controller.signal.throwIfAborted();
      return import("./runtime.js");
    }),
  );
  await operations.track(
    runtime.startGateway({
      configDir,
      port,
      startedAt: startup.snapshot().startedAt,
      launcher,
      lock,
      tls,
      listener,
      startup,
      signal: controller.signal,
      ownedProcesses,
      ownCleanup(participant) {
        return ownership.own(participant);
      },
      abortStartup,
      fail: reportFatal,
      track: (operation) => operations.track(operation),
      setShutdown(shutdown) {
        runtimeShutdown = shutdown;
        if (bootTimeout) clearTimeout(bootTimeout);
        if (stopping) void shutdown();
      },
    }),
  );
} catch (error) {
  await fatal(error);
}
