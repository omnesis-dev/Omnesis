// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { privateFileInvocation, privateFileResultBytes } from "./windows-private-file-operation.js";
import { runWindowsOwnedProcess } from "./windows-owned-process.js";

/** What a computer on the local network says about a service. None of it is verified. */
export interface WindowsNearbyService {
  host: string;
  port: number;
  addresses: string[];
  text: Record<string, string>;
}

/** Starting the worker, on top of the time it searches. */
const START_MS = 10_000;

export function windowsNearbyServicesResult(bytes: Buffer): WindowsNearbyService[] {
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(value)) throw new Error("Windows described the services in an unknown way");
  return value.flatMap((entry: unknown) => {
    const { host, port, addresses, text } = (entry ?? {}) as Record<string, unknown>;
    if (
      typeof host !== "string" ||
      typeof port !== "number" ||
      !Array.isArray(addresses) ||
      !addresses.every((address) => typeof address === "string") ||
      typeof text !== "object" ||
      text === null ||
      !Object.values(text).every((item) => typeof item === "string")
    )
      return [];
    return [{ host, port, addresses, text: text as Record<string, string> }];
  });
}

/** Services of a type such as `_name._tcp.local`, found within `searchMs`. */
export async function findWindowsNearbyServices(
  type: string,
  searchMs: number,
  signal: AbortSignal,
): Promise<WindowsNearbyService[]> {
  const run = privateFileInvocation(
    { action: "nearby-services", type, milliseconds: searchMs },
    undefined,
    true,
    searchMs + START_MS,
  );
  return windowsNearbyServicesResult(
    privateFileResultBytes(
      await runWindowsOwnedProcess(run, run.input, { timeoutMs: run.timeoutMs, signal }),
    ),
  );
}
