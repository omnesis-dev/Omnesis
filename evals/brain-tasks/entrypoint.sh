#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Container entrypoint for OpenEnv / Harbor RL rollouts of one Brain task.
# Built to run on top of the Omnesis gateway image: boots an isolated,
# non-production gateway (no relay, no telemetry), points `background-agent`
# at OMNESIS_TASK_MODEL_URL / OMNESIS_TASK_MODEL_ID, delivers the task's
# stimuli, and writes reward.txt + reward.json into OMNESIS_TASK_REWARD_DIR
# (default /logs/verifier).
set -euo pipefail

export OMNESIS_SYNTHETIC=1
export OMNESIS_TELEMETRY=0
export OMNESIS_CLOUD_RELAY_URL=""

exec npx tsx evals/brain-tasks/src/runner.ts "$@"
