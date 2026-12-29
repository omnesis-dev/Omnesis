// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `npm run caption-eval` — have a real vision model describe real pictures
 * through the real gateway, and write down what it said and what it cost.
 *
 * It boots an isolated gateway from this checkout, sends it the pictures as a
 * phone does, assigns the model through the configuration route, so the model
 * check runs too, and waits until nothing is left to describe. A recorder
 * between the gateway and the model server notes every request.
 *
 * Manual invocation only — never part of `npm run test`, CI or any hook.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { pause, startGateway } from "./gateway.js";
import { listPictures, loadPicture, type LoadedPicture } from "./pictures.js";
import { digest, startRecorder } from "./recorder.js";
import { measure, summarize, type Row } from "./score.js";

const { values: flags } = parseArgs({
  options: {
    url: { type: "string" },
    model: { type: "string" },
    out: { type: "string" },
    set: { type: "string", default: "tune" },
    /** `2/4`: the second of four equal parts of the set. */
    part: { type: "string", default: "1/1" },
    /** Take the pictures out of every request, as a server that ignores them does. */
    blind: { type: "boolean", default: false },
    /** Ask only whether the model may be assigned. */
    "check-only": { type: "boolean", default: false },
    minutes: { type: "string", default: "300" },
  },
});

const say = (line: string) =>
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);

async function main(): Promise<void> {
  const { url, model, out } = flags;
  if (!url || !model || !out) {
    throw new Error("usage: caption-eval -- --url <server> --model <id> --out <file.json>");
  }
  const cache = join(homedir(), ".cache", "omnesis-caption-eval");
  const [part, parts] = flags.part.split("/").map(Number) as [number, number];
  const pictures: LoadedPicture[] = [];
  if (!flags["check-only"]) {
    for (const [i, picture] of listPictures(flags.set).entries()) {
      if (i % parts === part - 1) pictures.push(await loadPicture(picture, cache));
    }
  }
  const byDigest = new Map(pictures.map((picture) => [digest(picture.bytes), picture.id]));

  const recorder = await startRecorder(url.replace(/\/+$/, ""), {
    blind: flags.blind,
    onCall: (call) =>
      say(
        `${byDigest.get(call.picture) ?? "test picture"}: ${call.abandoned ? "abandoned" : call.status} in ${Math.round(call.ms / 1000)}s, ` +
          `${call.promptTokens ?? "?"}+${call.completionTokens ?? "?"} tokens, ${call.finish ?? ""} ` +
          JSON.stringify((call.error ?? call.reply ?? "").slice(0, 120)),
      ),
  });
  const gateway = await startGateway();
  try {
    for (const [i, picture] of pictures.entries()) await gateway.send(picture, i);
    say(`Sent ${pictures.length} pictures`);

    await gateway.configure({
      inference: { backends: { vision: { type: "http", url: recorder.url } } },
    });
    const asked = Date.now();
    const verdict = await gateway.configure({
      inference: { assignments: { "image-captioner": `vision/${model}` } },
    });
    const check = { ...verdict, ms: Date.now() - asked, calls: recorder.calls.length };
    say(`Model check: ${verdict.ok ? "accepted" : `refused: ${verdict.text}`} in ${check.ms} ms`);

    const started = Date.now();
    const deadline = started + Number(flags.minutes) * 60_000;
    let status = await gateway.captions();
    while (verdict.ok && pictures.length > 0 && Date.now() < deadline) {
      await pause(2_000);
      status = await gateway.captions();
      if (status.waiting === 0) break;
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const kept = await gateway.kept();
    const rows: Row[] = pictures.map(({ bytes, width, height, ...picture }) => {
      const calls = recorder.calls.filter((call) => call.picture === digest(bytes));
      return measure({ ...picture, width, height }, kept.get(picture.id) ?? "", calls);
    });
    const summary = summarize(rows);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(
      out,
      JSON.stringify(
        {
          model,
          set: flags.set,
          blind: flags.blind,
          check,
          status,
          seconds,
          summary,
          rows,
          calls: recorder.calls,
        },
        null,
        1,
      ),
    );
    say(`${JSON.stringify(status)}\n${JSON.stringify(summary, null, 1)}`);
  } finally {
    await gateway.stop();
    await recorder.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  },
);
