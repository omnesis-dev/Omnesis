// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { verifyIOSE2EResults } from "./verify-ios-e2e-results.mjs";

const suite = (name, results) => ({
  name,
  nodeType: "Test Suite",
  children: Object.entries(results).map(([name, result]) => ({
    name: `${name}()`,
    nodeType: "Test Case",
    result,
  })),
});
const report = (gateway, capture) => ({
  testNodes: [
    suite("GatewayLiveE2ETests", gateway),
    suite("RealtimeAudioCaptureDeviceTests", capture),
  ],
});
const expected = (capture = "Skipped") => ({
  GatewayLiveE2ETests: { names: ["testGateway"], result: "Passed" },
  RealtimeAudioCaptureDeviceTests: { names: ["testCapture"], result: capture },
});

describe("iOS E2E class results", () => {
  it("accepts gateway coverage with hardware probes intentionally disabled", () => {
    expect(
      verifyIOSE2EResults(
        report({ testGateway: "Passed" }, { testCapture: "Skipped" }),
        expected(),
      ),
    ).toEqual(["GatewayLiveE2ETests: 1 passed", "RealtimeAudioCaptureDeviceTests: 1 skipped"]);
  });
  it("requires real capture tests to pass when explicitly enabled", () => {
    expect(
      verifyIOSE2EResults(
        report({ testGateway: "Passed" }, { testCapture: "Passed" }),
        expected("Passed"),
      ),
    ).toHaveLength(2);
    expect(() =>
      verifyIOSE2EResults(
        report({ testGateway: "Passed" }, { testCapture: "Skipped" }),
        expected("Passed"),
      ),
    ).toThrow();
  });
  it("cannot hide a skipped gateway test behind a passed capture test", () => {
    expect(() =>
      verifyIOSE2EResults(
        report({ testGateway: "Skipped" }, { testCapture: "Passed" }),
        expected(),
      ),
    ).toThrow();
  });
  it("rejects missing, duplicate, failed and unknown test outcomes", () => {
    for (const result of ["Failed", "unknown", "Expected Failure"]) {
      expect(() =>
        verifyIOSE2EResults(
          report({ testGateway: result }, { testCapture: "Skipped" }),
          expected(),
        ),
      ).toThrow();
    }
    expect(() => verifyIOSE2EResults({ testNodes: [] }, expected())).toThrow();
    const duplicate = report({ testGateway: "Passed" }, { testCapture: "Skipped" });
    duplicate.testNodes[0].children.push(duplicate.testNodes[0].children[0]);
    expect(() => verifyIOSE2EResults(duplicate, expected())).toThrow();
  });
  it("holds every gateway source it is given to its own tests", () => {
    const directory = mkdtempSync(join(tmpdir(), "ios-e2e-results-"));
    try {
      const file = (name, content) => {
        const path = join(directory, name);
        writeFileSync(path, content);
        return path;
      };
      const written = report({ testGateway: "Passed" }, { testCapture: "Skipped" });
      written.testNodes.push(suite("GatewayLiveE2EOtherTests", { testOther: "Passed" }));
      const args = (results) => [
        fileURLToPath(new URL("./verify-ios-e2e-results.mjs", import.meta.url)),
        file("report.json", JSON.stringify(results)),
        "--capture",
        file("RealtimeAudioCaptureDeviceTests.swift", "    func testCapture() async {}\n"),
        join(directory, "no-capture-fixture.json"),
        file("GatewayLiveE2ETests.swift", "    func testGateway() async throws {}\n"),
        file("GatewayLiveE2EOtherTests.swift", "    func testOther() async throws {}\n"),
      ];
      expect(execFileSync(process.execPath, args(written), { encoding: "utf8" })).toContain(
        "GatewayLiveE2EOtherTests: 1 passed",
      );
      const additional = (result) => [
        args(written)[0],
        file(
          "share.json",
          JSON.stringify({ testNodes: [suite("ShareJourneyTests", { testSystemShare: result })] }),
        ),
        file("ShareJourneyTests.swift", "    func testSystemShare() throws {}\n"),
      ];
      expect(execFileSync(process.execPath, additional("Passed"), { encoding: "utf8" })).toContain(
        "ShareJourneyTests: 1 passed",
      );
      expect(spawnSync(process.execPath, additional("Skipped")).status).not.toBe(0);
      written.testNodes.pop();
      expect(spawnSync(process.execPath, args(written)).status).not.toBe(0);

      const screens = file("LiveUITests.swift", "    func testScreen() throws {}\n");
      const verifyScreens = (result) => {
        const report = JSON.stringify({
          testNodes: [suite("LiveUITests", { testScreen: result })],
        });
        const [script] = args(written);
        return spawnSync(process.execPath, [script, file("ui.json", report), screens]).status;
      };
      expect(verifyScreens("Passed")).toBe(0);
      expect(verifyScreens("Skipped")).not.toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
