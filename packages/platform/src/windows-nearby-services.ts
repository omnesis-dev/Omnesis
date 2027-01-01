// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { privateFileInvocation, privateFileResultBytes } from "./windows-private-file-operation.js";
import { runWindowsOwnedProcess } from "./windows-owned-process.js";

/** One DNS record somebody on the local network announced. None of it is verified. */
export type WindowsNearbyRecord =
  | { name: string; type: "PTR" | "A"; data: string }
  | { name: string; type: "SRV"; data: { port: number; target: string } }
  | { name: string; type: "TXT"; data: string[] };

/** Starting the worker, on top of the time it searches. */
const START_MS = 10_000;

function nearbyRecord(entry: unknown): WindowsNearbyRecord[] {
  const { name, type, data } = (entry ?? {}) as Record<string, unknown>;
  if (typeof name !== "string") return [];
  if (type === "PTR" || type === "A") return typeof data === "string" ? [{ name, type, data }] : [];
  if (type === "TXT")
    return Array.isArray(data) && data.every((item) => typeof item === "string")
      ? [{ name, type, data }]
      : [];
  if (type !== "SRV") return [];
  const { port, target } = (data ?? {}) as Record<string, unknown>;
  return typeof port === "number" && typeof target === "string"
    ? [{ name, type, data: { port, target } }]
    : [];
}

export function windowsNearbyRecords(bytes: Buffer): WindowsNearbyRecord[] {
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(value)) throw new Error("Windows described the services in an unknown way");
  return value.flatMap(nearbyRecord);
}

/** Records about services of a type such as `_name._tcp.local`, received within `searchMs`. */
export async function findWindowsNearbyRecords(
  type: string,
  searchMs: number,
  signal: AbortSignal,
): Promise<WindowsNearbyRecord[]> {
  const run = privateFileInvocation(
    { action: "nearby-services", type, milliseconds: searchMs },
    undefined,
    true,
    searchMs + START_MS,
  );
  return windowsNearbyRecords(
    privateFileResultBytes(
      await runWindowsOwnedProcess(run, run.input, { timeoutMs: run.timeoutMs, signal }),
    ),
  );
}
