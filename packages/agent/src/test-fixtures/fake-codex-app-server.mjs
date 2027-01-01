#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const version = process.env.OMNESIS_FAKE_CODEX_VERSION ?? "0.142.4";
const cliArgs = process.argv.slice(2);
const effectiveFeatures = Object.fromEntries(
  cliArgs.flatMap((arg, index) => {
    if (cliArgs[index - 1] === "--disable") return [[arg, false]];
    const match = /^features\.([a-z0-9_]+)=(true|false)$/u.exec(arg);
    return match ? [[match[1], match[2] === "true"]] : [];
  }),
);

if (process.argv.includes("--version")) {
  if (process.env.OMNESIS_FAKE_CODEX_SCENARIO === "missing-cwd")
    rmSync(process.env.OMNESIS_FAKE_CODEX_WORKSPACE, { recursive: true, force: true });
  process.stdout.write(`codex-cli ${version}\n`);
  process.exit(0);
}

if (cliArgs[0] === "login" && cliArgs[1] === "status") {
  if (process.env.OMNESIS_FAKE_CODEX_LOGIN_STATUS === "fail") {
    process.stderr.write("not logged in\n");
    process.exit(1);
  }
  process.stdout.write("Logged in with a synthetic ChatGPT account\n");
  process.exit(0);
}

if (cliArgs[0] === "login" && cliArgs.includes("--device-auth")) {
  if (process.env.OMNESIS_FAKE_CODEX_IGNORE_TERM === "1") {
    process.on("SIGTERM", () => {});
  }
  const loginMinutes = process.env.OMNESIS_FAKE_CODEX_LOGIN_MINUTES ?? "15";
  process.stdout.write(
    `Open https://auth.openai.com/codex/device and enter ABCD-12345. This code expires in ${loginMinutes} minutes.\n`,
  );
  if (process.env.OMNESIS_FAKE_CODEX_LOGIN_AUTO_COMPLETE === "1") {
    setTimeout(() => {
      const codexHome = process.env.CODEX_HOME;
      if (!codexHome) process.exit(1);
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(join(codexHome, "auth.json"), "{}", { mode: 0o600 });
      process.exit(0);
    }, 25);
  }
  setInterval(() => {}, 1_000);
}

if (cliArgs[0] === "logout") {
  process.stdout.write("Logged out\n");
  process.exit(0);
}

if (cliArgs[0] === "debug" && cliArgs[1] === "models") {
  process.stdout.write(
    JSON.stringify({
      models: [
        {
          slug: "gpt-example-frontier",
          display_name: "fixture-coding-model",
          description: "Frontier coding model.",
          visibility: "list",
          priority: 0,
        },
      ],
    }),
  );
  process.exit(0);
}

const logPath = process.env.OMNESIS_FAKE_CODEX_LOG;
const scenario = process.env.OMNESIS_FAKE_CODEX_SCENARIO ?? "tool";
const requestedTool = process.env.OMNESIS_FAKE_CODEX_TOOL ?? "search_documents";
const requestedQuery = process.env.OMNESIS_FAKE_CODEX_QUERY ?? "synthetic budget review";
const threadId = "thread_fake_1";
const turnId = "turn_fake_1";

let nextServerId = 1;
let turnStarted = false;
let dynamicTools = [];
const pendingServerRequests = new Map();

log("startup", {
  pid: process.pid,
  // The Windows job host retains ownership until every member is joined.
  ownerPid: process.platform === "win32" ? process.ppid : process.pid,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  codexHome: process.env.CODEX_HOME ?? null,
  hasOpenAiApiKey: process.env.OPENAI_API_KEY !== undefined,
  hasCodexApiKey: process.env.CODEX_API_KEY !== undefined,
  hasAnthropicApiKey: process.env.ANTHROPIC_API_KEY !== undefined,
  hasOmnesisPrivateToken: process.env.OMNESIS_PRIVATE_TOKEN !== undefined,
});

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    log("invalid_json", { line });
    return;
  }

  log("client_message", msg);

  if (msg.id !== undefined && !msg.method) {
    const handler = pendingServerRequests.get(msg.id);
    if (handler) {
      pendingServerRequests.delete(msg.id);
      handler(msg);
    }
    return;
  }

  if (msg.method === "initialize") {
    send({ id: msg.id, result: { serverInfo: { name: "fake-codex", version } } });
    return;
  }

  if (msg.method === "initialized") return;

  if (msg.method === "config/read") {
    send({
      id: msg.id,
      result: {
        ...(msg.params?.includeLayers
          ? {
              layers: [
                {
                  name: { type: "sessionFlags" },
                  version: "fixture-version",
                  config: {
                    tools: {
                      experimental_request_user_input: { enabled: false },
                      update_plan: { enabled: false },
                    },
                  },
                },
              ],
            }
          : {}),
        config: {
          cli_auth_credentials_store:
            scenario === "managed-policy-refused"
              ? "file"
              : cliArgs.includes('cli_auth_credentials_store="keyring"')
                ? "keyring"
                : "file",
          features: {
            secret_auth_storage: cliArgs.includes("features.secret_auth_storage=true"),
            ...effectiveFeatures,
          },
          history: { persistence: "none" },
          analytics: { enabled: false },
          mcp_servers: {},
          notify: [],
          allow_login_shell: false,
          project_doc_max_bytes: 0,
          web_search: "disabled",
          tools: {
            experimental_request_user_input: { enabled: false },
            update_plan: { enabled: false },
          },
          otel: {
            log_user_prompt: false,
            log_agent_responses: false,
            log_sse_deltas: false,
            exporter: "none",
            trace_exporter: "none",
            metrics_exporter: "none",
          },
        },
      },
    });
    return;
  }

  if (msg.method === "experimentalFeature/list") {
    send({
      id: msg.id,
      result: {
        data: Object.entries(effectiveFeatures).map(([name, enabled]) => ({
          name,
          enabled,
          stage: "stable",
        })),
        nextCursor: null,
      },
    });
    return;
  }

  if (msg.method === "model/list") {
    send({
      id: msg.id,
      result: {
        data: [
          {
            id: "model_synthetic_frontier",
            model: "gpt-example-frontier",
            displayName: "fixture-coding-model",
            description: "Frontier coding model.",
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: ["low", "medium", "high"],
          },
          {
            id: "model_synthetic_hidden",
            model: "gpt-example-hidden",
            displayName: "fixture-hidden-model",
            hidden: true,
            isDefault: false,
          },
        ],
        nextCursor: null,
      },
    });
    return;
  }

  if (msg.method === "thread/start") {
    // Each backend run creates an ephemeral thread on the reusable process.
    turnStarted = false;
    dynamicTools = Array.isArray(msg.params?.dynamicTools) ? msg.params.dynamicTools : [];
    log("thread_start", {
      params: msg.params,
      dynamicToolNames: dynamicTools.map((tool) => tool.name),
    });
    const threadStarted = { id: msg.id, result: { thread: { id: threadId } } };
    if (scenario === "slow-thread-start") setTimeout(() => send(threadStarted), 150);
    else send(threadStarted);
    return;
  }

  if (msg.method === "turn/start") {
    log("turn_start", { params: msg.params });
    if (scenario === "input-too-large") {
      send({
        id: msg.id,
        error: {
          code: -32602,
          data: { input_error_code: "input_too_large", max_chars: 1048576, actual_chars: 1100000 },
          message: "Input exceeds the maximum length of 1048576 characters.",
        },
      });
      return;
    }
    if (scenario === "pending-turn-start") return;
    if (scenario === "slow-turn-start") {
      // The turn is accepted late and then runs until something interrupts it.
      setTimeout(
        () =>
          send({ id: msg.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } }),
        150,
      );
      return;
    }
    const firstTurn = !turnStarted;
    turnStarted = true;
    // These scenarios pin the stream orders that race the client's read loop:
    // the turn's events written in one chunk with the turn/start response,
    // after it or ahead of it, so they are all dispatched before the client
    // resumes from the response.
    const oneChunk = scenario === "early-events" || scenario.startsWith("stale-native-output");
    // The backend arms its idle watchdog once it learns the turn id. A tool
    // call written ahead of the response is held until then and admitted
    // before the watchdog is armed, so a short idle timeout cannot end the
    // turn before the tool runs, however long the client takes to read it.
    const beforeResponse =
      scenario === "stale-native-output-before-response" || scenario === "watchdog-after-tool";
    if (oneChunk) process.stdout.cork();
    if (firstTurn && beforeResponse) runScenario();
    send({ id: msg.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    if (firstTurn && (scenario === "early-events" || scenario === "stale-native-output")) {
      runScenario();
    } else if (
      (firstTurn || scenario.startsWith("recovery") || scenario.startsWith("structured")) &&
      !oneChunk &&
      !beforeResponse
    ) {
      setTimeout(runScenario, 0);
    }
    if (oneChunk) process.nextTick(() => process.stdout.uncork());
    return;
  }

  if (msg.method === "turn/interrupt") {
    log("turn_interrupt", msg.params);
    notify("turn/completed", { turn: { id: turnId, status: "interrupted" } });
    send({ id: msg.id, result: {} });
    return;
  }

  send({ id: msg.id, error: { code: -32601, message: `unsupported fake method ${msg.method}` } });
});

function runScenario() {
  if (scenario === "recall-check") return recallCheck();
  if (scenario.startsWith("proof-")) return readAndCite();
  if (scenario === "watchdog-recovery") {
    const marker = `${logPath}.silent`;
    if (!existsSync(marker)) {
      writeFileSync(marker, "silent");
      // Delay exit to prove the next lease waits for actual process cleanup.
      process.on("SIGTERM", () => setTimeout(() => process.exit(0), 120));
    } else complete("completed");
    return;
  }
  if (scenario === "watchdog-progress") {
    // About a second of progress at short intervals: longer than the test's
    // idle timeout in total, while each gap leaves room for a loaded runner.
    let count = 0;
    const timer = setInterval(() => {
      notify("item/reasoning/textDelta", {
        threadId,
        turnId,
        delta: "Synthetic reasoning progress.",
      });
      if (++count === 25) {
        clearInterval(timer);
        complete("completed");
      }
    }, 40);
    return;
  }
  if (scenario === "watchdog-heartbeats") {
    setInterval(() => {
      notify("item/agentMessage/delta", {
        threadId: "foreign-thread",
        turnId: "foreign-turn",
        delta: "Foreign output",
      });
      notify("account/rateLimits/updated", {});
      notifyUsage();
      notify("item/started", { threadId, turnId, item: { id: "same", type: "reasoning" } });
      notify("error", { threadId, turnId, error: { message: "retrying" }, willRetry: true });
    }, 30);
    return;
  }
  if (scenario.startsWith("recovery")) {
    const marker = `${logPath}.exited`;
    if (scenario === "recovery-active-exit" && !existsSync(marker)) {
      writeFileSync(marker, "exited");
      process.exit(7);
    }
    complete("completed");
    return;
  }
  if (scenario.startsWith("structured")) {
    const category = scenario.slice("structured-".length);
    const info = {
      quota: "usageLimitExceeded",
      auth: "unauthorized",
      context: "contextWindowExceeded",
      internal: "internalServerError",
      stream: { responseStreamDisconnected: { httpStatusCode: null } },
      httpauth: { httpConnectionFailed: { httpStatusCode: 401 } },
      httpquota: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
      unknown: "private-unknown-category",
      retry: "serverOverloaded",
    }[category];
    const error = {
      message:
        category === "permissiontext"
          ? "EACCES private-provider-detail"
          : "private-provider-detail",
      ...(category === "permissiontext" ? { code: "EACCES" } : {}),
      codexErrorInfo: info,
      additionalDetails: "private-extra",
    };
    if (category === "retry") {
      notify("error", { threadId, turnId, error, willRetry: true });
      complete("completed");
    } else {
      notify("turn/completed", { threadId, turn: { id: turnId, status: "failed", error } });
    }
    return;
  }

  if (
    scenario === "completion-phases" ||
    scenario === "completion-unphased" ||
    scenario === "completion-no-final"
  ) {
    const phased = scenario !== "completion-unphased";
    const emitMessage = (id, phase, text) => {
      const item = { id, type: "agentMessage", ...(phased ? { phase } : {}), text };
      notify("item/started", { threadId, turnId, item });
      notify("item/agentMessage/delta", { threadId, turnId, itemId: id, delta: text });
      notify("item/completed", { threadId, turnId, item });
    };
    emitMessage("progress", "commentary", "I will compare ENTAILMENT and CONTRADICTION.");
    if (scenario !== "completion-no-final") emitMessage("answer", "final_answer", "NEUTRAL");
    notifyUsage();
    complete("completed");
    return;
  }

  if (scenario === "no-tool") {
    notify("item/agentMessage/delta", { threadId, turnId, delta: "Synthetic Codex response." });
    notifyUsage();
    complete("completed");
    return;
  }

  if (scenario === "native-approval") {
    serverRequest(
      "item/commandExecution/requestApproval",
      {
        threadId,
        turnId,
        item: {
          id: "cmd_fake_1",
          type: "commandExecution",
          command: "echo disabled",
        },
      },
      (response) => {
        log("native_approval_response", response);
        notify("item/agentMessage/delta", {
          threadId,
          turnId,
          delta: "Native approval declined by policy.",
        });
        notifyUsage();
        complete("completed");
      },
    );
    return;
  }

  if (scenario === "native-file-approval") {
    serverRequest(
      "item/fileChange/requestApproval",
      {
        threadId,
        turnId,
        item: {
          id: "file_fake_1",
          type: "fileChange",
          path: "/tmp/disabled.txt",
        },
      },
      (response) => finishAfterPolicyResponse("native_file_approval_response", response),
    );
    return;
  }

  if (scenario === "permissions") {
    serverRequest(
      "item/permissions/requestApproval",
      { threadId, turnId, permissions: { network: true } },
      (response) => finishAfterPolicyResponse("permissions_response", response),
    );
    return;
  }

  if (scenario === "user-input") {
    serverRequest(
      "item/tool/requestUserInput",
      { threadId, turnId, questions: [{ id: "synthetic", question: "Synthetic prompt?" }] },
      (response) => finishAfterPolicyResponse("user_input_response", response),
    );
    return;
  }

  if (scenario === "mcp-elicitation") {
    serverRequest(
      "mcpServer/elicitation/request",
      { threadId, turnId, message: "Synthetic elicitation" },
      (response) => finishAfterPolicyResponse("mcp_elicitation_response", response),
    );
    return;
  }

  if (scenario === "native-output") {
    notify("item/started", {
      threadId,
      turnId,
      item: {
        id: "cmd_fake_1",
        type: "commandExecution",
        command: "echo disabled",
        cwd: process.cwd(),
        status: "inProgress",
        commandActions: [],
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      },
    });
    return;
  }

  if (scenario === "stale-native-output" || scenario === "stale-native-output-before-response") {
    notify("item/started", {
      threadId,
      turnId: "turn_stale",
      item: {
        id: "cmd_stale_1",
        type: "commandExecution",
        command: "echo stale",
      },
    });
    notify("item/agentMessage/delta", { threadId, turnId, delta: "Fresh turn survived." });
    notifyUsage();
    complete("completed");
    return;
  }

  if (scenario === "hang") {
    return;
  }

  if (scenario === "quota") {
    notify("error", {
      threadId,
      turnId,
      error: {
        message: "usage limit reached in fake Codex runtime",
        codexErrorInfo: null,
        additionalDetails: null,
      },
      willRetry: false,
    });
    complete("failed", "usage limit reached in fake Codex runtime");
    return;
  }

  if (scenario === "context") {
    notify("error", {
      threadId,
      turnId,
      error: {
        message: "model context window exceeded in fake Codex runtime",
        codexErrorInfo: null,
        additionalDetails: null,
      },
      willRetry: false,
    });
    complete("failed", "model context window exceeded in fake Codex runtime");
    return;
  }

  if (scenario === "auth") {
    notify("error", {
      threadId,
      turnId,
      error: {
        message: "unauthorized fake Codex runtime",
        codexErrorInfo: null,
        additionalDetails: null,
      },
      willRetry: false,
    });
    complete("failed", "unauthorized fake Codex runtime");
    return;
  }

  serverRequest(
    "item/tool/call",
    {
      threadId,
      turnId,
      callId: "call_fake_1",
      namespace: "dynamic",
      tool: requestedTool,
      arguments: scenario === "invalid-tool-args" ? { query: 42, limit: "three" } : toolArguments(),
    },
    (response) => {
      log("tool_call_response", response);
      if (scenario === "watchdog-after-tool") return;
      notify("item/agentMessage/delta", {
        threadId,
        turnId,
        delta:
          scenario === "unicode-tool"
            ? response.result.contentItems[0].text
            : "Synthetic tool response received.",
      });
      notifyUsage();
      complete("completed");
    },
  );
}

// A separate response boundary follows every tool. Try to cite the same
// passage before and after searching the corpus independently.
function recallCheck() {
  const annotations = [{ documentId: "chart", quote: "Indigo" }];
  const calls = [
    ["knowledge_recall", { question: "Which pigment is on the chart?" }],
    ["annotate_many", { annotations }],
    ["search_many", { queries: [{ query: "pigment chart" }] }],
    ["annotate_many", { annotations }],
  ];
  function step(i) {
    if (i >= calls.length) {
      complete("completed");
      return;
    }
    const [tool, args] = calls[i];
    const callId = "recall-" + i;
    serverRequest(
      "item/tool/call",
      { threadId, turnId, callId, tool, arguments: args },
      (response) => {
        log("tool_call_response", response);
        notify("item/completed", {
          threadId,
          turnId,
          item: {
            type: "dynamicToolCall",
            id: callId,
            tool,
            status: response.result.success ? "completed" : "failed",
            ...response.result,
          },
        });
        notifyUsage();
        step(i + 1);
      },
    );
  }
  step(0);
}

// A streamed Responses message may ask for its next tool even after Codex
// has received and echoed an earlier result. Usage follows the whole group.
function readAndCite() {
  const call = (callId, tool, args, next) =>
    serverRequest("item/tool/call", { threadId, turnId, callId, tool, arguments: args }, next);
  const annotations = [{ documentId: "chart", quote: "Indigo" }];
  const documents = [{ documentId: "chart" }];
  if (scenario === "proof-omitted") {
    documents.push({ documentId: "map" });
    annotations.push({ documentId: "map", quote: "Rose" });
  }
  if (scenario === "proof-duplicate-usage") notifyUsage();
  call("read", "fetch_many", { documents }, (response) => {
    log("tool_call_response", response);
    const echo = {
      type: "dynamicToolCall",
      id: "read",
      tool: "fetch_many",
      status: response.result.success ? "completed" : "failed",
      ...response.result,
    };
    if (scenario === "proof-cut")
      echo.contentItems[0].text = echo.contentItems[0].text.slice(0, 42);
    if (scenario === "proof-wrong-tool") echo.tool = "other";
    if (scenario === "proof-failed") echo.status = "failed";
    if (scenario !== "proof-no-echo")
      notify("item/completed", {
        threadId,
        turnId: scenario === "proof-foreign" ? "another-turn" : turnId,
        item: echo,
      });
    if (scenario === "proof-canceled") {
      complete("interrupted");
      notifyUsage();
      return;
    }
    call("sibling", "annotate_many", { annotations }, () => {
      if (scenario === "proof-last-only")
        notify("thread/tokenUsage/updated", {
          threadId,
          turnId,
          tokenUsage: { last: { outputTokens: 18 } },
        });
      else if (scenario !== "proof-no-usage") notifyUsage();
      call("later", "annotate_many", { annotations }, () => complete("completed"));
    });
  });
}

function toolArguments() {
  const search = {
    query: requestedQuery,
    limit: 3,
  };
  return requestedTool === "search_many" ? { queries: [search] } : search;
}

function finishAfterPolicyResponse(event, response) {
  log(event, response);
  notify("item/agentMessage/delta", {
    threadId,
    turnId,
    delta: "Native request declined by policy.",
  });
  notifyUsage();
  complete("completed");
}

function serverRequest(method, params, onResponse) {
  const id = `srv_${nextServerId++}`;
  pendingServerRequests.set(id, onResponse);
  send({ id, method, params });
}

function notify(method, params) {
  send({ method, params });
}

function notifyUsage() {
  notify("thread/tokenUsage/updated", {
    threadId,
    turnId,
    // Shaped like the real server: `total` spans the thread (every model
    // request of the turn), `last` only its final request, and both count
    // cached input inside inputTokens.
    tokenUsage: {
      total: { inputTokens: 30, outputTokens: 11, cachedInputTokens: 20 },
      last: { inputTokens: 12, outputTokens: 7, cachedInputTokens: 2 },
      modelContextWindow: 258_400,
    },
  });
}

function complete(status, message) {
  notify("turn/completed", {
    threadId,
    turn: {
      id: turnId,
      status,
      error: message ? { message } : null,
    },
  });
}

function send(message) {
  log("server_message", message);
  const encoded = Buffer.from(`${JSON.stringify(message)}\n`);
  if (scenario === "unicode-tool") {
    // Literal separators and byte-sized writes exercise the receiving transport.
    for (const byte of encoded) process.stdout.write(Buffer.from([byte]));
  } else {
    process.stdout.write(encoded);
  }
}

function log(event, payload) {
  if (!logPath) return;
  appendFileSync(logPath, `${JSON.stringify({ event, payload })}\n`);
}
