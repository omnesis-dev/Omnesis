// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hostname, networkInterfaces } from "node:os";
import { parentPort } from "node:worker_threads";

// Interface enumeration may block in the operating system; it never runs on the gateway loop.
let interfaces: ReturnType<typeof networkInterfaces> = {};
let interfaceError: string | undefined;
try {
  interfaces = networkInterfaces();
} catch (error) {
  // A failed interface lookup must not hide independent mDNS and tailnet identities.
  interfaceError = error instanceof Error ? error.message : String(error);
}
parentPort!.postMessage({ interfaces, hostname: hostname(), interfaceError });
