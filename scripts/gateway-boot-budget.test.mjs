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
 * Boots are the calls the harnesses expose: `restartGateway()`, and `start()`
 * on a harness constructed in the same test body. A boot inside a helper
 * defined elsewhere is not seen.
 */
describe("every E2E test that boots a gateway in its body", () => {
  const E2E_DIR = "packages/collector/src/e2e";
  const HARNESSES = new Set(["E2EHarness", "MultiCollectorHarness", "SyntheticE2EHarness"]);
  // Already under budget when this check landed; see #1683. Fix one, then drop it.
  const UNDER_BUDGET = [
    "packages/collector/src/e2e/brain-candidate-decision.e2e.test.ts > candidate decision work survives restart, defers and publishes with maxSeeds=%i",
    "packages/collector/src/e2e/brain-partial-support.e2e.test.ts > returns surviving qualified support and exact citations through a real gateway stale-page read",
    "packages/collector/src/e2e/briefs-reconcile.e2e.test.ts > conversation updates debounce into a single run",
    "packages/collector/src/e2e/claude-code-agent.e2e.test.ts > fails the turn when the CLI offers a tool Omnesis did not provide",
    "packages/collector/src/e2e/cloud-relay-failclosed.e2e.test.ts > corrupt saved relay settings keep the direct gateway available and cannot re-enable legacy environment exposure",
    "packages/collector/src/e2e/graph-search-v2.e2e.test.ts > public search stays legacy and disabling v2 restores separate agent copy entries after restart",
    "packages/collector/src/e2e/installation-telemetry.e2e.test.ts > displaying the notice admits only the seven fields; opt-out, restart and failures stay isolated",
    "packages/collector/src/e2e/keyed-migrations-upgrade.e2e.test.ts > a restart applies nothing",
    "packages/collector/src/e2e/keyed-migrations-upgrade.e2e.test.ts > a database a newer build left resets only the source whose cursor needs a migration this build lacks",
    "packages/collector/src/e2e/keyed-migrations-upgrade.e2e.test.ts > a numbered database a fork took past the numbered head switches and keeps the fork's migrations",
    "packages/collector/src/e2e/mcp-answer.e2e.test.ts > refreshes an expired access token after restart and expires a pending authorization",
    "packages/collector/src/e2e/mcp-answer.e2e.test.ts > resumes a held Watch answer after restart and expiration of its original firing credential",
    "packages/collector/src/e2e/mcp-direct.e2e.test.ts > exposes Direct extensions only after Brain and Tasks are opted into the Lab",
    "packages/collector/src/e2e/mcp-oauth-lifecycle.e2e.test.ts > preserves a pending request and its issued PKCE code across gateway restarts",
    "packages/collector/src/e2e/mcp-oauth-lifecycle.e2e.test.ts > keeps a revoked credential and refresh token dead across a gateway restart",
    "packages/collector/src/e2e/mobile-source-modes.e2e.test.ts > Photos adopts the incumbent library and isolates iOS and Android lifecycle operations",
    "packages/collector/src/e2e/old-collector-wire.e2e.test.ts > adoption refuses old cursor and data traffic without disturbing untouched sources",
    "packages/collector/src/e2e/permission-remediation.e2e.test.ts > the remedy survives a gateway restart on the member that reported it",
    "packages/collector/src/e2e/permission-remediation.e2e.test.ts > the member's own successful sync clears it",
    "packages/collector/src/e2e/replica-analytics-dispute.e2e.test.ts > 5. a gateway restart mid-corroboration keeps the count",
    "packages/collector/src/e2e/snapshot-absence-membership-coverage.e2e.test.ts > certified membership deletes retained old history only after fresh corroboration, including restart replay",
    "packages/collector/src/e2e/source-account-refresh.e2e.test.ts > discovery metadata upgrades an existing source without changing its identity or cursor",
    "packages/collector/src/e2e/source-gmail-bootstrap.e2e.test.ts > an installed %s bootstrap cursor exposes new mail before completing backfill",
    "packages/collector/src/e2e/source-member-contract-upgrade.e2e.test.ts > an additive member-config upgrade resumes before an offline peer upgrades without widening mutations",
    "packages/collector/src/e2e/source-pending-page.e2e.test.ts > a child-only legacy journal installs parent ownership and preserves sibling rows across lost-response replay",
    "packages/collector/src/e2e/source-pending-page.e2e.test.ts > mixed pages survive lost analytics responses, gateway restart, committed-cursor snapshot failure, and ack retry",
    "packages/collector/src/e2e/source-removal.e2e.test.ts > a restart during pending removal resumes cleanup and retains the tombstone until explicit re-add",
    "packages/collector/src/e2e/storage-management.e2e.test.ts > one trim request removes every older document across batches and resumes after restart",
    "packages/collector/src/e2e/storage-management.e2e.test.ts > limits and rolling retention survive restart; disabling rolling retention allows old data again",
    "packages/collector/src/e2e/storage-management.e2e.test.ts > source accounting works through read workers without an indexer and reflects trimming after restart",
    "packages/collector/src/e2e/storage-management.e2e.test.ts > trims all old Brain log files and retains newer logs across restart",
    "packages/collector/src/e2e/strava-lifecycle.e2e.test.ts > upgrade preserves saved cursor, enriched rows and document identity when id_str appears",
    "packages/collector/src/e2e/watch-runtime.e2e.test.ts > the admin surface is not there when the feature is off",
  ];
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
        const prop = node.arguments[0].properties.find(
          (p) => p.name?.getText(sf) === "testTimeout",
        );
        if (prop && ts.isPropertyAssignment(prop)) fileTimeout = prop.initializer;
      }
      ts.forEachChild(node, scan);
    };
    scan(sf);
    return { consts, fileTimeout };
  };

  /** Milliseconds, with the shared budget substituted; undefined when not a plain sum or product. */
  const evaluate = (expr, consts, seen = new Set()) => {
    if (ts.isParenthesizedExpression(expr)) return evaluate(expr.expression, consts, seen);
    if (ts.isNumericLiteral(expr)) return Number(expr.text);
    if (ts.isCallExpression(expr) && expr.expression.getText() === "gatewayBootBudgetMs")
      return budgetMs;
    if (ts.isIdentifier(expr) && consts.has(expr.text) && !seen.has(expr.text)) {
      return evaluate(consts.get(expr.text), consts, new Set([...seen, expr.text]));
    }
    if (ts.isBinaryExpression(expr)) {
      const left = evaluate(expr.left, consts, seen);
      const right = evaluate(expr.right, consts, seen);
      if (left === undefined || right === undefined) return undefined;
      if (expr.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
      if (expr.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
    }
    return undefined;
  };

  const bootsIn = (body) => {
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
    collect(body);
    let boots = 0;
    const count = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const receiver = node.expression.expression;
        if (method === "restartGateway") boots += 1;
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
      offenders.filter((offender) => !UNDER_BUDGET.includes(offender)),
      "these boot a gateway in their body under a limit the boots alone can use up",
    ).toEqual([]);
    expect(
      UNDER_BUDGET.filter((known) => !offenders.includes(known)),
      "these now run under a large enough limit (or were renamed): drop them from the list",
    ).toEqual([]);
  });
});
