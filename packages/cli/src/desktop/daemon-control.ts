// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { createConnection, createServer, type Socket } from "node:net";
import { chmod, lstat, mkdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, type StartFailure } from "@omnesis/core";
import { z } from "zod";
import { desktopPlatform, type DesktopControlEndpoint } from "./platform/index.js";
import { ownerOnlyMode } from "./platform/private-path.js";
import type { DesktopCollectorRestartResult } from "./collector-restart.js";
import type { DesktopProfile } from "./environment.js";

const CONTROL_TIMEOUT_MS = 80_000;
const STOP_COMMAND = "stop\n";
const STOPPED_REPLY = "stopped\n";
const START_FAILURE_COMMAND = "startFailure\n";
const START_FAILURE_TIMEOUT_MS = 2_000;

interface ControlListener {
  path: string;
  /** Runs once the server listens: restricts or announces the endpoint. */
  opened(): Promise<void>;
  closed(): Promise<void>;
}

export function desktopControlEndpoint(profile: DesktopProfile): DesktopControlEndpoint {
  const identity = createHash("sha256").update(profile.configDir).digest("hex").slice(0, 24);
  return desktopPlatform.controlEndpoint(identity, process.env);
}

async function socketListener(directory: string, path: string): Promise<ControlListener> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const parent = await lstat(directory);
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    !ownerOnlyMode(parent) ||
    (process.getuid && parent.uid !== process.getuid())
  )
    throw new Error("The desktop control directory must be private and owned by you");
  try {
    const prior = await lstat(path);
    if (!prior.isSocket() || (process.getuid && prior.uid !== process.getuid()))
      throw new Error("The desktop control path is occupied by an unowned file");
    // The caller holds the runtime's process-identity lease, so an owned socket
    // at this pathname is from a prior supervisor, never another live owner.
    await rm(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
  return {
    path,
    opened: () => chmod(path, 0o600),
    closed: () => rmdir(directory).catch(() => {}),
  };
}

const pipeRecordSchema = z
  .object({
    version: z.literal(1),
    pipe: z.string().regex(/^\\\\\.\\pipe\\omnesis-desktop-[a-f0-9-]{36}$/u),
  })
  .strict();
const pipeRecordPath = (profile: DesktopProfile) =>
  join(profile.configDir, "runtime-owner", "control.json");

/**
 * The name is unguessable and recorded only inside the private profile, so a client that found it
 * there reaches this listener. The caller's runtime lease makes the record single-writer.
 */
function pipeListener(profile: DesktopProfile): ControlListener {
  const pipe = `\\\\.\\pipe\\omnesis-desktop-${randomUUID()}`;
  return {
    path: pipe,
    opened: () =>
      atomicWriteFile(pipeRecordPath(profile), JSON.stringify({ version: 1, pipe }), {
        mode: 0o600,
      }),
    closed: () => rm(pipeRecordPath(profile), { force: true }).catch(() => {}),
  };
}

/** Null when no service has published an endpoint. */
async function clientPath(profile: DesktopProfile): Promise<string | null> {
  const endpoint = desktopControlEndpoint(profile);
  if (endpoint.kind === "socket") return endpoint.path;
  try {
    return pipeRecordSchema.parse(JSON.parse(await readFile(pipeRecordPath(profile), "utf8"))).pipe;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

export async function startDesktopDaemonControl(
  profile: DesktopProfile,
  options: {
    stop(): void;
    drained: Promise<void>;
    restartCollector?(signal: AbortSignal): Promise<DesktopCollectorRestartResult>;
    /** Why the library's last start failed, until one succeeds. */
    startFailure?(): StartFailure | undefined;
  },
): Promise<{ close(): Promise<void> }> {
  const endpoint = desktopControlEndpoint(profile);
  const listener =
    endpoint.kind === "socket"
      ? await socketListener(endpoint.directory, endpoint.path)
      : pipeListener(profile);
  const sockets = new Map<Socket, boolean>();
  let stopping = false;
  const server = createServer((socket) => {
    sockets.set(socket, false);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(CONTROL_TIMEOUT_MS, () => socket.destroy());
    let bytes = Buffer.alloc(0);
    let accepted = false;
    socket.on("data", (chunk: Buffer) => {
      if (accepted || bytes.length + chunk.length > 256) {
        socket.destroy();
        return;
      }
      bytes = Buffer.concat([bytes, chunk]);
      if (!bytes.includes(10)) return;
      const restart =
        JSON.stringify({ command: "restartCollector", instance: profile.instance }) + "\n";
      if (bytes.toString("utf8") === restart && options.restartCollector && !stopping) {
        accepted = true;
        const abort = new AbortController();
        socket.once("close", () => abort.abort());
        const operation = AbortSignal.any([abort.signal, AbortSignal.timeout(CONTROL_TIMEOUT_MS)]);
        void Promise.resolve()
          .then(() => options.restartCollector!(operation))
          .then(
            (result) => socket.end(JSON.stringify(result) + "\n"),
            () => socket.end('{"error":"COLLECTOR_RESTART_UNAVAILABLE"}\n'),
          );
        return;
      }
      if (bytes.toString("utf8") === START_FAILURE_COMMAND) {
        accepted = true;
        socket.end(JSON.stringify({ startFailure: options.startFailure?.() ?? null }) + "\n");
        return;
      }
      if (bytes.toString("utf8") !== STOP_COMMAND) {
        socket.destroy();
        return;
      }
      accepted = true;
      sockets.set(socket, true);
      if (!stopping) {
        stopping = true;
        try {
          options.stop();
        } catch {
          socket.destroy();
          return;
        }
      }
      void options.drained.then(
        () => socket.end(STOPPED_REPLY, () => socket.destroy()),
        () => socket.destroy(),
      );
    });
  });
  server.maxConnections = 4;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listener.path, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  try {
    await listener.opened();
  } catch (error) {
    server.close();
    throw error;
  }
  // An error after registration must not crash a daemon while it is draining.
  server.on("error", () => {});
  return {
    async close() {
      for (const [socket, accepted] of sockets) if (!accepted) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await listener.closed();
    },
  };
}

/** Whether a service of this profile accepts requests now. */
export async function desktopDaemonListening(profile: DesktopProfile): Promise<boolean> {
  const path = await clientPath(profile);
  if (path === null) return false;
  return new Promise((resolve) => {
    const socket = createConnection({ path });
    const settle = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

const startFailureSchema = z.object({
  startFailure: z.enum(["settings", "damaged", "forbidden", "full", "newer"]),
});

/** Undefined when the service knows no reason, does not know the question, or does not run. */
export async function desktopDaemonStartFailure(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<StartFailure | undefined> {
  const path = await clientPath(profile).catch(() => null);
  if (path === null) return undefined;
  const operation = AbortSignal.any([signal, AbortSignal.timeout(START_FAILURE_TIMEOUT_MS)]);
  return new Promise((resolve) => {
    const socket = createConnection({ path, signal: operation });
    let response = "";
    socket.once("connect", () => socket.write(START_FAILURE_COMMAND));
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString("utf8");
      if (response.length > 256) socket.destroy();
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      try {
        resolve(startFailureSchema.parse(JSON.parse(response)).startFailure);
      } catch {
        resolve(undefined);
      }
    });
  });
}

/** Success acknowledges completed draining, never a PID lookup or a signal sent. */
export async function stopDesktopDaemon(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted();
  const path = await clientPath(profile);
  if (path === null) return false;
  const operation = AbortSignal.any([signal, AbortSignal.timeout(CONTROL_TIMEOUT_MS)]);
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection({ path, signal: operation });
    let response = Buffer.alloc(0);
    socket.once("connect", () => socket.write(STOP_COMMAND));
    socket.on("data", (chunk: Buffer) => {
      if (response.length + chunk.length > STOPPED_REPLY.length) {
        socket.destroy(new Error("The desktop service returned an invalid stop response"));
        return;
      }
      response = Buffer.concat([response, chunk]);
    });
    socket.once("end", () => {
      socket.destroy();
      if (response.toString("utf8") === STOPPED_REPLY) resolve(true);
      else reject(new Error("The desktop service did not confirm that it stopped"));
    });
    socket.once("error", (error) => {
      if (hasCode(error, "ENOENT") || hasCode(error, "ECONNREFUSED")) resolve(false);
      else reject(error);
    });
  });
}
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

const collectorRestartSchema = z
  .object({
    kind: z.literal("desktopCollectorRestart"),
    status: z.literal("ready"),
    deviceId: z.string().uuid(),
    permissionRecheckRequired: z.literal(true),
  })
  .strict();

/** No daemon start, pairing or gateway restart is implicit in this request. */
export async function restartDesktopCollector(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<DesktopCollectorRestartResult> {
  signal.throwIfAborted();
  const path = await clientPath(profile);
  if (path === null)
    throw new Error("The owned collector could not be reached; check collection again");
  const operation = AbortSignal.any([signal, AbortSignal.timeout(CONTROL_TIMEOUT_MS)]);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path, signal: operation });
    let response = Buffer.alloc(0);
    socket.once("connect", () =>
      socket.write(
        JSON.stringify({ command: "restartCollector", instance: profile.instance }) + "\n",
      ),
    );
    socket.on("data", (chunk: Buffer) => {
      if (response.length + chunk.length > 512) {
        socket.destroy(new Error("Invalid collector restart response"));
        return;
      }
      response = Buffer.concat([response, chunk]);
    });
    socket.once("end", () => {
      socket.destroy();
      try {
        resolve(collectorRestartSchema.parse(JSON.parse(response.toString("utf8"))));
      } catch {
        reject(new Error("The owned collector did not confirm readiness; check collection again"));
      }
    });
    socket.once("error", () =>
      reject(new Error("The owned collector could not be reached; check collection again")),
    );
  });
}
