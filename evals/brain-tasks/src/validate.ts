// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Puppet-driven validation for the Brain task suite — mirrors Harbor's
 * `openenv validate` with zero real model inference:
 *
 *  - `reference`: the task's scripted puppet plan earns `reward === 1` (`pass === true`);
 *  - `noop`: doing nothing scores strictly lower (`reward < 1`, `pass === false`);
 *  - `saboteur`: the task's planted-defect puppet plan fails (`reward < 1`, `pass === false`).
 */

// eslint-disable-next-line no-restricted-imports -- evals tooling reaches into the collector e2e kit; evals/brain-tasks is not a workspace package
import {
  BrainBench,
  compressCognitionCadences,
  type PuppetBehaviors,
} from "../../../packages/collector/src/e2e/brain-bench/index.js";
import { noopBehaviors } from "./tasks.js";
import type { BrainTask, BrainTaskVerification } from "./types.js";

/** Deliver all stimuli of one task on a fresh BrainBench gateway and grade it. */
export async function runBrainTaskWithPuppet(
  task: BrainTask,
  behaviors: PuppetBehaviors,
): Promise<BrainTaskVerification> {
  compressCognitionCadences();
  const bench = await BrainBench.start({
    experimental: true,
    universe: task.universe,
    brain: {
      workerConcurrency: 1,
      bootstrap: { enabled: false },
      knowledge: { soonDelay: "1s", routineDelay: "1s", maxSeeds: 1, maxFrontierNodes: 1 },
      conversationDebounce: "2s",
      documentUpdateDebounce: "2s",
    },
    behaviors,
  });
  try {
    const docIds = new Map<string, string>();
    for (const step of task.stimuli) {
      const ids = await bench.pushAndSettle([...step.docs]);
      step.docs.forEach((doc, i) => {
        const id = ids[i];
        if (id) docIds.set(doc.externalId, id);
      });
    }
    return await task.verify({ obs: bench.obs, docIds });
  } finally {
    await bench.destroy();
  }
}

export interface BrainTaskValidationReport {
  taskId: string;
  reference: BrainTaskVerification;
  noop: BrainTaskVerification;
  saboteur: BrainTaskVerification;
}

/** Run the three Harbor-style validation checks on one task. */
export async function validateBrainTask(task: BrainTask): Promise<BrainTaskValidationReport> {
  const reference = await runBrainTaskWithPuppet(task, task.referenceBehaviors);
  const noop = await runBrainTaskWithPuppet(task, noopBehaviors());
  const saboteur = await runBrainTaskWithPuppet(task, task.saboteurBehaviors);
  return { taskId: task.id, reference, noop, saboteur };
}
