// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { collect, packetCommand, spend } from "../../../brain-life/packet-study.mts";

const argv = ["live", "dev", "/trial", "/guard"];
it("limits a manual study to explicit, guarded, bounded calls", () => {
  expect(packetCommand(argv, {}).limit).toBe(1);
  expect(packetCommand([...argv, "64"], {}).limit).toBe(64);
  expect(packetCommand(["dry", "holdout", "/trial"], {}).stage).toBe("dry");
  for (const args of [
    argv.slice(0, 3),
    [...argv, "0"],
    [...argv, "65"],
    ["live", "dev", "/trial", "name"],
    ["dry", "holdout", "../a"],
  ])
    expect(() => packetCommand(args, {})).toThrow();
  for (const env of [{ CI: "true" }, { VITEST: "1" }, { NODE_ENV: "test" }])
    expect(() => packetCommand(argv, env)).toThrow();
});

function fixture() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "forecast-study-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "study");
  const plan = {
    version: "survey",
    source: () => "frozen",
    packets: ["a", "b", "c"].map((id) => ({
      id,
      system: "guess",
      input: id,
      schema: {},
      validate: (x) => {
        if (typeof x?.page !== "string") throw Error("invalid");
        return x.page;
      },
    })),
  };
  const answer = (text) => ({ text, inputTokens: 17, cachedTokens: 23, outputTokens: 5 });
  const run = vi.fn(async (_system, input) => answer(JSON.stringify({ page: input })));
  const check = vi.fn(async () => 0);
  const stamp = "d".repeat(64);
  const driver = {
    drive: async (_, fn) => fn(run, check, new AbortController().signal, stamp),
    catalog: async () => stamp,
    guard: () => "same",
  };
  const go = (stage, limit = 3) =>
    collect({ stage, root, split: "dev", guard: "/guard", limit }, plan, driver);
  return { root, plan, go, run, check, driver, answer };
}
it("retains bad output and a lost meter, resumes only unreserved work", async () => {
  const { go, run, check, answer } = fixture();
  await go("dry");
  expect(run).not.toHaveBeenCalled();
  run.mockResolvedValueOnce(answer("{}")).mockRejectedValueOnce(Error("lost"));
  await expect(go("live")).rejects.toThrow(/failed/);
  const { rows } = await go("report");
  expect(rows.map((r) => r.failure)).toEqual(["invalid", "model", undefined]);
  expect(spend(rows)).toMatchObject({
    started: 2,
    failures: 2,
    input: 40,
    output: 5,
    unmetered: 1,
  });
  const final = await go("live");
  expect(final.rows[2].output).toBe("c");
  await go("live");
  expect(check).toHaveBeenCalledTimes(3);
  expect(run).toHaveBeenCalledTimes(3);
});
it("stops on a denied call, changed catalogue, modified source, altered packets or a missing seal", async () => {
  const { go, run, check, driver, plan, root } = fixture();
  await go("dry");
  check.mockResolvedValueOnce(1);
  await expect(go("live")).rejects.toThrow(/Guard/);
  expect(run).not.toHaveBeenCalled();
  await go("live", 1);
  plan.packets[0].input = "change";
  await expect(go("live")).rejects.toThrow(/Unsealed/);
  plan.packets[0].input = "a";
  plan.source = () => "changed";
  await expect(go("report")).rejects.toThrow(/Changed/);
  plan.source = () => "frozen";
  driver.catalog = async () => "c".repeat(64);
  await expect(go("live")).rejects.toThrow(/guard/);
  rmSync(join(root, "0.start"));
  await expect(go("report")).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});
it("never lets a rewritten result, additional file or duplicate id through", async () => {
  for (const file of ["0.result", "bonus"]) {
    const { go, root } = fixture();
    await go("dry");
    await go("live");
    writeFileSync(join(root, file), "{}");
    await expect(go("report")).rejects.toThrow();
  }
  const { go, plan } = fixture();
  plan.packets[0].id = "b";
  await expect(go("dry")).rejects.toThrow();
});

it("rejects a different upstream guard before any reader reservation, including on resume", async () => {
  const { root, plan, go, driver, run, check } = fixture();
  const attempt = (stage, expected) =>
    collect({ stage, root, split: "dev", guard: "/guard", limit: 1 }, plan, driver, expected);
  await go("dry");
  await expect(attempt("live", "another")).rejects.toThrow(/guard/);
  expect(run).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
  driver.guard = () => "fresh";
  const first = await go("live", 1);
  expect(first.rows.filter((r) => r.reserved)).toHaveLength(1);
  await expect(attempt("report", "another")).rejects.toThrow(/guard/);
  await expect(attempt("live", "another")).rejects.toThrow(/guard/);
  const next = await attempt("live", first.guard);
  expect(next.rows.filter((r) => r.reserved)).toHaveLength(2);
  expect(run).toHaveBeenCalledTimes(2);
});
