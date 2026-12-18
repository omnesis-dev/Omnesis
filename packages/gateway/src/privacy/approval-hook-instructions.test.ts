// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { createAccessLevel } from "../access/store-levels.js";
import { setLabFlag } from "../lab/store.js";
import { setHostAgentGrant, setHostIdentityBinding } from "../access/store-host-identity.js";
import { directWriteGate, type WriteGate } from "../write-gate.js";
import { writerHandlers } from "../scheduler/writer-handlers.js";
import {
  decideWatchInstructionsChange,
  getWatchInstructions,
  requestWatchInstructionsChange,
  saveWatchInstructions,
} from "../subscriptions/watch-instructions.js";
import { createWatchInstructionsApprovalHookAdapter } from "./approval-hook-instructions.js";
import type { WatchInstructionsHookSnapshot } from "../subscriptions/watch-instructions.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "./approval-hook.js";

const watchId = "wat_fictional";
const grantId = "grant-fictional";

describe("Watch instructions approval hook adapter", () => {
  let db: Database.Database;
  let now: number;
  let enabled: boolean;
  let adapter: ApprovalHookAdapter;
  let writer: WriteGate;

  beforeEach(() => {
    now = 1_800_000_000_000;
    enabled = true;
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    runSchemaSetup(db);
    db.prepare(
      `INSERT INTO access_principals (id,name,kind,created_at,updated_at)
      VALUES ('principal-fictional','Fictional research service','interactive',?,?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO access_grants (id,principal_id,name,created_at,updated_at)
      VALUES (?,'principal-fictional','Fictional connection',?,?)`,
    ).run(grantId, now, now);
    db.prepare(
      `INSERT INTO answer_workflows (id,owner_id,name,purpose,created_at,expires_at)
      VALUES ('workflow-fictional','principal-fictional','Fictional report Watch','Review invented project reports',?,?)`,
    ).run(now, now + 600_000);
    db.prepare(
      `INSERT INTO access_grant_capabilities
      (grant_id,capability,source_mode,source_ids,release_mode,watches)
      VALUES (?,'answer','all','[]','unreviewed','ask')`,
    ).run(grantId);
    seedRecord("record-fictional", now + 60_000);
    saveWatchInstructions(db, {
      grantId,
      watchId,
      version: { instructions: "Summarize the invented report.", prefer: "same_conversation" },
      now,
    });
    requestWatchInstructionsChange(db, {
      grantId,
      watchId,
      version: { instructions: "List action items in the invented report.", prefer: "fresh_run" },
      now,
    });
    writer = directWriteGate(db);
    adapter = createWatchInstructionsApprovalHookAdapter({
      db,
      writeGate: writer,
      isWatchesEnabled: () => enabled,
      now: () => now,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    db.close();
  });

  function seedRecord(id: string, expiresAt: number | null): void {
    db.prepare(
      `INSERT INTO subscriptions
      (id,access_grant_id,owner_id,workflow_id,client_request_id,request_fingerprint,status,created_at,updated_at,expires_at)
      VALUES (?,?,'principal-fictional','workflow-fictional',?,'fingerprint','active',?,?,?)`,
    ).run(id, grantId, id, now, now, expiresAt);
    db.prepare(
      `INSERT INTO subscription_revisions
      (subscription_id,revision,workflow_id,condition_json,reaction_json,interpretation_json,compiled_plan_json,compiler_version,policy_revision,created_at,expires_at)
      VALUES (?,1,'workflow-fictional',?,?,?,?, 'test','fictional-policy',?,?)`,
    ).run(
      id,
      JSON.stringify({
        kind: "natural-language",
        description: "An invented project report arrives",
      }),
      JSON.stringify({ kind: "agent-workflow", instruction: "Review the invented project report" }),
      JSON.stringify({ summary: "A fictional report arrived", pushDetail: "existence" }),
      JSON.stringify({
        version: 5,
        predicate: {
          kind: "watch-v2",
          watchId,
          watchName: "Fictional reports",
          evidence: "documents",
          authoredBy: "integration",
        },
      }),
      now,
      expiresAt,
    );
  }
  async function pending(): Promise<ApprovalHookPending> {
    const value = (await adapter.list())[0];
    if (!value) throw new Error("Missing fixture proposal");
    return value;
  }

  it("presents the exact current and proposed versions, requester, purpose and condition", async () => {
    const value = await pending();
    expect(value).toMatchObject({ kind: "watch-instructions", expiresAt: now + 60_000 });
    expect(value.review?.title).toBe("Review proposed instructions");
    expect(value.review?.text).toContain("Fictional research service");
    expect(value.review?.text).toContain("Review invented project reports");
    expect(value.review?.text).toContain("An invented project report arrives");
    expect(value.review?.text).toContain("Summarize the invented report.");
    expect(value.review?.text).toContain("List action items in the invented report.");
    expect(value.review?.text).toContain("same_conversation");
    expect(value.review?.text).toContain("fresh_run");
    expect(await adapter.get(value.id)).toEqual(value);
  });

  it("keeps private compiled plans out of the disclosed review while binding their digest", async () => {
    const value = await pending();
    const guard = value.guard as WatchInstructionsHookSnapshot;
    const publicText = JSON.stringify({ disclosure: value.disclosure, review: value.review });
    expect(publicText).not.toContain("compiledPlanJson");
    expect(publicText).not.toContain(guard.record.compiledPlanJson);
    const originalDigest = (value.disclosure as { record: { compiledPlanDigest: string } }).record
      .compiledPlanDigest;
    expect(originalDigest).toMatch(/^[a-f0-9]{64}$/);
    const privatePlan = {
      ...JSON.parse(guard.record.compiledPlanJson),
      internalQuery: "fictional-private-compiled-query",
    };
    db.prepare(
      "UPDATE subscription_revisions SET compiled_plan_json = ? WHERE subscription_id = ?",
    ).run(JSON.stringify(privatePlan), guard.record.id);
    const updated = await pending();
    expect(
      JSON.stringify({ disclosure: updated.disclosure, review: updated.review }),
    ).not.toContain("fictional-private-compiled-query");
    expect(JSON.stringify(updated.review)).not.toContain("internalQuery");
    expect(
      (updated.disclosure as { record: { compiledPlanDigest: string } }).record.compiledPlanDigest,
    ).not.toBe(originalDigest);
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(value.id);
  });

  it("finds a pending change after multiple batches of retained instructions", async () => {
    const value = await pending();
    for (let index = 0; index < 130; index++) {
      saveWatchInstructions(db, {
        grantId,
        watchId: `archived-watch-${index.toString().padStart(3, "0")}`,
        version: { instructions: "Retained fictional instructions.", prefer: null },
        now,
      });
    }
    expect(await adapter.list()).toEqual([value]);
    expect(await adapter.get(value.id)).toEqual(value);
  });

  it("resolves through the app's canonical writer and retries cannot apply twice", async () => {
    const value = await pending();
    await adapter.resolve(value.id, "approve", value, "hook");
    expect(getWatchInstructions(db, watchId)).toEqual({
      current: { instructions: "List action items in the invented report.", prefer: "fresh_run" },
      change: null,
    });
    expect(
      decideWatchInstructionsChange(db, {
        watchId,
        changeId: value.id,
        decision: "keep",
        actorTokenId: null,
        now,
      }),
    ).toEqual({ outcome: "none" });
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    expect(await adapter.get(value.id)).toBeNull();
    const audit = db
      .prepare<[], { detail: string }>(
        "SELECT detail FROM access_audit_events WHERE event_type = 'watch-instructions-change-approved'",
      )
      .get();
    expect(audit && JSON.parse(audit.detail)).toMatchObject({ authority: "hook", watchId });
  });

  it("lets an app decision win a race and denial keeps the current version", async () => {
    const value = await pending();
    const app = Promise.resolve(
      decideWatchInstructionsChange(db, {
        watchId,
        changeId: value.id,
        decision: "keep",
        actorTokenId: null,
        now,
      }),
    );
    const hook = adapter.resolve(value.id, "approve", value, "hook");
    expect((await app).outcome).toBe("kept");
    await expect(hook).rejects.toMatchObject({ status: 410 });
    expect(getWatchInstructions(db, watchId)?.current.instructions).toBe(
      "Summarize the invented report.",
    );
    const next = requestWatchInstructionsChange(db, {
      grantId,
      watchId,
      version: { instructions: "Archive the fictional report.", prefer: null },
      now,
    });
    const nextPending = await adapter.get(next.state.change!.id);
    await adapter.resolve(nextPending!.id, "deny", nextPending!, "hook");
    expect(getWatchInstructions(db, watchId)?.current.instructions).toBe(
      "Summarize the invented report.",
    );
  });

  it("refuses a replaced proposal and a changed current version atomically", async () => {
    const value = await pending();
    requestWatchInstructionsChange(db, {
      grantId,
      watchId,
      version: { instructions: "A different fictional proposal.", prefer: null },
      now,
    });
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    const replacement = await pending();
    db.prepare(
      "UPDATE watch_instructions SET instructions = 'Changed current version' WHERE watch_id = ?",
    ).run(watchId);
    await expect(
      adapter.resolve(replacement.id, "approve", replacement, "hook"),
    ).rejects.toMatchObject({
      status: 410,
    });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(replacement.id);
  });

  it("fences parent scope, grant authority and a newer standing record", async () => {
    const value = await pending();
    db.prepare(
      "UPDATE subscription_revisions SET condition_json = ? WHERE subscription_id = ?",
    ).run('{"kind":"natural-language","description":"A changed condition"}', "record-fictional");
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    const changed = await pending();
    db.prepare("UPDATE access_grants SET revision = revision + 1 WHERE id = ?").run(grantId);
    await expect(adapter.resolve(changed.id, "approve", changed, "hook")).rejects.toMatchObject({
      status: 410,
    });
    const updated = await pending();
    now++;
    seedRecord("record-newer", now + 60_000);
    await expect(adapter.resolve(updated.id, "approve", updated, "hook")).rejects.toMatchObject({
      status: 410,
    });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(value.id);
  });

  it("enforces parent and connection expiry at the writer and supports no intrinsic expiry", async () => {
    const value = await pending();
    now += 60_000;
    expect(await adapter.list()).toEqual([]);
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    db.prepare("UPDATE subscriptions SET expires_at = NULL").run();
    expect((await pending()).expiresAt).toBeNull();
    db.prepare("UPDATE access_grants SET expires_at = ? WHERE id = ?").run(now + 1_000, grantId);
    const short = await pending();
    expect(short.expiresAt).toBe(now + 1_000);
    now += 1_000;
    await expect(adapter.resolve(short.id, "approve", short, "hook")).rejects.toMatchObject({
      status: 410,
    });
  });

  it("checks the actual writer execution time after a queued decision passed its deadline", async () => {
    const value = await pending();
    vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    const result = writerHandlers["watchInstructions.decide"](db, {
      watchId,
      changeId: value.id,
      decision: "approve",
      actorTokenId: null,
      hookSnapshot: value.guard as WatchInstructionsHookSnapshot,
      now,
    });
    expect(result).toEqual({ outcome: "none" });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(value.id);
  });

  it("rechecks the connection's Answer watch permission after review", async () => {
    const value = await pending();
    db.prepare(
      "UPDATE access_grant_capabilities SET watches = 'off' WHERE grant_id = ? AND capability = 'answer'",
    ).run(grantId);
    expect(await adapter.list()).toEqual([]);
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(value.id);
  });

  it("rechecks a host agent's narrower authority before applying its reviewed change", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "watches", true);
    const issuer = "https://host.example.org";
    const person = "operator@example.org";
    const agent = "instance:fictional-researcher";
    const level = createAccessLevel(
      db,
      {
        name: "Fictional watch level",
        rules: [
          {
            capability: "answer",
            sources: { mode: "all", sourceIds: [] },
            release: { mode: "unreviewed" },
            watches: "ask",
          },
        ],
        actorTokenId: "fixture-owner",
      },
      now,
    );
    if (!level.ok) throw new Error(level.error);
    const binding = setHostIdentityBinding(
      db,
      {
        connectionId: "principal-fictional",
        issuer,
        audience: "https://gateway.example.org/mcp",
        actorTokenId: "fixture-owner",
      },
      now,
    );
    expect(binding.ok).toBe(true);
    const granted = setHostAgentGrant(
      db,
      {
        connectionId: "principal-fictional",
        person,
        agent,
        levelId: level.value.id,
        actorTokenId: "fixture-owner",
      },
      now,
    );
    expect(granted.ok).toBe(true);
    db.prepare("UPDATE subscriptions SET host_issuer = ?, host_person = ?, host_agent = ?").run(
      issuer,
      person,
      agent,
    );
    const value = await pending();
    const denied = setHostAgentGrant(
      db,
      {
        connectionId: "principal-fictional",
        person,
        agent,
        levelId: null,
        actorTokenId: "fixture-owner",
      },
      now,
    );
    expect(denied.ok).toBe(true);
    expect(await adapter.get(value.id)).toBeNull();
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    expect(getWatchInstructions(db, watchId)?.change?.id).toBe(value.id);
  });

  it("hides proposals and refuses decisions when Lab is disabled or the connection revoked", async () => {
    const value = await pending();
    enabled = false;
    expect(await adapter.list()).toEqual([]);
    expect(await adapter.get(value.id)).toBeNull();
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
    enabled = true;
    db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = ?").run(now, grantId);
    expect(await adapter.list()).toEqual([]);
    await expect(adapter.resolve(value.id, "approve", value, "hook")).rejects.toMatchObject({
      status: 410,
    });
  });
});
