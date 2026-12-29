// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { places, type Place } from "../src/app/navigator.js";
import { LibraryApi } from "../src/library/api.js";
import { deviceRow } from "../src/library/library.js";
import { serveApp } from "../src/serve.js";
import { FakeLifecycle, openTestApp, type ShownNode } from "../src/testing/harness.js";
import type { LifecycleState } from "../src/app/lifecycle.js";

// Shows the real pages over the library that OMNESIS_GATEWAY_URL, OMNESIS_TOKEN and
// NODE_EXTRA_CA_CERTS name (`scripts/dev-instance.sh info` prints them), without setting this
// computer up. With no argument it speaks the application protocol on standard input and output.
// With a place it prints that page as an outline, after acting on the named controls:
//   preview.ts sources sources-add search-field:change:'"note"'
const { OMNESIS_GATEWAY_URL: url, OMNESIS_TOKEN: token, NODE_EXTRA_CA_CERTS: ca } = process.env;
if (!url || !token) throw new Error("Set OMNESIS_GATEWAY_URL and OMNESIS_TOKEN.");

const connection = { url, token, ...(ca ? { certificatePEM: readFileSync(ca, "utf8") } : {}) };
const api = new LibraryApi(connection);
const { items: devices } = await api.json(
  "GET",
  "/admin/devices",
  z.object({ items: z.array(deviceRow) }),
);
api.close();
// The pages act as one of the computers that collect for the library.
const collectorDeviceId = devices.find(
  (device) => device.kind === "collector" && device.online === true && device.revokedAt == null,
)?.id;

const state: LifecycleState = {
  phase: "ready",
  mode: "home",
  installationId: "preview",
  encrypted: true,
  collecting: true,
  storageAdmission: { state: "ready", validUntil: Number.MAX_SAFE_INTEGER },
  remoteRoute: { state: "ready", validUntil: Number.MAX_SAFE_INTEGER },
  connection: { ...connection, ...(collectorDeviceId ? { collectorDeviceId } : {}) },
};

/**
 * An installation with a newer version to find, which no checkout has. A look for updates that the
 * owner did not ask for finds nothing: the page of updates reads the state again when it opens.
 */
function withUpdates(lifecycle: FakeLifecycle): FakeLifecycle {
  const [current, next] = ["1.4.0", "1.5.0"];
  const version = (phase: string, running: string, more: object = {}): object => ({
    kind: "desktopUpdate",
    phase,
    currentVersion: running,
    message: "",
    ...more,
  });
  let shown: object = version("idle", current);
  let reads = 0;
  const confirmationId = "a".repeat(64);
  lifecycle.answers.set("updateStatus", () => {
    reads++;
    return shown;
  });
  lifecycle.answers.set("updateCheck", () => {
    if (reads > 1) shown = version("available", current, { targetVersion: next, confirmationId });
    return shown;
  });
  lifecycle.answers.set("updateApply", async () => {
    const totalBytes = 2e7;
    for (let bytes = 0; bytes <= totalBytes; bytes += totalBytes / 4) {
      const progress = { stage: "download", bytes, totalBytes };
      lifecycle.raise({ id: `download-${bytes}`, kind: "desktopUpdateProgress", ...progress });
      await delay(500);
    }
    shown = version("complete", next, { targetVersion: next, confirmationId, recovery: "resume" });
    return shown;
  });
  lifecycle.answers.set("updateRestore", () => (shown = version("resumed", current)));
  return lifecycle;
}

const SETTLE_MS = Number(process.env.PREVIEW_WAIT_MS ?? 1500);

const outline = (node: ShownNode, depth = 0): string => {
  const props = Object.entries(node.props).map(
    ([name, value]) => `${name}=${JSON.stringify(value)}`,
  );
  const line = [node.kind, node.name && `#${node.name}`, ...props].filter(Boolean).join(" ");
  const slots = [...node.slots].flatMap(([slot, children]) => [
    ...(slot === "children" ? [] : [`${"  ".repeat(depth + 1)}(${slot})`]),
    ...children.map((child) => outline(child, depth + 1)),
  ]);
  return ["  ".repeat(depth) + line, ...slots].join("\n");
};

const [place, ...actions] = process.argv.slice(2);
if (place === undefined) {
  await serveApp(
    {
      input: process.stdin,
      output: process.stdout,
      onError: (error) => console.error(error),
      onNote: (line) => console.error(line),
    },
    withUpdates(new FakeLifecycle(state)),
  );
} else {
  if (!(places as readonly string[]).includes(place)) {
    throw new Error(`Choose one of ${places.join(", ")}.`);
  }
  const { app, ui } = await openTestApp(state);
  app.show(place as Place);
  await delay(SETTLE_MS);
  for (const action of actions) {
    const [name = "", event, ...value] = action.split(":");
    const text = value.join(":");
    await ui.act(name, event, text ? JSON.parse(text) : undefined);
    await delay(SETTLE_MS);
  }
  const root = ui.all()[0]!;
  const front = [ui.page, ...(root.slots.get("overlays") ?? [])];
  process.stdout.write(`${front.map((node) => outline(node)).join("\n\n")}\n`);
  await app.close();
}
