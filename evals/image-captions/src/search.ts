// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `npm run caption-eval:search` — whether a photo is found by what a person
 * wrote about it: by its picture alone, by its description alone, and by both.
 *
 * The descriptions come from earlier runs of `caption-eval`; a stand-in
 * for the vision model gives them back, so the three ways are compared on the
 * same words. Searches go to `POST /search` of a real gateway with a real
 * text embedder and image embedder, both on this machine.
 *
 * Manual invocation only — never part of `npm run test`, CI or any hook.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pause, startGateway } from "./gateway.js";
import { listPictures, loadPicture, type LoadedPicture } from "./pictures.js";
import { digest, startRecorder } from "./recorder.js";
import type { Row } from "./score.js";

const { values: flags, positionals: runs } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    text: { type: "string", default: "http://127.0.0.1:8001" },
    "text-model": { type: "string", default: "Qwen/Qwen3-Embedding-0.6B" },
    images: { type: "string" },
    "image-model": { type: "string" },
  },
});

/** A person's caption as a search: its first words, without "In this image we can see". */
export function asSearch(caption: string): string {
  return caption
    .split(".")[0]!
    .replace(/^(In|On) (this|the) (image|picture|photo|foreground)[^,]{0,40},?\s*/, "")
    .replace(/^(I|we|you) (can )?see\s*/i, "")
    .replace(/^(this is|there (is|are))\s*/i, "")
    .trim()
    .split(/\s+/)
    .slice(0, 12)
    .join(" ");
}

const SETTLE_MS = 20_000;

async function main(): Promise<void> {
  if (!flags.out || !flags.images || !flags["image-model"] || runs.length === 0) {
    throw new Error(
      "usage: caption-eval:search -- --out <file> --images <server> --image-model <id> <run.json>…",
    );
  }
  const said = new Map<string, string>();
  for (const file of runs) {
    const { rows } = JSON.parse(readFileSync(file, "utf8")) as { rows: Row[] };
    for (const { id, description } of rows) said.set(id, description || "NOTHING");
  }
  const cache = join(homedir(), ".cache", "omnesis-caption-eval");
  const pictures: LoadedPicture[] = [];
  for (const picture of [...listPictures("main"), ...listPictures("more")]) {
    if (said.has(picture.id)) pictures.push(await loadPicture(picture, cache));
  }
  const { colourOf } = await import("../../../packages/collector/src/e2e/image-embed-server.js");
  const describer = await startRecorder("http://127.0.0.1:9", {
    answers: new Map(pictures.map(({ id, bytes }) => [digest(bytes), said.get(id)!])),
    otherwise: (picture) => colourOf(Buffer.from(picture)),
  });
  const gateway = await startGateway();
  try {
    const configure = async (inference: unknown) => {
      const { ok, text } = await gateway.configure({ inference });
      if (!ok) throw new Error(text);
    };
    await configure({
      backends: {
        words: { type: "http", url: flags.text },
        pictures: { type: "http", url: flags.images },
        describer: { type: "http", url: describer.url },
      },
    });
    await configure({ assignments: { embedder: `words/${flags["text-model"]}` } });
    for (const [i, picture] of pictures.entries()) await gateway.send(picture, i);

    const searches = pictures.flatMap(({ id, group, caption, text }) => [
      { id, group, kind: "caption", query: asSearch(caption) },
      ...(text ?? []).slice(0, 1).map((words) => ({ id, group, kind: "text", query: words })),
    ]);
    const ranks: Record<string, Array<number | null>> = {};
    const measure = async (way: string) => {
      await pause(SETTLE_MS);
      const found: Array<number | null> = [];
      for (const { id, query } of searches) {
        const at = (await gateway.search(query)).findIndex((hit) => hit.id === id);
        found.push(at === -1 ? null : at + 1);
      }
      ranks[way] = found;
      for (const kind of ["caption", "text"]) {
        const mine = found.filter((_, i) => searches[i]!.kind === kind);
        const within = (n: number) => mine.filter((rank) => rank !== null && rank <= n).length;
        process.stdout.write(
          `${way}, by ${kind}: first ${within(1)}, in five ${within(5)}, in ten ${within(10)} of ${mine.length}\n`,
        );
      }
    };
    const until = async (done: () => Promise<boolean>) => {
      while (!(await done())) await pause(2_000);
    };
    const indexed = (documents: number) =>
      until(async () => (await gateway.indexedChunks()) >= documents);

    await indexed(pictures.length);
    await measure("neither");
    await configure({ assignments: { "image-embedder": `pictures/${flags["image-model"]}` } });
    await until(async () => (await gateway.status()).imageSearch?.state === "ready");
    await measure("pictures");
    await configure({ assignments: { "image-captioner": "describer/earlier" } });
    await until(async () => (await gateway.captions()).state === "ready");
    await indexed(pictures.length + (await gateway.captions()).described);
    await measure("both");
    await configure({ assignments: { "image-embedder": null } });
    await measure("descriptions");
    writeFileSync(
      flags.out,
      JSON.stringify({ pictures: pictures.length, searches, ranks }, null, 1),
    );
  } finally {
    await gateway.stop();
    await describer.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  },
);
