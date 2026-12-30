// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual owner-chat evaluation. Both arms open a fresh gateway from an
// immutable fictional library. The gateway never receives an answer key.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deserialize, serialize } from "node:v8";
import Database from "better-sqlite3";
import { z } from "zod";
import { receipts } from "../awareness/arrival-proof.mjs";
import { opening } from "../awareness/return-score.mjs";
import { openBridge } from "../dialogue-bridge.mjs";
import { dialogueRoster, type DialogueDocuments } from "../dialogue-documents.mjs";
import { ask } from "../dialogue-gateway.mjs";
import {
  dialogue,
  MODEL,
  puppet,
  type RunModel,
  type Guard,
  type Round,
} from "../dialogue-protocol.mjs";
import { deliveredCitedAnswer } from "../dialogue-run.mjs";
import { isolate } from "../gateway.mjs";
import { readyIndex } from "../open/transfer-roster.mjs";
import { clock, digest } from "./cases.mjs";
import type { Trace } from "../dialogue-trace.mjs";
import type { Bank } from "./mixed-library.mjs";

type Image = {
  image: Buffer;
  checksum: string;
  inventory: string;
  requests: { i: number; ask: string }[];
};
export type MixedImages = {
  bank: Bank;
  versions: Image[];
  rosterDigest: string;
  snapshot: string;
};
export type MixedDriver = {
  stop: AbortSignal;
  run: RunModel;
  guard?: Guard;
  begin?: (number: number, info: { stamp: string; inputBytes: number }) => void;
  finish?: (number: number, usage: NonNullable<Round["usage"]> & { ms: number }) => void;
  issue?: (action: string) => void;
  phase?: (name: string) => void;
};
export type MixedResult = {
  trace: Trace;
  chatMs: number;
  rounds: Round[];
  reads: { step: number; id: string; body: string }[];
  leads: { step: number; id: string }[];
};

type Row = {
  id: string;
  sourceId: string;
  title: string;
  content: string;
  created: string;
  updated: string;
};

function inventory(db: Database.Database) {
  if (
    db.prepare("SELECT 1 FROM knowledge_nodes LIMIT 1").get() ||
    db.prepare("SELECT 1 FROM cognition_runs LIMIT 1").get()
  )
    throw Error("Unexpected maintenance before dialogue");
  return db
    .prepare<[], Row>(
      `SELECT id,source_id sourceId,title,content,source_created_at created,
      source_updated_at updated FROM documents ORDER BY id`,
    )
    .all();
}

const checksum = (image: Buffer) => createHash("sha256").update(image).digest("hex");

// SQLite page layout and migration times can differ across launches. Pair
// by actual document inventory. Separately check each acquired byte image.
function fingerprint(bank: Bank, rosterDigest: string, versions: Image[]) {
  return digest([clock, bank, rosterDigest, versions.map((v) => [v.inventory, v.requests])]);
}

// Keep the synthetic clock and test-only store in a separate process.
// Only the local child writes to this pipe, never the model.
export function mixedImages(bank: Bank): MixedImages {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", fileURLToPath(import.meta.url), bank],
    {
      stdio: ["ignore", "ignore", "inherit", "pipe"],
      timeout: 180_000,
      maxBuffer: 96 * 1024 * 1024,
      env: {
        ...process.env,
        NODE_ENV: "test",
        OMNESIS_RUNTIME_MODE: "test",
        OMNESIS_TELEMETRY: "off",
        OMNESIS_LOG_LEVEL: "error",
        ARCHIVE_EVAL_WORKER: "1",
      },
    },
  );
  if (child.status !== 0 || child.error || !child.output[3])
    throw child.error ?? Error("Mixed imaging failed");
  return deserialize(child.output[3]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV !== "test" || process.env.ARCHIVE_EVAL_WORKER !== "1")
    throw Error("Use the mixed conversation runner");
  const { mock } = await import("node:test");
  const { worlds } = await import("./mixed-library.mjs");
  const { loadArchive } = await import("../archive/store.mjs");
  const bank = z.enum(["practice", "alternates", "contrast", "crowded"]).parse(process.argv[2]);
  mock.timers.enable({ apis: ["Date"], now: clock });
  try {
    const library = worlds(bank, true);
    const versions: Image[] = [];
    for (const { originals, requests } of library.versions) {
      const store = await loadArchive(originals, []);
      try {
        const rows = inventory(store.db);
        if (
          rows.length !== originals.length ||
          rows.some((r, i) => {
            const o = originals[i]!;
            return (
              r.id !== o.id ||
              r.sourceId !== o.source ||
              r.title !== o.title ||
              r.content !== o.body ||
              r.created !== o.at ||
              r.updated !== o.at
            );
          })
        )
          throw Error("Changed mixed originals");
        const image = store.db.serialize();
        versions.push({
          image,
          checksum: checksum(image),
          inventory: digest(rows),
          requests: requests.map(({ i, ask }) => ({ i, ask })),
        });
      } finally {
        await store.close();
      }
    }
    const rosterDigest = digest(library.scenes);
    writeFileSync(
      3,
      serialize({
        bank,
        versions,
        rosterDigest,
        snapshot: fingerprint(bank, rosterDigest, versions),
      } satisfies MixedImages),
    );
  } finally {
    mock.timers.reset();
  }
}

const calendarDay = new Date(clock).toLocaleDateString("en-US", {
  dateStyle: "full",
  timeZone: "UTC",
});
const latest = z.array(z.object({ role: z.string(), content: z.string().nullable() }));
const alternatives = z.object({
  unopened: z.array(z.object({ documentId: z.string() })).optional(),
});
let running = false;

export async function mixedChat(
  images: MixedImages,
  position: number,
  driver: MixedDriver,
): Promise<MixedResult> {
  const { bank, versions, rosterDigest, snapshot } = images;
  const [match, extra] = versions.flatMap((v) =>
    v.requests.filter((r) => r.i === position).map((r) => ({ v, question: r.ask })),
  );
  if (!match || extra || snapshot !== fingerprint(bank, rosterDigest, versions))
    throw Error("Changed or missing request");
  if (checksum(match.v.image) !== match.v.checksum) throw Error("Changed mixed image");
  if (driver.run !== puppet && !driver.guard) throw Error("Missing conversation guard");
  if (running) throw Error("One isolated conversation at a time");
  const { stop, phase = () => {} } = driver;
  stop.throwIfAborted();
  const { v, question } = match;
  // Copy before the first await so a caller cannot change the active image.
  const bytes = Buffer.from(v.image);
  const before = v.inventory;
  const env = process.env;
  const home = mkdtempSync(join(tmpdir(), "mixed-chat-"));
  running = true;
  process.env = { PATH: env.PATH, LANG: env.LANG, HOME: home, TMPDIR: tmpdir(), TZ: "UTC" };
  const restore = isolate();
  let bridge: Awaited<ReturnType<typeof openBridge>> | undefined;
  try {
    phase("setup");
    let proof: ReturnType<typeof receipts>;
    const leads: MixedResult["leads"] = [];
    let number = 0;
    const measured: RunModel = async (system, input, signal, schema, offer) => {
      number++;
      phase("context");
      if (number === 1 && !system.includes(calendarDay)) throw Error("Wrong owner day");
      if (number > 1) {
        const last = latest.parse(JSON.parse(input)).at(-1);
        if (last?.role !== "tool" || !last.content) throw Error("Missing model receipt");
        const result: unknown = JSON.parse(last.content);
        proof.model(result);
        for (const item of alternatives.parse(result).unopened ?? [])
          leads.push({ step: number - 1, id: item.documentId });
      }
      phase("reservation");
      signal.throwIfAborted();
      driver.begin?.(number, {
        stamp: digest([system, input, schema]),
        inputBytes: Buffer.byteLength(system) + Buffer.byteLength(input),
      });
      signal.throwIfAborted();
      phase("model");
      const start = performance.now();
      const output = await driver.run(system, input, signal, schema, offer);
      const { inputTokens, cachedTokens, outputTokens } = output;
      driver.finish?.(number, {
        inputTokens,
        cachedTokens,
        outputTokens,
        ms: Math.round(performance.now() - start),
      });
      phase("translation");
      return output;
    };
    const session = dialogue(question, measured, driver.guard, { limit: 4 });
    bridge = await openBridge({
      ...session,
      complete: async (...args) => {
        const result = await session.complete(...args);
        const action = session.rounds.at(-1)?.outcome;
        if (!action) throw Error("Missing conversation action");
        driver.issue?.(action);
        return result;
      },
    });
    const { SyntheticE2EHarness } =
      await import("../../../packages/collector/src/e2e/synth-harness.js");
    const h = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      labFeatures: { brain: true, tasks: false, watches: false },
      extraGatewayConfig: {
        brain: { bootstrap: { enabled: false }, mergeAdjudication: { enabled: false } },
        agent: { useBrainKnowledgeMode: "check_stale_claims" },
      },
      extraGatewayEnv: {
        OMNESIS_CHAT_DEBOUNCE_MS: "0",
        TZ: "UTC",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(clock),
      },
      extraInference: {
        backends: { mixed: bridge.backend },
        assignments: { agent: "mixed/" + MODEL, "background-agent": "missing/parked" },
        allowRemoteInference: false,
      },
    });
    try {
      phase("startup");
      writeFileSync(h.getDbPath(), bytes, { flag: "wx", mode: 0o600 });
      await h.start();
      const status = await h.gatewayJson<{
        lab: { brain: boolean; tasks: boolean };
        brain: { active: boolean };
      }>("/status", { signal: stop });
      if (!status.lab.brain || status.lab.tasks || status.brain.active !== false)
        throw Error("Unexpected Brain state");
      const drained = await h.stopSyncLoopsAndDrain();
      if (drained.inflight || drained.timedOut) throw Error("Active collector");
      phase("index");
      const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
      let rows: Row[];
      try {
        await readyIndex(h, db, stop);
        phase("inventory");
        rows = db.transaction(() => inventory(db))();
      } finally {
        db.close();
      }
      if (digest(rows) !== before) throw Error("Changed mixed inventory");
      const book = new Map(rows.map((row) => [row.id, row]));
      const documents = dialogueRoster(book, new Map());
      proof = receipts(
        rows.map(({ id, content }) => ({ id, key: id, body: content, qualified: {} })),
      );
      const reads: { id: string; body: string }[] = [];
      const owner: DialogueDocuments = {
        ...documents,
        checkResult: (tool, value, fail, args) => {
          const result = documents.checkResult(tool, value, fail, args);
          if (args !== undefined) proof.owner(value);
          return result;
        },
        opening: {
          reads,
          observe: (system) => {
            const { ids } = opening(system, book);
            proof.opening(ids);
            for (const id of ids) reads.push({ id, body: book.get(id)!.content });
          },
          receipt: () => ({
            status: reads.length ? "opened" : "no-context",
            eligible: reads.length,
          }),
        },
      };
      // The isolated gateway has already inherited the scratch home. Only
      // the caller's model and quota check need their usual local runtime.
      if (env.HOME) process.env.HOME = env.HOME;
      if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
      const arm = bridge.arm;
      const { trace, chatMs } = await ask(
        h,
        owner,
        question,
        (signal, docs) => arm(signal, { ...docs, checkResult: documents.checkResult }),
        stop,
        phase,
      ).catch((error: unknown) => {
        if (session.failure && session.failure !== "model") phase("request-" + session.failure);
        throw error;
      });
      phase("delivery");
      const { rounds } = session;
      const last = rounds.at(-1);
      if (
        session.failure ||
        !last ||
        (!session.done && !deliveredCitedAnswer(rounds, trace)) ||
        (last.outcome === "answer" ? rounds.length - 1 : rounds.length) !== trace.steps.length ||
        !trace.steps.every((s, i) => s.tool === rounds[i]?.outcome)
      )
        throw Error("Unconfirmed final reply");
      proof.finish(trace);
      return {
        trace,
        chatMs,
        rounds,
        leads,
        reads: [
          ...reads.map((r) => ({ ...r, step: 0 })),
          ...trace.steps.flatMap((s, i) => s.reads.map((r) => ({ ...r, step: i + 1 }))),
        ],
      };
    } finally {
      await h.destroy();
    }
  } finally {
    restore();
    process.env = env;
    try {
      await bridge?.close();
    } finally {
      running = false;
      rmSync(home, { force: true, recursive: true });
    }
  }
}
