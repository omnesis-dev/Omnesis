// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual timing diagnostic. Only the two scripted Brain Bench models run. */
import { isolate } from "../gateway.mjs";

if (process.env.NODE_ENV !== "test") throw Error("Use NODE_ENV=test for the synthetic gateway.");
const turns = Number(process.argv[2] ?? 144);
if (process.argv.length > 3 || !Number.isInteger(turns) || turns < 1 || turns > 900)
  throw Error("Specify between 1 and 900 edits to keep the sample numbers three digits long.");
const restore = isolate();
try {
  // Load the repository test harness only after isolating the synthetic environment.
  const { runAgentTurn } =
    await import("../../../packages/collector/src/e2e/agent-turn-helpers.js");
  const { BrainBench, compressCognitionCadences } =
    await import("../../../packages/collector/src/e2e/brain-bench/bench.js");
  const { preserveCurrentOwner, sourceInterpretations } =
    await import("../../../packages/collector/src/e2e/brain-bench/source-interpretations.js");
  const greeting = "Which language should we practice";
  const date = "2026-11-01";
  process.env.OMNESIS_CHAT_DEBOUNCE_MS = "0";
  compressCognitionCadences();
  const bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: Date.parse(date + "T23:58:00Z"),
    labFeatures: { brain: true, tasks: true, watches: false },
    brain: { bootstrap: { enabled: false }, workerConcurrency: 1 },
    behaviors: {
      dynamic: sourceInterpretations({ sources: [], maintainNode: preserveCurrentOwner }),
    },
    agent: {
      behaviors: [
        { messageContains: greeting, plan: { calls: [], finalText: "Let's practice Italian." } },
      ],
    },
  });
  try {
    const initial = "Bring the sample";
    const { task } = await bench.harness.gatewayJson<{ task: { id: string } }>("/tasks", {
      method: "POST",
      body: JSON.stringify({ title: initial, deadline: { type: "by", date } }),
    });
    const counts = { turns, sent: 0, failed: 0, omitted: 0, stale: 0, duplicate: 0 };
    for (let i = 0; i < turns; i++) {
      const title = "Pack the printed sample number " + (100 + i);
      await bench.harness.gatewayJson(`/tasks/${task.id}/actions`, {
        method: "POST",
        body: JSON.stringify({ action: "edit", title }),
      });
      // Keep the original delivery race. No drain, sleep or repeat on failure.
      const start = bench.conversationCalls.length;
      const question = greeting + " during change " + i + "?";
      const { events } = await runAgentTurn(bench.harness, question);
      const requests = bench.conversationCalls
        .slice(start)
        .filter((c) => c.context.message.includes(question));
      if (requests.length === 0 || events.some((e) => e.type === "agent.error")) counts.failed++;
      if (requests.length === 0) continue;
      counts.sent++;
      if (requests.length > 1) counts.duplicate++;
      const text = requests.map((c) => c.context.systemPrompt).join("\n");
      const titles = text.match(/Pack the printed sample number \d+/g) ?? [];
      if (text.includes(initial) || titles.some((t) => t !== title)) counts.stale++;
      else if (!titles.length) counts.omitted++;
    }
    process.stdout.write(JSON.stringify(counts) + "\n");
    if (counts.failed || counts.stale || counts.duplicate) process.exitCode = 1;
  } finally {
    await bench.destroy();
  }
} finally {
  restore();
}
