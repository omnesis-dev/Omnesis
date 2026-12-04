// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { periodicJob } from "../../background-jobs/scheduler-job.js";
import { StatelessTracker } from "../../background-jobs/trackers.js";
import type { BackgroundJob } from "../../background-jobs/types.js";
import type {
  McpEventDeliveryService,
  McpEventDrainResult,
} from "../../mcp/events/delivery-service.js";
import type { Scheduler } from "../scheduler.js";
import type { PeriodicTask, TaskOutcome } from "../types.js";

interface DrainResult {
  idle: boolean;
  delivery: McpEventDrainResult;
}

export interface McpEventDeliveriesTaskOpts {
  service: McpEventDeliveryService;
  intervalMs?: number;
  idleMs?: number;
  startDelayMs?: number;
  onError?: (error: unknown) => void;
}

export interface McpEventDeliveriesTaskBundle {
  tasks: PeriodicTask<unknown, DrainResult>[];
  jobs: BackgroundJob[];
}

export function createMcpEventDeliveriesTask(
  opts: McpEventDeliveriesTaskOpts,
  scheduler: Scheduler,
): McpEventDeliveriesTaskBundle {
  const task: PeriodicTask<unknown, DrainResult> = {
    name: "mcpEvents.deliveryDrain",
    runner: "main",
    priority: "background",
    periodMs: opts.intervalMs ?? 2_000,
    idlePeriodMs: opts.idleMs ?? 10_000,
    startDelayMs: opts.startDelayMs ?? 8_000,
    latencyBudgetMs: 60_000,
    initialArgs: undefined,
    isIdle: (result) => result.idle,
    async run(): Promise<TaskOutcome<unknown, DrainResult>> {
      try {
        const delivery = await opts.service.drainOnce();
        return { kind: "done", value: { idle: delivery.claimed === 0, delivery } };
      } catch (error) {
        opts.onError?.(error);
        return {
          kind: "done",
          value: {
            idle: false,
            delivery: { claimed: 0, delivered: 0, failed: 0, retired: 0, held: 0 },
          },
        };
      }
    },
  };
  return {
    tasks: [task],
    jobs: [
      periodicJob(task, {
        scheduler,
        displayName: "MCP event delivery",
        description:
          "Sends watch firings to the webhooks MCP connections registered, with signed, retried deliveries.",
        category: "watches",
        tracker: new StatelessTracker(),
      }),
    ],
  };
}
