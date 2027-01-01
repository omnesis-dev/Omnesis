// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { Automation } from "./automation.js";
import { linuxPanel, windowsDesk } from "./desk.js";
import {
  virtualMachineInput,
  windowsInput,
  xInput,
  type Input,
  type WindowsDesktop,
} from "./input.js";
import { journeys } from "./journeys/index.js";
import { Stage, type Outside } from "./stage.js";
import type { Elsewhere, OpenElsewhere } from "./elsewhere.js";
import type { Journey } from "./journey.js";

const command = z.array(z.string()).min(1);
const target = z.object({
  name: z.string(),
  /** Socket path or `host:port` of the automation build. */
  automation: z.string(),
  input: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("qmp"),
      socket: z.string(),
      width: z.number(),
      height: z.number(),
    }),
    z.object({ type: z.literal("x") }),
    z.object({ type: z.literal("windows") }),
  ]),
  /** Where the tray and the notifications of the desktop are, for a runner that reaches them. */
  desk: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("panel"), socket: z.string() }),
      z.object({ type: z.literal("windows") }),
    ])
    .optional(),
  /** Uses the shortcut of the application's own launcher whose name follows. */
  shortcut: command.optional(),
  /** Bring the application to where a journey starts; each returns once it was launched. */
  start: z.object({
    fresh: command.optional(),
    library: command.optional(),
    pictures: command.optional(),
    gallery: command.optional(),
    scenes: command.optional(),
    account: command.optional(),
  }),
  /** The module that provides what an `account` journey meets; see `elsewhere.ts`. */
  elsewhere: z.string().optional(),
  /** Ends the application and collects its log into the folder given as last argument. */
  stop: command.optional(),
});
type Target = z.infer<typeof target>;

/** Whether this computer can play a journey, or why not. */
function obstacle(journey: Journey, on: Target): string | undefined {
  if (!on.start[journey.starts]) return `no "${journey.starts}" start`;
  if (journey.outside && !(on.desk && on.shortcut)) return "no desk to use";
  return undefined;
}

const LAUNCH_MS = 90_000;
/** What surrounds an `account` journey adds settings of its own that the application must not get. */
const inherited = { ...process.env };

async function execute(argv: string[], environment: Elsewhere["environment"] = {}): Promise<void> {
  const child = spawn(argv[0]!, argv.slice(1), {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...inherited, ...environment },
  });
  const [code] = (await once(child, "exit")) as [number | null];
  if (code !== 0) throw new Error(`${argv[0]} ended with ${code}.`);
}

/** A forwarded socket accepts connections before the application listens, so ask it something. */
async function attach(address: string): Promise<Automation> {
  const deadline = Date.now() + LAUNCH_MS;
  for (;;) {
    let automation: Automation | undefined;
    try {
      automation = await Automation.connect(address);
      await automation.snapshot();
      return automation;
    } catch (error) {
      automation?.close();
      if (Date.now() > deadline)
        throw new Error("The application did not start.", { cause: error });
      await delay(500);
    }
  }
}

function inputOf(chosen: Target["input"]): Input {
  switch (chosen.type) {
    case "qmp":
      return virtualMachineInput(chosen);
    case "x":
      return xInput();
    case "windows":
      return windowsInput();
  }
}

function outsideOf(
  on: Target,
  automation: Automation,
  hand: Input,
  folder: string,
): Outside | undefined {
  const { desk, shortcut } = on;
  if (!desk || !shortcut) return undefined;
  const note = (line: string): void =>
    appendFileSync(join(folder, "desk.log"), `${new Date().toISOString()} ${line}\n`);
  return {
    desk:
      desk.type === "panel"
        ? linuxPanel(desk.socket)
        : windowsDesk(hand as WindowsDesktop, automation, note),
    shortcut: (name) => execute([...shortcut, name]),
  };
}

async function openElsewhere(on: Target, directory: string): Promise<Elsewhere> {
  if (!on.elsewhere) throw new Error(`${on.name} does not say what is around it.`);
  const module = (await import(pathToFileURL(on.elsewhere).href)) as {
    openElsewhere: OpenElsewhere;
  };
  return module.openElsewhere(directory);
}

/** One for the whole run, because Windows' takes a moment to start. */
let input: Input | undefined;

async function play(journey: Journey, on: Target, folder: string): Promise<string | undefined> {
  let automation: Automation | undefined;
  const pictures = join(folder, journey.id);
  await mkdir(pictures, { recursive: true });
  let failure: string | undefined;
  let elsewhere: Elsewhere | undefined;
  let directory: string | undefined;
  try {
    if (journey.starts === "account") {
      directory = await mkdtemp(join(await realpath(tmpdir()), "omnesis-elsewhere-"));
      elsewhere = await openElsewhere(on, directory);
    }
    await execute(on.start[journey.starts]!, elsewhere?.environment);
    automation = await attach(on.automation);
    input ??= inputOf(on.input);
    const stage = new Stage(
      automation,
      input,
      pictures,
      outsideOf(on, automation, input, pictures),
    );
    try {
      await stage.open(size);
      if (journey.starts === "account") await journey.run(stage, elsewhere!);
      else await journey.run(stage);
      await stage.clean();
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      await stage.picture("failed").catch(() => undefined);
    }
    for (const click of stage.slow) print(`slow     ${journey.id}: ${click}`);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  automation?.close();
  if (on.stop) {
    await execute([...on.stop, pictures]).catch((error: unknown) => {
      failure ??= `The application did not stop: ${String(error)}`;
    });
  }
  await elsewhere?.saveLogs(pictures).catch(() => {});
  await elsewhere?.close().catch((error: unknown) => {
    failure ??= `What was around the application did not end well: ${String(error)}`;
  });
  if (directory) await rm(directory, { recursive: true, force: true });
  return failure;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: "string" },
    output: { type: "string" },
    list: { type: "boolean", default: false },
    window: { type: "string" },
    starts: { type: "string", multiple: true },
  },
});
const [, width, height] = /^(\d+)x(\d+)$/u.exec(values.window ?? "") ?? [];
if (values.window !== undefined && !width) throw new Error("A window is given as WIDTHxHEIGHT.");
const size = width && height ? { width: Number(width), height: Number(height) } : undefined;
const print = (line: string): void => void process.stdout.write(`${line}\n`);
const unknown = positionals.filter((id) => !journeys.some((journey) => journey.id === id));
if (unknown.length > 0) throw new Error(`Unknown journeys: ${unknown.join(", ")}`);
const chosen = journeys.filter(
  ({ id, starts }) =>
    (positionals.length === 0 || positionals.includes(id)) &&
    (values.starts === undefined || values.starts.includes(starts)),
);
if (chosen.length === 0) throw new Error("No journey starts like this.");

if (values.list) {
  for (const { id, starts, title } of chosen) print(`${id}  [${starts}]  ${title}`);
} else {
  if (!values.target || !values.output)
    throw new Error(
      "Usage: run.ts --target <target.json> --output <folder> [--window WIDTHxHEIGHT] [--starts <start>]… [journey…]",
    );
  const on = target.parse(JSON.parse(await readFile(values.target, "utf8")));
  const results: { id: string; result: "passed" | "failed" | "skipped"; failure?: string }[] = [];
  for (const journey of chosen) {
    const missing = obstacle(journey, on);
    if (missing) {
      results.push({ id: journey.id, result: "skipped" });
      print(`skipped  ${journey.id}: ${on.name} has ${missing}`);
      continue;
    }
    const failure = await play(journey, on, values.output);
    results.push({
      id: journey.id,
      result: failure ? "failed" : "passed",
      ...(failure && { failure }),
    });
    print(failure ? `FAILED   ${journey.id}: ${failure}` : `passed   ${journey.id}`);
  }
  await mkdir(values.output, { recursive: true });
  await writeFile(
    join(values.output, "results.json"),
    `${JSON.stringify({ target: on.name, results }, null, 2)}\n`,
  );
  // A journey asked for must have run.
  const bad = results.some(
    ({ result }) =>
      result === "failed" ||
      (result === "skipped" && (positionals.length > 0 || values.starts !== undefined)),
  );
  process.exitCode = bad ? 1 : 0;
}
