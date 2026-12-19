// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// CoreSimulator can report a booted phone before Xcode discovers it for a
// scheme. Wait for the selected destination without retrying any test run.
import { execFileSync, spawnSync } from "node:child_process";
import { isEntryScript } from "../lib/is-entry-script.mjs";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Longest one Xcode query may run. A healthy cold query on a hosted runner takes up to 160 s. */
const PROBE_TIMEOUT_MS = 300_000;

function execute(command, args, timeout) {
  const options = {
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  };
  // simctl is a JSON boundary; Xcode's human-readable inventory can use either
  // output stream, and both carry useful diagnostics when discovery fails.
  if (command !== "xcodebuild") return execFileSync(command, args, options);
  const result = spawnSync(command, args, options);
  if (result.error || result.status !== 0) {
    throw Object.assign(result.error ?? new Error(`xcodebuild exited with ${result.status}`), {
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }
  return [result.stdout, result.stderr].filter(Boolean).join("\n");
}

function fields(text, separator) {
  // Xcode values can contain commas, e.g. Designed for [iPad,iPhone].
  // Only a comma followed by another key starts a new inventory field.
  const parts = separator === ":" ? text.split(/,\s*(?=[A-Za-z]+\s*:)/) : text.split(",");
  return Object.fromEntries(
    parts.map((part) => {
      const index = part.indexOf(separator);
      if (index < 1) throw new Error(`Invalid iOS destination field: ${part}`);
      return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
    }),
  );
}

function eligible(output, requested) {
  let available = false;
  for (const line of output.split("\n")) {
    // Xcode 27.1 renamed the headings: "Available"/"Ineligible destinations
    // for" became "Destinations compatible/incompatible with".
    if (/^\s*(?:Available destinations for|Destinations compatible with) /.test(line)) {
      available = true;
      continue;
    }
    if (/^\s*(?:Ineligible destinations for|Destinations incompatible with) /.test(line)) {
      available = false;
    }
    const row = available && line.match(/^\s*\{(.*)\}\s*$/);
    if (!row) continue;
    const device = fields(row[1], ":");
    if (device.platform !== "iOS Simulator" || !UUID.test(device.id ?? "")) continue;
    if (
      Object.entries(requested).every(([key, value]) =>
        key === "id"
          ? device.id.toLowerCase() === value.toLowerCase()
          : key === "OS"
            ? device.OS?.replace(/(?:\.0)+$/, "") === value.replace(/(?:\.0)+$/, "")
            : device[key] === value,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Waits until Xcode lists `destination` for the app's scheme, or for the
 * `-project` and `-scheme` that `packageFlags` names instead. The other
 * parameters are process and clock seams, to verify bounded discovery without
 * Xcode.
 */
export function waitForIOSDestination({
  destination,
  packageFlags = [],
  run = execute,
  now = Date.now,
  // Block in-process: a `sleep` child can miss its own spawn timeout on a
  // runner busy booting the simulator, which would abort discovery itself.
  wait = (milliseconds) =>
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds),
  // Room for a query that hangs to be killed and followed by a healthy cold one.
  timeoutMs = 2 * PROBE_TIMEOUT_MS,
  log = (text) => process.stderr.write(`${text}\n`),
} = {}) {
  const requested = fields(destination ?? "", "=");
  if (
    requested.platform !== "iOS Simulator" ||
    (!requested.id && !requested.name) ||
    (requested.id && !UUID.test(requested.id)) ||
    Object.keys(requested).some((key) => !["platform", "id", "name", "OS", "arch"].includes(key))
  ) {
    throw new Error(
      `Expected an iOS Simulator destination with an actual id or name: ${destination}`,
    );
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("Invalid destination timeout");
  const deadline = now() + timeoutMs;
  if (requested.OS === "latest") {
    // Resolve from installed runtimes, not the incomplete Xcode destination
    // list: an older phone becoming visible must not satisfy OS=latest.
    const inventory = JSON.parse(run("xcrun", ["simctl", "list", "runtimes", "--json"], timeoutMs));
    const latest = (inventory.runtimes ?? [])
      .filter(
        (runtime) =>
          runtime.isAvailable === true &&
          runtime.identifier?.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-") &&
          /^\d+(?:\.\d+)*$/.test(runtime.version ?? ""),
      )
      .sort((left, right) => right.version.localeCompare(left.version, "en", { numeric: true }))[0];
    if (!latest) throw new Error("No available iOS runtime for OS=latest");
    requested.OS = latest.version;
    log(`Resolved OS=latest to installed iOS ${requested.OS}.`);
  }
  const args = [
    ...(packageFlags.includes("-project") ? [] : ["-project", "Omnesis.xcodeproj"]),
    ...(packageFlags.includes("-scheme") ? [] : ["-scheme", "Omnesis"]),
    "-showdestinations",
    ...packageFlags,
  ];
  let inventory = "No destination inventory returned.";
  log(`Waiting for Xcode destination ${destination} (timeout ${timeoutMs / 1000}s).`);
  while (now() < deadline) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    const probeBudget = Math.min(PROBE_TIMEOUT_MS, remainingMs);
    let probeOutput;
    try {
      probeOutput = run("xcodebuild", args, probeBudget);
      inventory = probeOutput;
      if (now() <= deadline && eligible(inventory, requested)) {
        log(`Xcode destination ready: ${destination}.`);
        return;
      }
    } catch (error) {
      inventory = [probeOutput, error.stdout, error.stderr, error.message]
        .filter(Boolean)
        .join("\n");
    }
    const remaining = deadline - now();
    if (remaining > 0) wait(Math.min(2000, remaining));
  }
  log(`Last Xcode destination inventory:\n${inventory}`);
  throw new Error(
    `Xcode did not discover eligible destination ${destination} within ${timeoutMs / 1000}s`,
  );
}

if (isEntryScript(import.meta.url)) {
  try {
    waitForIOSDestination({ destination: process.argv[2], packageFlags: process.argv.slice(3) });
  } catch (error) {
    process.stderr.write(`iOS destination discovery failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
