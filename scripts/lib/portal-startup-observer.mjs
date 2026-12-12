// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { request } from "node:https";
import { performance } from "node:perf_hooks";
import { isMainThread } from "node:worker_threads";

const budget = JSON.parse(
  readFileSync(new URL("./gateway-boot-budget.json", import.meta.url), "utf8"),
);
const ids = new Set([
  "launcher",
  "ownership",
  "tls",
  "runtime",
  "configuration",
  "storage",
  "workers",
  "search",
  "analytics",
  "agent",
  "models",
  "services",
  "portal",
  "repairs",
  "indexer",
]);
const states = new Set(["pending", "running", "succeeded", "skipped", "failed", "blocked"]);

/** Only the public startup vocabulary crosses into the test log. */
export function phaseProjection(value) {
  if (
    !value ||
    !["starting", "ready", "failed", "stopping"].includes(value.state) ||
    !Array.isArray(value.steps) ||
    value.steps.length > ids.size
  )
    return null;
  const seen = new Set();
  const steps = [];
  for (const step of value.steps) {
    if (!step || !ids.has(step.id) || !states.has(step.state) || seen.has(step.id)) return null;
    seen.add(step.id);
    steps.push(`${step.id}:${step.state}`);
  }
  return { state: value.state, phases: steps.join(" ") };
}

/** A preload in the existing gateway process, with no child process or ownership changes. */
export function observePortalStartup(
  port,
  certPath,
  emit = (line) => process.stdout.write(`${line}\n`),
) {
  if (!Number.isInteger(port) || port < 17601 || port > 65535)
    throw new Error("Invalid portal test port");
  const started = performance.now();
  let stopped = false;
  let pending;
  let requestDeadline;
  let next;
  let previous;
  const write = (text) =>
    emit(`[portal startup +${Math.round(performance.now() - started)}ms] ${text}`);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(next);
    clearTimeout(requestDeadline);
    clearTimeout(deadline);
    pending?.destroy();
  };
  const deadline = setTimeout(() => {
    write("observation deadline reached");
    stop();
  }, budget.seconds * 1000);
  deadline.unref();
  write(`observer pid=${process.pid}; waiting for listener`);
  const schedule = () => {
    if (stopped) return;
    next = setTimeout(poll, 1000);
    next.unref();
  };
  const poll = () => {
    if (stopped) return;
    // The gateway creates the fixture certificate during boot. Never fall back
    // to an unauthenticated listener while waiting for it to appear.
    let ca;
    try {
      ca = readFileSync(certPath);
    } catch {
      schedule();
      return;
    }
    const req = request({
      hostname: "127.0.0.1",
      port,
      path: "/.well-known/omnesis-startup",
      method: "GET",
      ca,
      rejectUnauthorized: true,
      agent: false,
    });
    pending = req;
    let bytes = 0;
    const chunks = [];
    const finished = () => {
      clearTimeout(requestDeadline);
      if (pending === req) pending = undefined;
      schedule();
    };
    // A total request deadline also bounds a peer that continuously trickles bytes.
    requestDeadline = setTimeout(() => req.destroy(), 750);
    requestDeadline.unref();
    req.on("socket", (socket) => socket.unref());
    req.on("error", () => {});
    req.once("close", finished);
    req.on("response", (response) => {
      response.on("error", () => {});
      response.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 32768) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        if (stopped || bytes > 32768 || response.statusCode !== 200) return;
        let projection;
        try {
          projection = phaseProjection(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          return;
        }
        if (!projection) return;
        const line = `${projection.state} ${projection.phases}`;
        if (line !== previous) {
          previous = line;
          write(line);
        }
        if (["ready", "failed", "stopping"].includes(projection.state)) stop();
      });
    });
    req.end();
  };
  poll();
  return stop;
}

// See #1811 — keep bounded phase evidence when Playwright's readiness wait fails.
// The module prewarm worker inherits the gateway’s --import options.
if (isMainThread && process.env.OMNESIS_PORTAL_TEST_STARTUP_CERT) {
  observePortalStartup(
    Number(process.env.OMNESIS_GATEWAY_PORT),
    process.env.OMNESIS_PORTAL_TEST_STARTUP_CERT,
  );
}
