// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One boot budget, actually shared.
 *
 * Gateway- and harness-spawning test and developer paths once chose their own
 * numbers. The small ones decided the outcome, so a loaded machine killed
 * whole suites in their hooks — which reports as a failed file with no failing
 * test, and reads like a broken feature rather than a harness that stopped
 * waiting.
 *
 * This asserts the number is defined once and reached the same way by every
 * consumer: the shell helper and the JavaScript helper are executed and their
 * answers compared against the file, and each consumer is checked for a
 * restated literal.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as ts from "typescript";
import { describe, expect, it } from "vitest";

import { gatewayBootBudgetMs, gatewayBootBudgetSeconds } from "./lib/boot-budget.mjs";

const ROOT = join(import.meta.dirname, "..");
const BUDGET_FILE = join(ROOT, "scripts/lib/gateway-boot-budget.json");
const declared = JSON.parse(readFileSync(BUDGET_FILE, "utf8"));

describe("the shared gateway boot budget", () => {
  it("is a plausible number of seconds", () => {
    expect(typeof declared.seconds).toBe("number");
    // Below a cold `tsx` transform of the gateway there is no point having a
    // budget at all; above a few minutes, a genuinely dead gateway stops being
    // reported promptly by the hook around it.
    expect(declared.seconds).toBeGreaterThanOrEqual(60);
    expect(declared.seconds).toBeLessThanOrEqual(300);
  });

  it("says why it is that number", () => {
    expect(String(declared.why).length).toBeGreaterThan(200);
  });

  it("reads the same through the JavaScript helper", () => {
    expect(gatewayBootBudgetSeconds()).toBe(declared.seconds);
    expect(gatewayBootBudgetMs()).toBe(declared.seconds * 1000);
  });

  it("reads the same through the shell helper", () => {
    const answer = execFileSync(
      "bash",
      ["-c", `source "${join(ROOT, "scripts/lib/boot_budget")}"; gateway_boot_budget_seconds`],
      { encoding: "utf8" },
    ).trim();
    expect(answer).toBe(String(declared.seconds));
  });

  it("falls back to a usable number when the shell helper cannot run node", () => {
    // A machine without node on PATH must still get a number: an empty string
    // turns `$((SECONDS + READY_TIMEOUT))` into a syntax error, which is a
    // worse failure than waiting the wrong amount of time.
    const answer = execFileSync(
      "bash",
      [
        "-c",
        `PATH=/nonexistent; source "${join(ROOT, "scripts/lib/boot_budget")}"; gateway_boot_budget_seconds`,
      ],
      { encoding: "utf8" },
    ).trim();
    expect(answer).toMatch(/^\d+$/);
    expect(Number(answer)).toBeGreaterThanOrEqual(60);
  });

  // The fallback is the one place the number is necessarily restated, so it is
  // the one place that can silently drift from the file it stands in for.
  it("keeps the shell fallback equal to the declared budget", () => {
    const helper = readFileSync(join(ROOT, "scripts/lib/boot_budget"), "utf8");
    const fallback = /GATEWAY_BOOT_BUDGET_FALLBACK_SECONDS=(\d+)/.exec(helper)?.[1];
    expect(Number(fallback)).toBe(declared.seconds);
  });
});

describe("every consumer reads the shared budget", () => {
  it("names consumers that exist", () => {
    expect(declared.consumers.length).toBeGreaterThan(0);
    for (const consumer of declared.consumers) {
      expect(existsSync(join(ROOT, consumer)), `${consumer} is listed but absent`).toBe(true);
    }
  });

  it.each([
    ["packages/collector/src/e2e/gateway-env.ts", "gateway-boot-budget.json"],
    ["playwright.config.ts", "gateway-boot-budget.json"],
    ["packages/agent-integration/test/openclaw_gateway_probe.mjs", "gatewayBootBudgetMs"],
    [
      "packages/collector/src/e2e/harness-runtime-conformance.ts",
      "const timeoutMs = gatewayBootBudgetMs();",
    ],
    ["packages/collector/src/e2e/synth-harness.ts", "gatewayBootBudgetMs"],
    ["packages/collector/src/e2e/multi-collector-harness.ts", "gatewayBootBudgetMs"],
    ["packages/collector/src/e2e/harness.ts", "gatewayBootBudgetMs"],
    ["packages/collector/src/e2e/tofu.e2e.test.ts", "gatewayBootBudgetMs"],
    ["scripts/dev-instance.sh", "gateway_boot_budget_seconds"],
    ["scripts/ios-push-spike.sh", "gateway_boot_budget_seconds"],
    ["scripts/shot-portal.sh", "gateway_boot_budget_seconds"],
    ["scripts/synth-gateway.sh", "gateway_boot_budget_seconds"],
    ["scripts/install-e2e/services-health.mjs", "gatewayBootBudgetMs"],
    ["scripts/dev-scripts-smoke.test.mjs", "gatewayBootBudgetMs"],
  ])("%s resolves it rather than restating it", (consumer, marker) => {
    const source = readFileSync(join(ROOT, consumer), "utf8");
    expect(source).toContain(marker);
    expect(declared.consumers).toContain(consumer);
  });

  // The literals that used to live in these files. Any of them reappearing next
  // to a health-wait is the drift this file exists to catch.
  it.each([
    ["packages/collector/src/e2e/synth-harness.ts", /const timeout = [\d_]+/],
    [
      "packages/collector/src/e2e/harness-runtime-conformance.ts",
      /const timeoutMs = [\d_]+|Date\.now\(\) \+ [\d_]+/,
    ],
    ["packages/collector/src/e2e/multi-collector-harness.ts", /const timeout = [\d_]+/],
    ["packages/collector/src/e2e/harness.ts", /const timeout = [\d_]+/],
    ["packages/collector/src/e2e/tofu.e2e.test.ts", /const timeout = [\d_]+/],
    ["scripts/dev-instance.sh", /READY_TIMEOUT="\$\{OMNESIS_DEV_READY_TIMEOUT:-\d+\}"/],
    ["scripts/shot-portal.sh", /READY_TIMEOUT="\$\{OMNESIS_SHOT_READY_TIMEOUT:-\d+\}"/],
    ["scripts/synth-gateway.sh", /READY_TIMEOUT="\$\{OMNESIS_SYNTH_READY_TIMEOUT:-\d+\}"/],
    ["scripts/dev-scripts-smoke.test.mjs", /Date\.now\(\) \+ \d+/],
  ])("%s carries no boot-budget literal of its own", (consumer, forbidden) => {
    expect(readFileSync(join(ROOT, consumer), "utf8")).not.toMatch(forbidden);
  });

  /**
   * A harness collector's command socket completes its handshake with a
   * gateway that has only just booted, so it waits on the same budget. A fixed
   * ten-second deadline there expired while a healthy handshake was still
   * queued behind the gateway's start-up writes.
   */
  it.each([
    "packages/collector/src/e2e/synth-harness.ts",
    "packages/collector/src/e2e/harness.ts",
    "packages/collector/src/e2e/multi-collector-harness.ts",
  ])("%s waits for its collector socket on the shared budget", (consumer) => {
    const source = readFileSync(join(ROOT, consumer), "utf8");
    const waits = source.match(/waitForCollectorSocket\(\{/g)?.length ?? 0;
    expect(waits).toBeGreaterThan(0);
    expect(source.match(/budgetMs: gatewayBootBudgetMs\(\)/g)?.length).toBe(waits);
    expect(source).not.toMatch(/did not become ready within \d+ms/);
  });

  /**
   * The guard that would have caught the fifth budget. Four consumers were
   * wired and a second E2E harness was not, so the lane still died in a hook
   * on a 15-second wait nobody had noticed — found by a red lane rather than
   * by this file, which is the wrong way round.
   *
   * Every place that waits for a gateway or harness host to become ready has
   * to reach the shared budget. A new one is caught here rather than by whoever
   * next reads a red lane carefully.
   */
  it("finds no gateway-boot wait that reaches its own number", () => {
    const searched = ["packages/collector/src/e2e", "packages/agent-integration/test", "scripts"];
    /**
     * Waiting for a gateway inside a container is a different wait: it includes
     * starting the image, and the budget that makes sense for a `tsx` boot in
     * this repo does not describe it. Exempt on purpose, and named here so the
     * exemption is a decision rather than an omission.
     */
    const containerBoot = [
      "scripts/docker-e2e/lib.sh",
      // These checks boot compiled images, including encrypted state and
      // container recreation, rather than a gateway under the tsx harness.
      "scripts/docker/compose-smoke.sh",
      "scripts/docker/image-smoke.sh",
      // The topology lane waits for a gateway that a real `install.sh` run has
      // just cloned, installed and built inside a container. That wait is not
      // the one this budget describes, and holding it to a number sized for a
      // tsx boot in this repo would make the lane fail on the install rather
      // than on anything it is testing.
      "scripts/docker-topology/lib.sh",
      // The dedicated gateway's admin command waits for a production gateway on
      // an operator's host to serve a new release, which can include running
      // its migrations. Holding an update to a budget sized for a tsx boot in
      // this repo would roll a healthy update back on a slow machine.
      "scripts/hardened-gateway.sh",
      // The install lane's "did not start" is its mailbox helper, and the
      // gateway it waits for is one a real `install.sh` built and started under
      // the runner's service manager — not a tsx boot.
      "scripts/install-e2e/tailnet-gateway.sh",
    ];
    const offenders = [];
    for (const dir of searched) {
      const listed = execFileSync("git", ["ls-files", "-z", "--", dir], {
        cwd: ROOT,
        encoding: "utf8",
      })
        .split("\0")
        .filter((file) => /\.(ts|mjs|sh)$/.test(file));
      for (const file of listed) {
        const source = readFileSync(join(ROOT, file), "utf8");
        // A wait for /health, a boot token, or an external plugin service.
        if (!/did not (start|become healthy)/.test(source)) continue;
        if (/gatewayBootBudget|gateway_boot_budget|BOOT_BUDGET/.test(source)) continue;
        if (containerBoot.includes(file)) continue;
        offenders.push(file);
      }
    }
    expect(offenders, "these wait for a gateway on a budget of their own").toEqual([]);
  });
});

/**
 * The waits above bound each boot; the test around a boot has to outlast it.
 * A test that starts or restarts a harness gateway in its own body spends up
 * to one boot budget per boot before its first assertion can fail, so a fixed
 * limit sized from a fast machine's boots expires on a slow runner while every
 * boot is still healthy. That is how a scenario with four boots under a fixed
 * 90 s limit timed out on Windows, where each boot took about 22 s.
 *
 * Every E2E test that boots in its body must therefore run under a limit
 * larger than its boots at the shared budget. The limit is evaluated with the
 * budget substituted, so `n * gatewayBootBudgetMs() + margin` passes for any
 * budget and a literal passes only while it covers the boots.
 *
 * Boots are the calls the harnesses expose: `restartGateway()`, `start()` on a
 * harness constructed in the same test body, and the static factories that
 * construct and boot one (`BrainBench.start()`). A boot inside a helper defined
 * elsewhere is not seen.
 */
describe("every E2E test that boots a gateway in its body", () => {
  const E2E_DIR = "packages/collector/src/e2e";
  const HARNESSES = new Set(["E2EHarness", "MultiCollectorHarness", "SyntheticE2EHarness"]);
  /** Static factories that construct a harness and boot its gateway before returning. */
  const BOOTING_FACTORIES = new Set(["BrainBench.start", "EnrollmentGateway.start"]);
  /** Vitest's `hookTimeout` when neither the config nor the file sets one. */
  const VITEST_DEFAULT_HOOK_TIMEOUT_MS = 10_000;
  const budgetMs = gatewayBootBudgetMs();
  const defaultTimeoutMs = Number(
    /testTimeout:\s*([\d_]+)/
      .exec(readFileSync(join(ROOT, "vitest.config.ts"), "utf8"))?.[1]
      ?.replace(/_/g, ""),
  );

  /** The root identifier of a callee chain: `test` for `test.each([...])`. */
  const calleeRoot = (expr) => {
    while (ts.isCallExpression(expr) || ts.isPropertyAccessExpression(expr)) expr = expr.expression;
    return ts.isIdentifier(expr) ? expr.text : undefined;
  };

  /** A test or describe call's timeout: the number after its body, or `timeout` in its options. */
  const limitOf = (call, sf) => {
    const fnIndex = call.arguments.findIndex(
      (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a),
    );
    if (fnIndex < 0) return undefined;
    const limit =
      call.arguments[fnIndex + 1] ??
      call.arguments.slice(1, fnIndex).find(ts.isObjectLiteralExpression);
    if (!limit || !ts.isObjectLiteralExpression(limit)) return limit;
    const prop = limit.properties.find((p) => p.name?.getText(sf) === "timeout");
    return prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
  };

  const timeoutsOf = (sf) => {
    const consts = new Map();
    let fileTimeout;
    let fileHookTimeout;
    const scan = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        consts.set(node.name.text, node.initializer);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(sf) === "vi.setConfig" &&
        node.arguments[0] &&
        ts.isObjectLiteralExpression(node.arguments[0])
      ) {
        for (const prop of node.arguments[0].properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const name = prop.name?.getText(sf);
          if (name === "testTimeout") fileTimeout = prop.initializer;
          if (name === "hookTimeout") fileHookTimeout = prop.initializer;
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(sf);
    return { consts, fileTimeout, fileHookTimeout };
  };

  /**
   * A finite lower bound in milliseconds, with the shared budget substituted.
   * Unknown expressions fail closed. A conditional, such as a per-platform allowance, counts as
   * its smaller branch, so the limit has to cover the boots on every platform.
   */
  const evaluate = (expr, consts, seen = new Set()) => {
    if (ts.isParenthesizedExpression(expr)) return evaluate(expr.expression, consts, seen);
    if (ts.isConditionalExpression(expr)) {
      const whenTrue = evaluate(expr.whenTrue, consts, seen);
      const whenFalse = evaluate(expr.whenFalse, consts, seen);
      if (whenTrue === undefined || whenFalse === undefined) return undefined;
      return Math.min(whenTrue, whenFalse);
    }
    if (ts.isNumericLiteral(expr)) {
      const value = Number(expr.text);
      return Number.isFinite(value) ? value : undefined;
    }
    if (ts.isCallExpression(expr) && expr.expression.getText() === "gatewayBootBudgetMs")
      return budgetMs;
    if (ts.isIdentifier(expr) && consts.has(expr.text) && !seen.has(expr.text)) {
      return evaluate(consts.get(expr.text), consts, new Set([...seen, expr.text]));
    }
    if (ts.isBinaryExpression(expr)) {
      const left = evaluate(expr.left, consts, seen);
      const right = evaluate(expr.right, consts, seen);
      if (left === undefined || right === undefined) return undefined;
      const value =
        expr.operatorToken.kind === ts.SyntaxKind.PlusToken
          ? left + right
          : expr.operatorToken.kind === ts.SyntaxKind.AsteriskToken
            ? left * right
            : undefined;
      return Number.isFinite(value) ? value : undefined;
    }
    return undefined;
  };

  it.each([
    ["process.platform === 'win32' ? 500 : 25", 25],
    ["process.platform === 'win32' ? 25 : 500", 25],
    ["12_000 * (platform ? 500 : 25)", 300_000],
    ["gatewayBootBudgetMs() + (platform ? 90_000 : 10_000)", budgetMs + 10_000],
    ["platform ? (other ? 80 : 20) : 50", 20],
    ["platform ? 500 : unknownBudget", undefined],
    ["platform ? unknownBudget : 500", undefined],
    ["platform ? 500 : -25", undefined],
    ["1e309", undefined],
    ["1e308 * 1e308", undefined],
    ["0 * 1e309", undefined],
    ["platform ? 25 : 1e309", undefined],
  ])("uses the smallest proven budget for %s", (source, expected) => {
    const sf = ts.createSourceFile("budget.ts", source, ts.ScriptTarget.Latest, true);
    expect(evaluate(sf.statements[0].expression, new Map())).toBe(expected);
  });

  it("does not let a long platform budget hide an insufficient branch", () => {
    const sf = ts.createSourceFile(
      "budget.ts",
      "gatewayBootBudgetMs() + (platform ? 90_000 : 0)",
      ts.ScriptTarget.Latest,
      true,
    );
    expect(evaluate(sf.statements[0].expression, new Map())).toBe(budgetMs);
    expect(evaluate(sf.statements[0].expression, new Map())).not.toBeGreaterThan(budgetMs);
  });

  /**
   * Boots in `body`. A harness counts when it is constructed inside `scope`,
   * which is the body itself for a test and the whole file for a hook, since a
   * hook usually starts a harness the file constructs or declares outside it.
   */
  const bootsIn = (body, scope = body) => {
    const harnesses = new Set();
    const collect = (node) => {
      const assigned =
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
          ? [node.name.text, node.initializer]
          : ts.isBinaryExpression(node) &&
              node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              ts.isIdentifier(node.left)
            ? [node.left.text, node.right]
            : undefined;
      if (
        assigned?.[1] &&
        ts.isNewExpression(assigned[1]) &&
        HARNESSES.has(assigned[1].expression.getText())
      ) {
        harnesses.add(assigned[0]);
      }
      ts.forEachChild(node, collect);
    };
    collect(scope);
    let boots = 0;
    const count = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression;
        if (method === "restartGateway") boots += 1;
        if (BOOTING_FACTORIES.has(node.expression.getText())) boots += 1;
        if (method === "start" && ts.isIdentifier(receiver) && harnesses.has(receiver.text))
          boots += 1;
      }
      ts.forEachChild(node, count);
    };
    count(body);
    return boots;
  };

  it("runs under a limit larger than its boots at the shared budget", () => {
    expect(defaultTimeoutMs).toBeGreaterThan(0);
    const files = execFileSync("git", ["ls-files", "-z", "--", E2E_DIR], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter((file) => file.endsWith(".e2e.test.ts"));
    expect(files.length).toBeGreaterThan(0);
    const offenders = [];
    let checked = 0;
    for (const file of files) {
      const sf = ts.createSourceFile(
        file,
        readFileSync(join(ROOT, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      const { consts, fileTimeout } = timeoutsOf(sf);
      const visit = (node) => {
        if (ts.isCallExpression(node) && ["test", "it"].includes(calleeRoot(node.expression))) {
          const fnIndex = node.arguments.findIndex(
            (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a),
          );
          const boots = fnIndex < 0 ? 0 : bootsIn(node.arguments[fnIndex].body);
          if (boots > 0) {
            checked += 1;
            // The test's own limit, else the nearest enclosing describe's, else the file's.
            let limit;
            for (let at = node; at && limit === undefined; at = at.parent) {
              if (
                ts.isCallExpression(at) &&
                (at === node || calleeRoot(at.expression) === "describe")
              ) {
                limit = limitOf(at, sf);
              }
            }
            limit ??= fileTimeout;
            const ms = limit === undefined ? defaultTimeoutMs : evaluate(limit, consts);
            if (ms === undefined || ms <= boots * budgetMs) {
              const title = node.arguments[0];
              const name = ts.isStringLiteralLike(title) ? title.text : title.getText(sf);
              offenders.push(`${file} > ${name}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    // The scan has to be finding the tests it exists for, or it proves nothing.
    expect(checked).toBeGreaterThan(50);
    expect(
      offenders,
      "these boot a gateway in their body under a limit the boots alone can use up",
    ).toEqual([]);
  });

  /**
   * The same holds for a setup hook, with a worse failure when it does not: a
   * hook that times out while the harness is still inside its boot wait fails
   * the whole file with Vitest's bare `HookTimeoutError`, before the harness
   * can say whether the gateway died, was still booting, or how far it got.
   * Only a hook limit above the boots lets the harness's own boot error be the
   * one reported. That is how a 30 s `beforeAll` around one boot failed on
   * Windows with nothing but a hook timeout.
   *
   * A hook with no limit of its own gets the file's `hookTimeout`, else the
   * config's, else Vitest's default.
   */
  it("gives every setup hook that boots a gateway a limit larger than its boots", () => {
    const config = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    const configHookTimeoutMs = Number(
      /hookTimeout:\s*([\d_]+)/.exec(config)?.[1]?.replace(/_/g, "") ??
        VITEST_DEFAULT_HOOK_TIMEOUT_MS,
    );
    const files = execFileSync("git", ["ls-files", "-z", "--", E2E_DIR], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter((file) => file.endsWith(".e2e.test.ts"));
    const offenders = [];
    let checked = 0;
    for (const file of files) {
      const sf = ts.createSourceFile(
        file,
        readFileSync(join(ROOT, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      const { consts, fileHookTimeout } = timeoutsOf(sf);
      const visit = (node) => {
        if (
          ts.isCallExpression(node) &&
          ["beforeAll", "beforeEach"].includes(calleeRoot(node.expression))
        ) {
          const fn = node.arguments[0];
          const boots =
            fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
              ? bootsIn(fn.body, sf)
              : 0;
          if (boots > 0) {
            checked += 1;
            const limit = node.arguments[1] ?? fileHookTimeout;
            const ms = limit === undefined ? configHookTimeoutMs : evaluate(limit, consts);
            if (ms === undefined || ms <= boots * budgetMs) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
              offenders.push(`${file}:${line + 1} ${calleeRoot(node.expression)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(checked).toBeGreaterThan(50);
    expect(
      offenders,
      "these setup hooks boot a gateway under a limit that expires before the harness can report",
    ).toEqual([]);
  });
});
