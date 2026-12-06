// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One sign-in that resolves several accounts, through the CLI binary.
 *
 * Some providers resolve more than one account from a single sign-in: every
 * workspace a chat app's grant covers, every network one app connects. The
 * collector reports them all on `auth.complete`, and the gateway serves them
 * all on the flow. This holds the CLI to the rest of the path: an add without
 * a terminal registers every account that is not a source yet (and only
 * those), and a reconnect accepts a sign-in that renewed the account being
 * reconnected among others, while still refusing one that renewed only
 * others.
 *
 * The pseudo-collector owns what the flow emits, so the provider behind it is
 * not under test; the CLI and gateway are.
 */

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";

const SOURCE = "synth-chat";
const CLI_TIMEOUT_MS = 60_000;

const harness = new MultiCollectorHarness();
let collector: PairedCollector;
const answered = new Set<string>();

interface FlowRow {
  id: string;
  sourceType: string;
  state: string;
}

/**
 * Wait for the next flow nobody answered yet, then complete it with
 * `accountIds`, the way a collector reports a sign-in that resolved them.
 */
async function completeNextFlow(accountIds: string[], timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { items } = await harness.json<{ items: FlowRow[] }>("/admin/auth-flows");
    const flow = items.find(
      (f) => f.sourceType === SOURCE && !answered.has(f.id) && f.state !== "completed",
    );
    if (flow) {
      answered.add(flow.id);
      collector.ws.emitEvent("auth.complete", {
        flowId: flow.id,
        ok: true,
        accountId: accountIds[0],
        accountIds,
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("no auth flow started before the deadline");
}

async function sourceIds(): Promise<string[]> {
  const { items } = await harness.json<{ items: Array<{ id: string }> }>("/admin/sources");
  return items.map((s) => s.id).filter((id) => id.startsWith(`${SOURCE}:`));
}

beforeAll(async () => {
  await harness.start();
  collector = await harness.addCollector({
    name: "studio",
    hostableSourceTypes: [SOURCE],
    descriptors: [
      {
        id: SOURCE,
        name: "Synth chat",
        description: "A chat source whose one sign-in covers several workspaces",
        provider: { id: SOURCE, name: "Synth chat" },
        authType: "oauth",
        hasAuthFlow: true,
      },
    ],
  });
}, 120_000);

afterAll(async () => {
  await harness.destroy();
});

describe("a sign-in that resolves several accounts", () => {
  test("an add with no terminal registers every account the sign-in resolved", async () => {
    const [run] = await Promise.all([
      harness.runCli(["sources", "add", SOURCE, "--device", "studio"], {
        timeoutMs: CLI_TIMEOUT_MS,
      }),
      completeNextFlow(["team-north", "team-south", "team-east"]),
    ]);
    expect(run.exitCode, `stdout: ${run.stdout}\nstderr: ${run.stderr}`).toBe(0);
    expect((await sourceIds()).sort()).toEqual([
      `${SOURCE}:team-east`,
      `${SOURCE}:team-north`,
      `${SOURCE}:team-south`,
    ]);
  });

  test("adding again registers only the account that is new, leaving the rest as they are", async () => {
    const [run] = await Promise.all([
      harness.runCli(["sources", "add", SOURCE, "--device", "studio"], {
        timeoutMs: CLI_TIMEOUT_MS,
      }),
      completeNextFlow(["team-north", "team-south", "team-east", "team-west"]),
    ]);
    expect(run.exitCode, `stdout: ${run.stdout}\nstderr: ${run.stderr}`).toBe(0);
    expect((await sourceIds()).sort()).toEqual([
      `${SOURCE}:team-east`,
      `${SOURCE}:team-north`,
      `${SOURCE}:team-south`,
      `${SOURCE}:team-west`,
    ]);
  });

  test("a reconnect accepts a sign-in that renewed its account among others", async () => {
    const [run] = await Promise.all([
      harness.runCli(["sources", "reauth", `${SOURCE}:team-south`, "--device", "studio"], {
        timeoutMs: CLI_TIMEOUT_MS,
      }),
      completeNextFlow(["team-north", "team-south"]),
    ]);
    expect(run.exitCode, `stdout: ${run.stdout}\nstderr: ${run.stderr}`).toBe(0);
  });

  test("a reconnect refuses a sign-in that renewed only other accounts", async () => {
    const [run] = await Promise.all([
      harness.runCli(["sources", "reauth", `${SOURCE}:team-east`, "--device", "studio"], {
        timeoutMs: CLI_TIMEOUT_MS,
      }),
      completeNextFlow(["team-north", "team-south"]),
    ]);
    expect(run.exitCode).not.toBe(0);
    expect(`${run.stdout}\n${run.stderr}`).toContain(
      "expected team-east, got team-north, team-south",
    );
  });
});
