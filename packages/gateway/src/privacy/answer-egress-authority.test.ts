// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which changes to a connection's access withhold an answer already made for
 * it, decided against the real access tables in the release's own transaction.
 * A lapsed access token withholds it until the connection signs in again;
 * anything the owner took away withholds it from the renewed sign-in too.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { recordMcpToolInvocationAudit } from "../access/store.js";
import { runSchemaSetup } from "../data/schema.js";
import { beginAnswerTask, completeAnswerTask, recordAnswerEgress } from "./store.js";
import type { Db } from "../data/types.js";

const ANSWER = "A synthetic released summary.";
const HOUR = 3_600_000;

describe("answer egress authority", () => {
  let db: Db;
  let now: number;

  beforeEach(() => {
    db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = ON");
    runSchemaSetup(db);
    now = Date.now();
    const at = now - HOUR;
    db.exec(`
      INSERT INTO devices (id, name, kind, paired_at) VALUES ('device', 'Synthetic host', 'integration', ${at});
      INSERT INTO access_principals (id, name, kind, created_at, updated_at)
      VALUES ('principal', 'Synthetic principal', 'interactive', ${at}, ${at});
      INSERT INTO access_grants (id, principal_id, name, created_at, updated_at)
      VALUES ('grant', 'principal', 'Synthetic grant', ${at}, ${at});
      INSERT INTO access_grant_capabilities
        (grant_id, capability, source_mode, source_ids, release_mode, policy_family_id)
      VALUES ('grant', 'answer', 'all', '[]', 'unreviewed', NULL);
      INSERT INTO principal_credentials
        (id, grant_id, oauth_client_id, kind, status, label, execution_device_id, created_at)
      VALUES ('credential', 'grant', 'client', 'interactive', 'active', 'Synthetic client', 'device', ${at});
    `);
    signIn("first-token");
    beginAnswerTask(db, {
      ownerId: "token:synthetic",
      clientRequestId: "request",
      question: "Prepare a synthetic planning summary.",
      workflowName: "Synthetic assistant",
      workflowPurpose: "Exercise the release authority check.",
      ids: { workflowId: "workflow", conversationId: "conversation", taskId: "task" },
      now,
      workflowExpiresAt: now + HOUR,
    });
    completeAnswerTask(db, {
      taskId: "task",
      ownerId: "token:synthetic",
      review: {
        recipeVersion: "privacy-reviewer-v2",
        provider: "synthetic-provider",
        model: "synthetic-reviewer",
        confidence: 0.96,
        policyRevision: "policy-a",
        envelopeDigest: "envelope-a",
        findings: [],
        rationale: "Allowed by the synthetic policy.",
      },
      now,
      outcome: {
        kind: "release",
        releaseId: "release",
        answer: ANSWER,
        citations: [],
        expectedDisclosureRevision: 0,
      },
    });
  });

  afterEach(() => db.close());

  function signIn(id: string, grantRevision = 1): void {
    db.prepare(
      `INSERT INTO oauth_access_tokens
         (id, credential_id, token_hash, audience, scope, grant_revision, created_at, expires_at)
       VALUES (?, 'credential', ?, 'https://gateway.example/mcp', 'omnesis:access', ?, ?, ?)`,
    ).run(id, `hash-${id}`, grantRevision, now, now + HOUR);
  }

  function collect(accessTokenId: string, tool = "ask_omnesis") {
    return recordAnswerEgress(
      db,
      {
        id: `egress-${accessTokenId}-${tool}`,
        taskId: "task",
        ownerId: "token:synthetic",
        endpoint: "/mcp",
        now,
        mcpInvocationAudit: {
          accessTokenId,
          principalId: "principal",
          grantId: "grant",
          grantRevision: 1,
          credentialId: "credential",
          oauthClientId: "client",
          capability: "answer",
          tool,
          outcome: "ok",
          requestId: "request",
          sourceMode: "all",
          requireActiveAuthority: true,
        },
      },
      (writerDb, audit) => recordMcpToolInvocationAudit(writerDb as unknown as Db, audit),
    );
  }

  const count = (table: "answer_egress_events" | "access_audit_events"): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  const ended = expect.objectContaining({ name: "AnswerStoreError", code: "sign_in_ended" });

  it.each(["ask_omnesis", "get_answer_status"])(
    "releases to a live sign-in and records who took it (%s)",
    (tool) => {
      expect(collect("first-token", tool)?.response).toMatchObject({
        status: "released",
        answer: ANSWER,
      });
      expect(count("answer_egress_events")).toBe(1);
      expect(count("access_audit_events")).toBe(1);
    },
  );

  it.each([
    ["its access token expired", "UPDATE oauth_access_tokens SET expires_at = 0"],
    ["its access token was replaced", "UPDATE oauth_access_tokens SET revoked_at = 1"],
  ])("keeps the answer for the connection's next sign-in when %s", (_name, change) => {
    db.exec(change);
    expect(() => collect("first-token")).toThrow(ended);
    expect(() => collect("first-token", "get_answer_status")).toThrow(ended);
    expect(count("answer_egress_events")).toBe(0);
    expect(count("access_audit_events")).toBe(0);

    signIn("second-token");
    expect(collect("second-token")?.response).toMatchObject({
      status: "released",
      answer: ANSWER,
    });
    expect(count("answer_egress_events")).toBe(1);
  });

  it.each([
    ["the credential was revoked", "UPDATE principal_credentials SET revoked_at = 1"],
    ["the credential expired", "UPDATE principal_credentials SET expires_at = 1"],
    ["the credential awaits approval", "UPDATE principal_credentials SET status = 'pending'"],
    ["its device was revoked", "UPDATE devices SET revoked_at = 1"],
    ["the grant was revoked", "UPDATE access_grants SET revoked_at = 1"],
    ["the grant expired", "UPDATE access_grants SET expires_at = 1"],
    ["the grant lost Answer", "DELETE FROM access_grant_capabilities"],
    ["the connection was revoked", "UPDATE access_principals SET revoked_at = 1"],
  ])("withholds the answer from every later sign-in when %s", (_name, change) => {
    db.exec(change);
    expect(() => collect("first-token")).toThrow(ended);
    signIn("second-token");
    expect(() => collect("second-token")).toThrow(ended);
    expect(() => collect("second-token", "get_answer_status")).toThrow(ended);
    expect(count("answer_egress_events")).toBe(0);
    expect(count("access_audit_events")).toBe(0);
  });

  it("withholds the answer from a sign-in made before the grant was revised", () => {
    db.exec("UPDATE access_grants SET revision = revision + 1");
    expect(() => collect("first-token")).toThrow(ended);
    expect(count("answer_egress_events")).toBe(0);
    expect(count("access_audit_events")).toBe(0);
  });
});
