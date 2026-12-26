// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { Automation } from "./automation.js";
import { virtualMachineInput, windowsInput, xInput, type Input } from "./input.js";
import { journeys } from "./journeys/index.js";
import { Stage } from "./stage.js";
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
  /** Bring the application to where a journey starts; each returns once it was launched. */
  start: z.object({
    fresh: command.optional(),
    library: command.optional(),
    pictures: command.optional(),
    gallery: command.optional(),
    scenes: command.optional(),
  }),
  /** Ends the application and collects its log into the folder given as last argument. */
  stop: command.optional(),
});
type Target = z.infer<typeof target>;

const LAUNCH_MS = 90_000;

async function execute(argv: string[]): Promise<void> {
  const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "inherit", "inherit"] });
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

/** One for the whole run, because Windows' takes a moment to start. */
let input: Input | undefined;

async function play(journey: Journey, on: Target, folder: string): Promise<string | undefined> {
  let automation: Automation | undefined;
  const pictures = join(folder, journey.id);
  await mkdir(pictures, { recursive: true });
  let failure: string | undefined;
  try {
    await execute(on.start[journey.starts]!);
    automation = await attach(on.automation);
    input ??= inputOf(on.input);
    const stage = new Stage(automation, input, pictures);
    try {
      await stage.open(size);
      await journey.run(stage);
      await stage.clean();
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      await stage.picture("failed").catch(() => undefined);
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  automation?.close();
  if (on.stop) {
    await execute([...on.stop, pictures]).catch((error: unknown) => {
      failure ??= `The application did not stop: ${String(error)}`;
    });
  }
  return failure;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: "string" },
    output: { type: "string" },
    list: { type: "boolean", default: false },
    window: { type: "string" },
  },
});
const [, width, height] = /^(\d+)x(\d+)$/u.exec(values.window ?? "") ?? [];
if (values.window !== undefined && !width) throw new Error("A window is given as WIDTHxHEIGHT.");
const size = width && height ? { width: Number(width), height: Number(height) } : undefined;
const print = (line: string): void => void process.stdout.write(`${line}\n`);
const unknown = positionals.filter((id) => !journeys.some((journey) => journey.id === id));
if (unknown.length > 0) throw new Error(`Unknown journeys: ${unknown.join(", ")}`);
const chosen = journeys.filter(({ id }) => positionals.length === 0 || positionals.includes(id));

if (values.list) {
  for (const { id, starts, title } of chosen) print(`${id}  [${starts}]  ${title}`);
} else {
  if (!values.target || !values.output)
    throw new Error(
      "Usage: run.ts --target <target.json> --output <folder> [--window WIDTHxHEIGHT] [journey…]",
    );
  const on = target.parse(JSON.parse(await readFile(values.target, "utf8")));
  const results: { id: string; result: "passed" | "failed" | "skipped"; failure?: string }[] = [];
  for (const journey of chosen) {
    if (!on.start[journey.starts]) {
      results.push({ id: journey.id, result: "skipped" });
      print(`skipped  ${journey.id}: ${on.name} has no "${journey.starts}" start`);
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
  // A journey asked for by name must have run.
  const bad = results.some(
    ({ result }) => result === "failed" || (result === "skipped" && positionals.length > 0),
  );
  process.exitCode = bad ? 1 : 0;
}
