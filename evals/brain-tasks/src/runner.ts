// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * OpenEnv / Harbor task runner — executes one verifiable Brain task inside an
 * isolated, non-production gateway (no relay, no telemetry) pointing
 * `background-agent` at an explicit OpenAI-compatible URL (typically a
 * training proxy), delivers the task's stimuli, settles the Brain, runs the
 * deterministic verifier, and writes the Harbor reward artifacts
 * (`reward.txt` and `reward.json`).
 *
 * Auxiliary tool-less roles (`decision`, `entailment-verifier`) are always
 * kept off the training proxy: they point either at their own explicit
 * endpoints (`OMNESIS_TASK_DECISION_*`, `OMNESIS_TASK_VERIFIER_*`) or at
 * local loopback verdict/decision servers.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// eslint-disable-next-line no-restricted-imports -- evals tooling reaches into the collector e2e kit; evals/brain-tasks is not a workspace package
import {
  BrainObs,
  compressCognitionCadences,
  startDecisionServer,
  startVerdictServer,
  urgencyOnlyDecisionPolicy,
  DECISION_SERVER_MODEL_ID,
  waitFor,
} from "../../../packages/collector/src/e2e/brain-bench/index.js";
// eslint-disable-next-line no-restricted-imports -- see above
import { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.js";
// eslint-disable-next-line no-restricted-imports -- see above
import { readMaintenanceProgress } from "../../../packages/collector/src/e2e/brain-bench/maintenance-progress.js";
// eslint-disable-next-line no-restricted-imports -- see above
import { openHarnessDb } from "../../../packages/collector/src/e2e/briefs-scorecard.js";
import { brainTaskById } from "./tasks.js";
import { resolveBrainTaskRunnerConfig, type BrainTaskRunnerConfig } from "./runner-config.js";
import type { BrainTaskVerification } from "./types.js";

/** Write Harbor-format reward files (`reward.txt` scalar + `reward.json` breakdown). */
export function writeHarborReward(
  rewardDir: string,
  verification: BrainTaskVerification,
  rolloutId?: string,
): void {
  mkdirSync(rewardDir, { recursive: true });
  writeFileSync(join(rewardDir, "reward.txt"), `${verification.reward}\n`, "utf8");
  writeFileSync(
    join(rewardDir, "reward.json"),
    `${JSON.stringify(
      {
        ...verification,
        ...(rolloutId ? { rolloutId } : {}),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

/** Execute one verifiable Brain task against an explicit HTTP model endpoint. */
export async function runBrainTask(config: BrainTaskRunnerConfig): Promise<BrainTaskVerification> {
  const task = brainTaskById(config.taskId);
  compressCognitionCadences();
  process.env.OMNESIS_SYNTHETIC = "1";
  process.env.OMNESIS_SYNTH_AUTH_DELAY_MS = process.env.OMNESIS_SYNTH_AUTH_DELAY_MS ?? "50";
  process.env.OMNESIS_SYNTH_PRE_DISCOVERED = process.env.OMNESIS_SYNTH_PRE_DISCOVERED ?? "1";
  if (config.rolloutId) process.env.OMNESIS_ROLLOUT_ID = config.rolloutId;

  const localDecision = config.decisionEndpoint
    ? null
    : await startDecisionServer({ policy: urgencyOnlyDecisionPolicy() });
  let localVerifier: Awaited<ReturnType<typeof startVerdictServer>> | null;
  try {
    localVerifier = config.verifierEndpoint
      ? null
      : await startVerdictServer({ role: "entailment", policy: "accept-all" });
  } catch (err) {
    await localDecision?.close();
    throw err;
  }

  const modelLimits: Record<string, { maxOutputTokens?: number; contextWindowTokens?: number }> =
    {};
  if (config.maxOutputTokens !== undefined || config.contextWindowTokens !== undefined) {
    modelLimits[config.modelId] = {
      ...(config.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
      ...(config.contextWindowTokens !== undefined
        ? { contextWindowTokens: config.contextWindowTokens }
        : {}),
    };
  }

  const backends: Record<string, { type: "http"; url: string } & Record<string, unknown>> = {
    "task-model": {
      type: "http",
      url: config.modelUrl,
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.disableThinking ? { disableThinking: true } : {}),
      ...(Object.keys(modelLimits).length > 0 ? { modelLimits } : {}),
    },
    "task-decision": config.decisionEndpoint
      ? {
          type: "http",
          url: config.decisionEndpoint.url,
          ...(config.decisionEndpoint.apiKey ? { apiKey: config.decisionEndpoint.apiKey } : {}),
        }
      : { type: "http", url: localDecision!.url },
    "task-verifier": config.verifierEndpoint
      ? {
          type: "http",
          url: config.verifierEndpoint.url,
          ...(config.verifierEndpoint.apiKey ? { apiKey: config.verifierEndpoint.apiKey } : {}),
        }
      : { type: "http", url: localVerifier!.url },
  };

  const assignments: Record<string, string> = {
    "background-agent": `task-model/${config.modelId}`,
    decision: config.decisionEndpoint
      ? `task-decision/${config.decisionEndpoint.model}`
      : `task-decision/${DECISION_SERVER_MODEL_ID}`,
    "entailment-verifier": config.verifierEndpoint
      ? `task-verifier/${config.verifierEndpoint.model}`
      : `task-verifier/${localVerifier!.modelId}`,
  };

  const harness = new SyntheticE2EHarness({
    gatewayMode: "experimental",
    labFeatures: { brain: true, tasks: true },
    universe: task.universe,
    embedderBackend: "fake",
    extraInference: {
      backends,
      assignments,
      allowRemoteInference: true,
    },
    extraGatewayConfig: {
      brain: {
        workerConcurrency: 1,
        bootstrap: { enabled: false },
        knowledge: { soonDelay: "1s", routineDelay: "1s", maxSeeds: 1, maxFrontierNodes: 1 },
        conversationDebounce: "2s",
        documentUpdateDebounce: "2s",
      },
    },
  });

  let db: ReturnType<typeof openHarnessDb> | null = null;
  try {
    await harness.start();
    for (const id of harness.getSourceIds()) {
      await harness.triggerSyncAndWait(id, 60_000);
    }
    await harness.refreshSearchSnapshot();
    db = openHarnessDb(harness);
    const obs = new BrainObs(harness);

    const settle = async (): Promise<void> => {
      let quietSince: number | null = null;
      await waitFor(
        "brain task maintenance to settle",
        async () => {
          const pulse = await obs.pulse();
          const now = Date.now();
          const dueRuns = db!
            .prepare<[number], { n: number }>(
              "SELECT COUNT(*) AS n FROM cognition_runs WHERE status='pending' AND next_attempt_at<=?",
            )
            .get(now + 2000)!.n;
          const quiet =
            dueRuns === 0 &&
            pulse.counts.bufferedWakes === 0 &&
            pulse.runningRuns.length === 0 &&
            readMaintenanceProgress(db!, now + 2000).pending === 0;
          if (!quiet) {
            quietSince = null;
            return null;
          }
          quietSince ??= now;
          return now - quietSince >= 600 ? true : null;
        },
        config.settleTimeoutMs,
      );
    };

    await settle();

    const docIds = new Map<string, string>();
    for (const step of task.stimuli) {
      for (const doc of step.docs) {
        await harness.pushDocument(doc);
        const docId = await waitFor(`document row for ${doc.externalId}`, () => {
          const row = db!
            .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
            .get(doc.externalId);
          return row?.id ?? null;
        });
        docIds.set(doc.externalId, docId);
      }
      await harness.refreshSearchSnapshot();
      await settle();
    }

    const verification = await task.verify({ obs, docIds });
    writeHarborReward(config.rewardDir, verification, config.rolloutId);
    return verification;
  } finally {
    db?.close();
    await harness.destroy();
    await localDecision?.close();
    await localVerifier?.close();
  }
}

async function main(): Promise<void> {
  const config = resolveBrainTaskRunnerConfig(process.argv.slice(2), process.env);
  process.stdout.write(
    `brain-task-runner: task=${config.taskId} model=${config.modelId} url=${config.modelUrl} ` +
      `disableThinking=${config.disableThinking} rewardDir=${config.rewardDir}\n`,
  );
  const result = await runBrainTask(config);
  process.stdout.write(
    `brain-task-runner: pass=${result.pass} reward=${result.reward.toFixed(4)} ` +
      `runs=${result.runMetrics.runs} toolCalls=${result.runMetrics.toolCalls} ` +
      `toolErrors=${result.runMetrics.toolErrors} contextExhaustions=${result.runMetrics.contextExhaustions}\n`,
  );
  process.exitCode = result.pass ? 0 : 1;
}

if (process.argv[1]?.endsWith("runner.ts") || process.argv[1]?.endsWith("runner.js")) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exitCode = 1;
  });
}
