// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { episodes } from "./cases.js";
import { fixedPackets } from "./pressure-score.mjs";
import { database, populate } from "./replay.mjs";
import { counts, retrieve, type ColdPacket, type Plan } from "./recall.mjs";
import { questions, replayTimeline, timelineExtension } from "./stream-replay.mjs";
import type { SearchPort } from "@omnesis/agent";

const [
  root,
  split = "dev",
  planFile,
  engine = "fts",
  budget = "6",
  followFile,
  links = "on",
  cacheRoot,
  vectorLimit = "all",
  writerPath,
  afterSelection,
  refinement,
] = process.argv.slice(2);
const admitted = writerPath?.startsWith("admitted:") ?? false;
const wiki =
  writerPath === "-" ? undefined : admitted ? writerPath!.slice("admitted:".length) : writerPath;
if (writerPath !== undefined && writerPath !== "-" && !wiki) throw Error("Missing wiki path");
if (!root || !isAbsolute(root))
  throw Error("Pass absolute private scratch path, question set and optional plan");
if (!["fts", "records", "gateway", "hybrid", "vectors"].includes(engine) || !/^[1-8]$/.test(budget))
  throw Error("Pass fts|records|gateway|hybrid|vectors and a read limit of 1–8");
if (!["on", "off"].includes(links) || (!split.startsWith("stream-") && links !== "on"))
  throw Error("Link ablation is only valid on stream runs");
if (
  engine === "vectors" &&
  (!split.startsWith("stream-") ||
    !cacheRoot ||
    !isAbsolute(cacheRoot) ||
    !/^([1-9]\d*|all)$/.test(vectorLimit))
)
  throw Error("Vectors require a stream set, an absolute private cache and a size or all");
const vectors =
  engine === "vectors" && cacheRoot
    ? { cacheRoot, ...(vectorLimit === "all" ? {} : { documentLimit: Number(vectorLimit) }) }
    : undefined;
const transfer = split === "stream-transfer-dev";
if (wiki && ((!transfer && split !== "stream-dev") || links !== "on" || !isAbsolute(wiki)))
  throw Error("A saved wiki needs a development stream, links and an absolute writer path");
const unfiltered = wiki
  ? (await import("./wiki-checkpoint.mjs")).verifiedHistory(
      wiki,
      transfer ? (await import("./wiki-transfer.mjs")).transferDates.length : undefined,
      transfer ? "transfer" : undefined,
    )
  : undefined;
const history =
  admitted && unfiltered
    ? (await import("./wiki-admission.mjs")).admittedHistory(
        unfiltered,
        transfer ? (await import("./wiki-transfer.mjs")).transferCorpus : undefined,
      )
    : unfiltered;
const selected = questions(split);
const load = (file: string | undefined): Plan =>
  file && file !== "-" ? JSON.parse(readFileSync(file, "utf8")) : {};
if (followFile?.startsWith("survey:") && !isAbsolute(followFile.slice(7)))
  throw Error("Survey selections require an absolute path");
const plan = load(planFile),
  survey =
    followFile === "survey"
      ? {}
      : followFile?.startsWith("survey:/")
        ? load(followFile.slice(7))
        : undefined,
  follow = survey ? load(afterSelection) : load(followFile);
if (
  afterSelection &&
  (!survey ||
    !isAbsolute(afterSelection) ||
    !followFile?.startsWith("survey:/") ||
    Object.keys(follow).length !== selected.length ||
    selected.some(({ id }) => !Object.hasOwn(follow, id)))
)
  throw Error("Follow-up requires a survey and a complete bound plan");
if (
  followFile?.startsWith("survey:") &&
  (!survey ||
    !selected.length ||
    Object.keys(survey).length !== selected.length ||
    selected.some(
      ({ id }) =>
        !Object.hasOwn(survey, id) ||
        !Array.isArray(survey[id]) ||
        !survey[id]?.length ||
        survey[id]?.some((s) => typeof s !== "string"),
    ))
)
  throw Error("Missing or invalid survey selections");
if (
  !survey &&
  split.startsWith("stream-") &&
  followFile &&
  followFile !== "-" &&
  (!isAbsolute(followFile) ||
    Object.keys(follow).length !== selected.length ||
    selected.some(({ id }) => !Object.hasOwn(follow, id)))
)
  throw Error("Use the complete bound after-selection.json from the first read");
const refine = refinement === "survey" ? {} : refinement ? load(refinement) : undefined;
if (
  refinement &&
  (!afterSelection ||
    (refinement !== "survey" &&
      (!isAbsolute(refinement) ||
        !refine ||
        !Object.keys(refine).length ||
        Object.keys(refine).some((id) => !selected.some((p) => p.id === id)))))
)
  throw Error("Invalid refinement file");
const strategies = ["direct", "recall"] as const;
mkdirSync(root, { mode: 0o700, recursive: true });
const save = (
  strategy: string,
  run: { packets: ColdPacket[]; corpus: string; added?: number; removed?: number },
) => {
  if (split.startsWith("stream-pressure-") && strategy === "recall") {
    writeFileSync(
      join(root, "fixed.json"),
      JSON.stringify({
        split,
        diagnostic: "neutral-evidence",
        corpus: run.corpus,
        packets: fixedPackets(run.packets, split),
      }),
      { mode: 0o600, flag: "wx" },
    );
  }
  if (refinement === "survey" && strategy === "recall") {
    // Only questions with a gap and a non-empty menu incur a selector call.
    writeFileSync(
      join(root, "gaps.json"),
      JSON.stringify({
        split,
        diagnostic: "partial-refinement",
        corpus: run.corpus,
        packets: run.packets.filter((p) => p.refinement),
      }),
      { mode: 0o600, flag: "wx" },
    );
  }
  const summary = counts(run.packets);
  writeFileSync(
    join(root, strategy + ".json"),
    JSON.stringify({
      engine,
      budget,
      split,
      ...(split.startsWith("stream-") ? { links } : {}),
      ...(wiki ? { publication: admitted ? "diversity" : "all" } : {}),
      summary,
      ...run,
    }),
    { mode: 0o600, flag: "wx" },
  );
  process.stdout.write(
    JSON.stringify({ strategy, summary, added: run.added, removed: run.removed }) + "\n",
  );
};
if (split.startsWith("stream-")) {
  if (engine !== "records" && !vectors && engine !== "gateway")
    throw Error("Incremental replay requires the records, gateway or vectors engine");
  for (const strategy of engine === "gateway" ? (["gateway-pair"] as const) : strategies) {
    const { direct, ...run } = await replayTimeline(
      selected,
      strategy,
      plan,
      Number(budget),
      follow,
      links === "on",
      vectors,
      history,
      timelineExtension(split),
      survey,
      refine,
    );
    if (direct) save("direct", { ...run, packets: direct });
    save(strategy === "direct" ? "direct" : "recall", run);
  }
} else {
  const db = database();
  try {
    const replay = populate(db, episodes, engine === "records" ? "records" : true);
    const run = async (port?: SearchPort) => {
      for (const strategy of strategies) {
        const packets = await retrieve(
          db,
          replay,
          selected,
          strategy,
          plan,
          Number(budget),
          port,
          follow,
          undefined,
          survey,
          refine,
        );
        save(strategy, { corpus: replay.fingerprint, packets });
      }
    };
    if (engine === "gateway" || engine === "hybrid") {
      const { withGateway } = await import("./gateway.mjs");
      await withGateway(db, engine, run);
    } else await run();
  } finally {
    db.close();
  }
}
