// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual only. One fresh, tool-free turn per scene and arm. Never repeat
// a started attempt on resume. Generated prompts contain fictional data only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { model, parseTurn, withInference } from "./luna.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function checkRoot(root: string) {
  const dir = lstatSync(root);
  if (
    !isAbsolute(root) ||
    realpathSync(root) !== root ||
    !dir.isDirectory() ||
    !modeLacks(dir, 0o077) ||
    !callerOwns(dir)
  )
    throw Error("Expected an absolute, private study directory");
}
export function argumentsFor<T extends string>(
  options: readonly T[],
): {
  mode: "dry" | "report" | "--manual-gpt-6-luna";
  bank: T;
  root: string;
  guard: string | undefined;
} {
  const [mode, bank, root, guard, ...extra] = process.argv.slice(2);
  if (
    process.env.CI ||
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    (mode !== "dry" && mode !== "report" && mode !== "--manual-gpt-6-luna") ||
    !options.includes(bank as T) ||
    !root ||
    extra.length ||
    (mode === "--manual-gpt-6-luna" ? !guard || !isAbsolute(guard) : guard !== undefined)
  )
    throw Error(
      "Expected dry|report|--manual-gpt-6-luna bank /absolute/private/directory [live-quota-guard]",
    );
  checkRoot(root);
  return { mode, bank: bank as T, root, guard };
}

type ManualSession = ReturnType<typeof argumentsFor>;
export async function replay<T extends { input: string }>(
  session: ManualSession,
  plan: unknown,
  packets: { arm: string; dir: string; unit: T }[],
  receipt: (arm: string) => unknown,
  record: (arm: string, unit: T, answer: unknown, usage?: ReturnType<typeof parseTurn>) => void,
) {
  const { mode, root, guard } = session;
  const live = mode === "--manual-gpt-6-luna";
  checkRoot(root);
  if (new Set(packets.map((p) => p.dir)).size !== packets.length)
    throw Error("Duplicate study position");
  for (const { dir } of packets)
    if (
      join(root, dir.slice(root.length + 1)) !== dir ||
      !/^[a-zA-Z0-9-]+$/u.test(dir.slice(root.length + 1))
    )
      throw Error("Invalid study arm");
  const seal = JSON.stringify(plan);
  const protocol = sha(seal);
  const save = (file: string, x: unknown) =>
    writeFileSync(file, JSON.stringify(x) + "\n", { flag: "wx", mode: 0o600 });
  const path = join(root, "plan.json");
  if (mode === "dry") save(path, JSON.parse(seal));
  if (!lstatSync(path).isFile() || readFileSync(path, "utf8").trim() !== seal)
    throw Error("Changed inputs");
  let completed = 0;
  await withInference(live ? "live" : undefined, (invoke) => {
    for (const [i, { dir, arm, unit }] of packets.entries()) {
      if (mode === "dry") {
        record(arm, unit, undefined);
        continue;
      }
      const shape = receipt(arm);
      const intent = { input: sha(unit.input), protocol };
      // Multiple arms can send identical prompts. Tie each transcript
      // to just one reservation even when another input is identical.
      const key = (log: string) =>
        sha(
          JSON.stringify([protocol, i, dir.slice(root.length + 1), arm, shape, intent.input, log]),
        );
      if (!existsSync(dir) && live) {
        execFileSync(guard!, [], { timeout: 30000, stdio: "ignore" });
        mkdirSync(dir, { mode: 0o700 });
        save(join(dir, "response-schema.json"), shape);
        save(join(dir, "reservation.json"), intent);
        invoke(dir, unit.input);
        save(join(dir, "finished.json"), {
          events: key(readFileSync(join(dir, "events.jsonl"), "utf8")),
        });
      }
      if (existsSync(dir)) checkRoot(dir);
      let answer: unknown;
      let usage: ReturnType<typeof parseTurn> | undefined;
      if (existsSync(join(dir, "finished.json"))) {
        for (const f of [
          "events.jsonl",
          "response-schema.json",
          "reservation.json",
          "finished.json",
        ]) {
          if (!lstatSync(join(dir, f)).isFile()) throw Error("Invalid receipt file");
        }
        const log = readFileSync(join(dir, "events.jsonl"), "utf8");
        const reservation = JSON.parse(readFileSync(join(dir, "reservation.json"), "utf8"));
        if (
          reservation.input !== intent.input ||
          reservation.protocol !== protocol ||
          readFileSync(join(dir, "response-schema.json"), "utf8").trim() !==
            JSON.stringify(shape) ||
          JSON.parse(readFileSync(join(dir, "finished.json"), "utf8")).events !== key(log)
        )
          throw Error("Changed receipt");
        const t = parseTurn(log);
        usage = t;
        answer = JSON.parse(t.text);
        completed++;
        if (live) process.stderr.write("completed " + completed + "/" + packets.length + "\n");
      }
      record(arm, unit, answer, usage);
    }
  });

  return { model, bank: session.bank, completed, assigned: packets.length, protocol };
}
