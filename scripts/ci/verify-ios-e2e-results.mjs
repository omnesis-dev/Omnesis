// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { isEntryScript } from "../lib/is-entry-script.mjs";

// Usage: verify-ios-e2e-results.mjs <report> [--capture <source> <fixture>] <suite source>...

/** Verify each selected XCTest class independently, including intentional opt-in skips. */
export function verifyIOSE2EResults(report, suites) {
  if (!Array.isArray(report.testNodes)) throw new Error("Missing XCTest test tree");
  const results = new Map(Object.keys(suites).map((name) => [name, new Map()]));
  function visit(node, suite) {
    const matched = Object.keys(suites).find(
      (name) => node.name === name || node.name?.endsWith(`.${name}`),
    );
    suite = matched ?? suite;
    if (node.nodeType === "Test Case" && suite) {
      const name = node.name.replace(/\(\)$/, "");
      const cases = results.get(suite);
      if (cases.has(name)) throw new Error(`Duplicate XCTest case in ${suite}`);
      cases.set(name, node.result);
    }
    for (const child of node.children ?? []) visit(child, suite);
  }
  for (const node of report.testNodes) visit(node);
  return Object.entries(suites).map(([suite, expected]) => {
    const cases = results.get(suite);
    if (!expected.names.length || cases.size !== expected.names.length)
      throw new Error(`Incomplete XCTest class: ${suite}`);
    for (const name of expected.names) {
      if (cases.get(name) !== expected.result)
        throw new Error(`Unexpected XCTest outcome in ${suite}/${name}`);
    }
    return `${suite}: ${cases.size} ${expected.result.toLowerCase()}`;
  });
}

if (isEntryScript(import.meta.url)) {
  const [reportPath, ...rest] = process.argv.slice(2);
  const [captureSource, captureFixture] = rest[0] === "--capture" ? rest.splice(0, 3).slice(1) : [];
  const names = (source) =>
    [...readFileSync(source, "utf8").matchAll(/^\s*func (test\w*)\s*\(/gm)].map(
      (match) => match[1],
    );
  const suites = Object.fromEntries(
    rest.map((source) => [basename(source, ".swift"), { names: names(source), result: "Passed" }]),
  );
  if (captureSource) {
    let captureEnabled = false;
    try {
      const fixture = JSON.parse(readFileSync(captureFixture, "utf8"));
      if (typeof fixture.enabled !== "boolean") throw new Error("Invalid capture opt-in");
      captureEnabled = fixture.enabled;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    suites.RealtimeAudioCaptureDeviceTests = {
      names: names(captureSource),
      result: captureEnabled ? "Passed" : "Skipped",
    };
  }
  const messages = verifyIOSE2EResults(JSON.parse(readFileSync(reportPath, "utf8")), suites);
  for (const message of messages) console.log(message);
}
