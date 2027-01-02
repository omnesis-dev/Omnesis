// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Import only the data-free boundaries. Never load real qualification
// inputs, the worker, the bridge, or a question library in this suite.
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  admission,
  assertCleanRevision,
  backup,
  command,
  exclusive,
  freezeGuard,
  sealResult,
  verifyResultSeal,
} from "../../../brain-life/qualification-custody.mts";
import {
  assignments,
  captureQueue,
  judgmentGuard,
  Pause,
  gatewayRows,
  phase,
  roster,
  verifyImage,
} from "../../../brain-life/qualification-plan.mts";
import { aggregate } from "../../../brain-life/qualification-report.mts";

// The quota guard's profile needs an absolute HOME, which Windows does not set.
beforeEach(() => {
  if (!process.env.HOME) vi.stubEnv("HOME", homedir());
});

const head = "a".repeat(40);
// Canonical absolute paths on this platform: a bare "/x" is not one on Windows.
const live = ["live", resolve("/private/fiction"), head, resolve("/private/quota")];
function scratch() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "fictional-qualification-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

it("has no test, partial, puppet or unguarded live entry point", () => {
  expect(command(live, {}).candidate).toBe(head);
  expect(command(["report", live[1], head], {}).guard).toBeUndefined();
  for (const args of [
    ["dry", ...live.slice(1)],
    live.slice(0, 3),
    [...live, "one"],
    ["live", "relative", head, live[3]],
    ["live", live[1], "HEAD", live[3]],
    ["freeze", live[1], head, "local"],
    ["report", ...live.slice(1)],
  ])
    expect(() => command(args, {})).toThrow();
  for (const env of [{ VITEST: "1" }, { CI: "1" }, { NODE_ENV: "test" }])
    expect(() => command(live, env)).toThrow();
});

it("refuses revision drift, local edits and untracked inputs before reservations", async () => {
  let current = head;
  const check = (dirty = "") =>
    assertCleanRevision(
      head,
      () => current,
      () => dirty,
    );
  expect(check).not.toThrow();
  for (const dirty of ["M  staged", " M modified", "?? other"])
    expect(() => check(dirty)).toThrow();
  const drift = () => {
    current = "b".repeat(40);
    return "";
  };
  expect(() => assertCleanRevision(head, () => current, drift)).toThrow();
  const signal = new AbortController().signal;
  let runs = 0;
  const quota = judgmentGuard(check, async (stop) => {
    expect(stop).toBe(signal);
    runs++;
    drift();
    return 0;
  });
  await expect(quota(signal)).rejects.toThrow(/candidate/);
  expect(runs).toBe(0);
  current = head;
  await expect(quota(signal)).rejects.toThrow(/candidate/);
  expect(runs).toBe(1);
  current = head;
  for (const exit of [1, null])
    await expect(judgmentGuard(check, async () => exit)(signal)).rejects.toBeInstanceOf(Pause);
  await expect(judgmentGuard(check, async () => 0)(signal)).resolves.toBe(0);
});

it("refuses missing, duplicated and equally sized substitute rosters before capture", () => {
  expect(roster.map(([, size]) => size)).toEqual([28, 33, 15, 18, 100]);
  const empty = () => [];
  expect(() => assignments(empty)).toThrow();
  const madeUp = (id) => ({
    id,
    kind: "absent",
    question: "Where is the sail?",
    answer: "Unknown.",
    evidence: [],
    holdout: true,
  });
  expect(() => assignments(() => Array.from({ length: 28 }, () => madeUp("same")))).toThrow();
  expect(() => assignments(() => Array.from({ length: 28 }, (_, i) => madeUp("fake" + i)))).toThrow(
    /assignment/,
  );
});

it("checks every visible record before ranking and strips evaluator-only fields", () => {
  const row = {
    id: "record",
    title: "Ridge pulley",
    content: "Replace the fibre rope.",
    created: "2025-02-01",
    updated: "2025-02-03",
  };
  const probe = { asOf: row.updated, originals: 1, gold: [{ id: row.id, anchor: "fibre rope" }] };
  expect(() => verifyImage([row], probe)).not.toThrow();
  for (const rows of [
    [],
    [row, row],
    [{ ...row, content: "New revision" }],
    [{ ...row, updated: "invalid" }],
    [row, { ...row, id: "irrelevant", updated: "2025-02-04" }],
  ])
    expect(() => verifyImage(rows, { ...probe, originals: rows.length })).toThrow();
  const supplied = {
    ...row,
    hidden: true,
    deleted: "2025-09-30",
    answer: "never supply",
    gold: probe.gold,
  };
  const [visible] = gatewayRows([supplied]);
  expect(visible).toEqual(row);
  visible.content = "changed in another sandbox";
  expect(gatewayRows([supplied])).toEqual([row]);
});

it("rejects a changed quota profile on resume even with an unchanged guard", async () => {
  const dir = scratch();
  const root = join(dir, "new");
  const guard = join(dir, "guard");
  const config = command(["live", root, head, guard], {});
  writeFileSync(guard, "inert fixture", { mode: 0o700 });
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("HOME", "/fictional/home");
  vi.stubEnv("CODEX_HOME", "/fictional/profile");
  const pinned = freezeGuard(config);
  await exclusive(root, true, async (location) => {
    const admit = admission(config, location, pinned);
    vi.stubEnv("CODEX_HOME", "/fictional/other");
    expect(admit).toThrow(/custody/);
    vi.stubEnv("CODEX_HOME", undefined);
    expect(admit).toThrow(/custody/);
    vi.stubEnv("CODEX_HOME", "/fictional/profile");
    vi.stubEnv("HOME", "/fictional/other");
    expect(admit).toThrow(/custody/);
  });
});

it("holds one scratch lock, binds the guard and refuses forks or repeat reservations", async () => {
  const dir = scratch();
  const root = join(dir, "new");
  const guard = join(dir, "guard");
  const config = command(["live", root, head, guard], {});
  writeFileSync(guard, "inert fixture", { mode: 0o700 });
  const pinned = freezeGuard(config);
  const marker = join(dir, "marker");
  writeFileSync(marker, "first", { mode: 0o600 });
  await exclusive(root, true, async (location) => {
    expect(readdirSync(root).sort()).toEqual(["reservations", "run.lock"]);
    await expect(exclusive(root, false, async () => {})).rejects.toThrow();
    writeFileSync(guard, "changed");
    expect(admission(config, location, pinned)).toThrow(/custody/);
    backup(root, "one", "case", marker);
    expect(() => backup(root, "one", "case", marker)).toThrow();
    expect(() => backup(root, "two", "case", marker, true)).toThrow();
  });
  await expect(exclusive(root, true, async () => {})).rejects.toThrow();
  await exclusive(root, false, async () => {
    backup(root, "one", "case", marker, true);
    writeFileSync(marker, "second");
    expect(() => backup(root, "one", "case", marker, true)).toThrow();
  });
  symlinkSync(root, join(dir, "copy"));
  await expect(exclusive(join(dir, "copy"), false, async () => {})).rejects.toThrow();
  if (process.platform !== "win32") {
    chmodSync(root, 0o755);
    await expect(exclusive(root, false, async () => {})).rejects.toThrow();
  }
});

it.each(["result", "grade-result"])(
  "cannot reclassify a sealed %s as interrupted or replace it with another result",
  async (suffix) => {
    const root = join(scratch(), "new");
    await exclusive(root, true, async () => {
      const path = join(root, "case." + suffix + ".json");
      const verify = (split = "north") => {
        const unused = new Set(readdirSync(join(root, "reservations")));
        verifyResultSeal(root, split, path, unused);
        expect(unused.size).toBe(0);
      };
      // An interrupted attempt has no completion. Either half alone fails.
      verify();
      writeFileSync(path, "terminal failure", { mode: 0o600 });
      expect(verify).toThrow(/result or seal/);
      const seal = sealResult(root, "north", path);
      verify();
      expect(() => verify("south")).toThrow(/result or seal/);
      expect(() => sealResult(root, "north", path)).toThrow();
      writeFileSync(path, "substituted verdict");
      expect(verify).toThrow(/Changed qualification receipt/);
      rmSync(path);
      expect(verify).toThrow(/result or seal/);
      writeFileSync(path, "terminal failure", { mode: 0o600 });
      verify();
      rmSync(seal);
      expect(verify).toThrow(/result or seal/);
    });
  },
);

const data = [
  ["north", "private-a", "graded", undefined],
  ["north", "private-b", "failed", "quota"],
  ["south", "private-c", "interrupted", "chatInterrupted"],
  ["south", "private-d", "gradeFailed", "invalidGrade"],
  ["south", "private-e", "gradeInterrupted", "gradeInterrupted"],
].map(([split, id, state, failure], i) => ({
  split,
  id,
  state,
  failure,
  dry: state.startsWith("grade"),
  verdict: !i ? "correct" : undefined,
  kind: i === 2 ? "absent" : "fact",
  required: i === 2 ? 0 : 2,
  delivered: state.startsWith("grade"),
  correct: !i,
  grounded: !i,
  strict: !i,
  proof: !i,
  read: !i,
  quoted: !i,
  found: i ? 0 : 2,
  quotedAnchors: i ? 0 : 2,
  chatMs: i ? null : 33,
  reason: "private-reason",
  question: "private-question",
}));
const expected = data.map(({ split, id }) => ({ split, id }));

it("allows only an ordered capture prefix followed by an ordered judgment prefix", () => {
  const empty = data.map((r) => ({ ...r, state: "unattempted", dry: false }));
  expect(phase(expected, empty)).toBe("capture");
  const ungraded = { ...data[0], state: "ungraded", dry: false };
  expect(phase(expected, [ungraded, ...empty.slice(1)])).toBe("capture");
  expect(() => phase(expected, [data[0], ...empty.slice(1)])).toThrow();
  expect(() => phase(expected, [empty[0], ...data.slice(1)])).toThrow();
  expect(() => phase(expected, [ungraded, ...data.slice(1)])).toThrow();
  expect(() => phase(expected, [data[1], data[0], ...data.slice(2)])).toThrow();
  expect(() => phase(expected, data.slice(1))).toThrow();
  expect(() => phase([expected[0], expected[0]], [data[0], data[0]])).toThrow();
  expect(() => phase(expected, [{ ...data[0], dry: false }, ...data.slice(1)])).toThrow();
  expect(phase(expected, data)).toBe("complete");
});

it("publishes only complete aggregates, counting every interruption and omitted judgment", () => {
  const pending = [...data.slice(0, -1), { ...data.at(-1), state: "ungraded" }];
  expect(phase(expected, pending)).toBe("grade");
  expect(aggregate(expected, pending)).toEqual({ status: "pending" });
  const report = aggregate(expected, data);
  expect(report.overall).toMatchObject({
    questions: 5,
    graded: 1,
    withEvidence: 4,
    acceptedProof: 1,
    correct: 1,
    anchors: { required: 8, found: 2, quoted: 2 },
    failures: { quota: 1, chatInterrupted: 1, invalidGrade: 1, gradeInterrupted: 1 },
  });
  expect(report.suites.map((s) => s.questions)).toEqual([2, 3]);
  expect(report.suites[1].byKind.find((s) => s.kind === "absent").failures.chatInterrupted).toBe(1);
  expect(JSON.stringify(report)).not.toContain("private-");
  expect(() =>
    aggregate(expected, [{ ...data[0], verdict: "private-reason" }, ...data.slice(1)]),
  ).toThrow();
});

it("continues after a paid terminal failure without reserving the same case twice", async () => {
  const seen = [];
  const started = { started: true, guardExit: 0 };
  let batches = 0;
  await captureQueue(["a", "b", "c"], async (reserve, finish) => {
    if (++batches === 1) {
      reserve("a", 1);
      reserve("a", 2);
      seen.push("a");
      finish({ id: "a", failure: "model", rounds: [started, started] });
      return;
    }
    for (const id of ["b", "c"]) {
      reserve(id, 1);
      seen.push(id);
      finish({ id, rounds: [started] });
    }
  });
  expect(seen).toEqual(["a", "b", "c"]);
  expect(batches).toBe(2);
  await expect(captureQueue(["a", "a"], async () => {})).rejects.toThrow(/Duplicate/);
  await expect(captureQueue(["a", "b"], async (reserve) => reserve("b", 1))).rejects.toThrow(
    /order/,
  );
  await expect(
    captureQueue(["a"], async (reserve) => {
      reserve("a", 1);
      reserve("a", 1);
    }),
  ).rejects.toThrow(/order/);
});

it("stops on an unreserved preflight or a denied later guard instead of retrying", async () => {
  let batches = 0;
  await expect(
    captureQueue(["a"], async () => {
      batches++;
    }),
  ).rejects.toBeInstanceOf(Pause);
  await expect(
    captureQueue(["a", "b"], async (reserve, finish) => {
      batches++;
      reserve("a", 1);
      finish({
        id: "a",
        failure: "guard",
        rounds: [
          { started: true, guardExit: 0 },
          { started: false, guardExit: 7 },
        ],
      });
    }),
  ).rejects.toBeInstanceOf(Pause);
  expect(batches).toBe(2);
});
