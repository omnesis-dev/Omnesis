// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { watchDslSchema } from "../dsl/schema.js";
import { bindingTokens, resolveBinding } from "../journal/binding.js";
import { journalEventSchema, type JournalEvent } from "../journal/event.js";
import { Ontology } from "../ontology/snapshot.js";
import { validateWatch } from "../validator/validate.js";
import { WatchEngine } from "./engine.js";
import { WatchStateStore } from "./state.js";

const ontology = Ontology.parse({
  fingerprint: "binding",
  sources: [
    {
      sourceId: "mail",
      providerId: "example",
      semanticallyIndexed: false,
      profile: {
        documentTypes: ["notice", "invoice"],
        personRoles: ["sender", "recipient"],
        metadataFields: [{ path: "extra.award", type: "string", description: "Fund reference." }],
      },
    },
    {
      sourceId: "chat",
      providerId: "example",
      semanticallyIndexed: false,
      profile: {
        documentTypes: ["chat"],
        personRoles: ["participant"],
        items: { noun: "message", authored: true, threaded: false, flags: [] },
      },
    },
  ],
  analyticsTables: [],
  people: [],
});

const address = "awardee@example.org";
const sender = { role: "sender", kind: "email", value: address } as const;
const node = (bind: unknown, filter: Record<string, unknown> = {}) => ({
  id: "mail",
  type: "source.document_event",
  filter: { source: "mail", event: ["created"], bind, ...filter },
  output_map: { doc: "$e.docId" },
});
function plan(nodes: unknown[], input = "mail") {
  return {
    watch: {
      name: "late-binding",
      ontology_fingerprint: "binding",
      firing_policy: "stays_active",
      nodes,
      sink: { input },
    },
  };
}

function docId(n: number) {
  return `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
function event(seq: number, emails: string[], role = "sender", award = "A"): JournalEvent {
  const at = new Date(Date.UTC(2027, 1, 1, 9, seq)).toISOString();
  return journalEventSchema.parse({
    seq,
    kind: "doc.event",
    occurredAt: at,
    observedAt: at,
    payload: {
      op: "created",
      docId: docId(seq),
      sourceId: "mail",
      providerId: "example",
      title: "Notice",
      documentType: role === "recipient" ? "notice" : "invoice",
      semanticTime: at,
      metadata: { extra: { award } },
      people: [{ role, isSelf: false, personId: null }],
      bindings: bindingTokens("mail", [{ role, emails }]),
    },
  });
}
async function run(input: unknown, journal: JournalEvent[], store?: WatchStateStore) {
  const result = validateWatch(input, ontology);
  expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return new WatchEngine({
    watch: watchDslSchema.parse(input).watch,
    ontology,
    journal,
    store,
    watchId: "binding",
    analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
    judge: { judge: () => Promise.reject(new Error("unexpected judge")) },
    recall: { score: () => 0 },
  }).run();
}

describe("binding a reported handle without a directory entry", () => {
  it("matches a future address in its declared role, never a name, alias or different role", async () => {
    const trace = await run(plan([node(sender)]), [
      event(1, []),
      event(2, ["awardee+other@example.org"]),
      event(3, [address], "recipient"),
      event(4, [address, "other@example.org"]),
      event(5, [address.toUpperCase()]),
    ]);
    expect(trace.firings.map((f) => f.payload)).toEqual([{ doc: docId(5) }]);
    expect(JSON.stringify(trace)).not.toContain(address);
  });

  it("can track one document without inspecting a corpus at compilation", async () => {
    const trace = await run(plan([node(sender, { docId: docId(2) })]), [
      event(1, [address]),
      event(2, [address]),
    ]);
    expect(trace.firings.map((f) => f.payload)).toEqual([{ doc: docId(2) }]);
  });

  it("filters a future document by its exact title without treating the title as a pattern", async () => {
    const watch = (title: string) => plan([node(undefined, { title })]);
    expect((await run(watch("Notice"), [event(1, [])])).firings).toHaveLength(1);
    for (const other of ["notice", "Not", "Not.*", "Notice "]) {
      expect((await run(watch(other), [event(1, [])])).firings).toHaveLength(0);
    }
  });

  it("requires a specific filter and a judge for unscored nominations", () => {
    const scoped = {
      ...node(sender),
      recall: { filtered: true },
      judge: { proposition: "A definite answer", output_schema: {} },
    };
    expect(watchDslSchema.safeParse(plan([scoped])).success).toBe(true);
    for (const invalid of [
      { ...scoped, filter: node(undefined).filter },
      { ...scoped, filter: node({ role: "sender", kind: "email" }).filter },
      { ...scoped, judge: undefined },
      { ...scoped, recall: { filtered: true, semantic: { query: "yes", threshold: 0.1 } } },
    ])
      expect(watchDslSchema.safeParse(plan([invalid])).success).toBe(false);
  });

  it("refuses missing and ambiguous identity evidence", () => {
    const who = { role: "sender", emails: [address] };
    expect(
      bindingTokens("mail", [
        { ...who, kind: "agent" },
        { ...who, role: "mentioned" },
      ]),
    ).toEqual([]);
    expect(bindingTokens("mail", [who, { role: "sender", name: "Ambiguous" }])).toEqual([]);
    expect(bindingTokens("mail", [{ ...who, allowPersonCreation: false }])).toEqual([]);
    expect(bindingTokens("mail", [{ role: "sender", name: address }])).toEqual([]);
    const dual = bindingTokens("mail", [
      { ...who, identifiers: [{ kind: "email", value: address }] },
    ]);
    expect(dual).toHaveLength(1);
    expect(resolveBinding(sender, [...dual, ...dual], "mail")).toBeUndefined();
    expect(resolveBinding(sender, undefined, "mail")).toBeUndefined();
  });

  it("scopes opaque platform identifiers to their source account", () => {
    const bind = {
      role: "item_author",
      kind: "lid",
      value: "stable-id",
      sourceId: "chat:desk",
    } as const;
    const tokens = bindingTokens("chat:desk", [{ identifiers: [bind] }], true);
    expect(resolveBinding(bind, tokens, "chat:desk")).toBeTruthy();
    const other = bindingTokens("chat:club", [{ identifiers: [bind] }], true);
    expect(resolveBinding(bind, other, "chat:club")).toBeUndefined();
    expect(tokens[0]!.token).not.toEqual(other[0]!.token);
    const bad = plan([node({ role: "sender", kind: "lid", value: bind.value })]);
    expect(validateWatch(bad, ontology).diagnostics.map((d) => d.code)).toContain(
      "IDENTITY_BINDING_INVALID",
    );
  });

  it("binds a single item author, even when the person id is missing", async () => {
    const bind = { role: "item_author", kind: "phone", value: "+15550100015" };
    const watch = plan(
      [
        {
          id: "msg",
          type: "source.document_item",
          filter: { source: "chat", bind, title: "Chat" },
          output_map: { ref: "$e.item.id" },
        },
      ],
      "msg",
    );
    const events = [false, true, true].map((matches, i) => {
      const at = new Date(Date.UTC(2027, 1, 1, 9, i)).toISOString();
      return journalEventSchema.parse({
        seq: i + 1,
        kind: "doc.item",
        occurredAt: at,
        observedAt: at,
        payload: {
          docId: docId(5),
          sourceId: "chat",
          providerId: "example",
          title: i === 2 ? "another channel" : "Chat",
          documentType: "chat",
          bindings: bindingTokens(
            "chat",
            [{ phones: [matches ? bind.value : "+15550100016"] }],
            true,
          ),
          item: {
            id: "item-" + i,
            at,
            change: "added",
            author: { kind: "person", personId: null, isSelf: false },
            flags: [],
            fingerprint: "v1",
            hasText: true,
          },
        },
      });
    });
    expect((await run(watch, events)).firings.map((f) => f.payload)).toEqual([{ ref: "item-1" }]);
  });

  it("counts distinct bound senders within one award", async () => {
    const watch = plan(
      [
        {
          ...node({ role: "sender", kind: "email" }),
          output_map: { who: "$e.binding", award: "$e.metadata.extra.award" },
        },
        {
          type: "stateful.collection",
          id: "senders",
          inputs: { mail: { role: "arm", key: { award: ".award" } } },
          member: ".who",
          fire_when: "count >= 2",
        },
      ],
      "senders",
    );
    const trace = await run(watch, [
      event(1, [address]),
      event(2, [address.toUpperCase()]),
      event(3, ["other@example.org"], "sender", "B"),
      event(4, ["other@example.org"]),
    ]);
    expect(trace.firings.map((f) => f.payload)).toEqual([{ count: 2 }]);
    expect(trace.firings[0]!.firedAt).toBe(event(4, []).occurredAt);
  });

  it("joins an award recipient to the later invoice sender across restart, independently per award", async () => {
    const branch = (id: string, role: string) => ({
      ...node({ role, kind: "email" }, { documentType: id }),
      id,
      output_map: { who: "$e.binding", award: "$e.metadata.extra.award", doc: "$e.docId" },
    });
    const arm = { role: "arm", key: { who: ".who", award: ".award" } };
    const watch = plan(
      [
        branch("notice", "recipient"),
        branch("invoice", "sender"),
        {
          type: "stateful.sequence",
          id: "follow",
          order: ["notice", "invoice"],
          inputs: { notice: arm, invoice: arm },
          on_collision: "reset",
          deadline: "30 days",
          output_map: { notice: "$n.notice.doc", invoice: "$n.invoice.doc" },
        },
      ],
      "follow",
    );
    const mismatched = structuredClone(watch);
    const different = branch("invoice", "sender");
    mismatched.watch.nodes[1] = {
      ...different,
      filter: { ...different.filter, bind: { role: "sender", kind: "phone" } },
    };
    expect(validateWatch(mismatched, ontology).diagnostics.map((d) => d.code)).toContain(
      "IDENTITY_BINDING_INVALID",
    );
    const bypass = structuredClone(watch);
    bypass.watch.nodes.push({
      id: "ignore_address",
      type: "stateful.wait",
      duration: "1 days",
      on_collision: "reset",
      inputs: { notice: { role: "arm" } },
    });
    expect(validateWatch(bypass, ontology).diagnostics.map((d) => d.code)).toContain(
      "IDENTITY_BINDING_INVALID",
    );
    const store = new WatchStateStore();
    try {
      expect(
        (await run(watch, [event(1, [address]), event(2, [address], "recipient")], store)).firings,
      ).toEqual([]);
      const trace = await run(
        watch,
        [
          event(3, ["other@example.org"]),
          event(4, [address], "sender", "B"),
          event(5, [address]),
          event(6, [address]),
        ],
        store,
      );
      expect(trace.firings.map((f) => f.payload)).toEqual([
        { notice: docId(2), invoice: docId(5) },
      ]);
    } finally {
      store.close();
    }
  });

  it("rejects ambiguous specs, undeclared roles, cross-level binds and unkeyed dynamic watches", () => {
    for (const raw of [
      node({ ...sender, role: "owner" }),
      node({ ...sender, role: "item_author" }),
      node({ ...sender, value: "Ambiguous" }),
      node({ role: "sender", kind: "phone", value: "555-010-0123" }),
      node(sender, { people: [{ role: "sender", isSelf: false }] }),
      {
        ...node({ ...sender, role: "participant" }, { source: "chat" }),
        recall: { lexical: { terms: ["invoice"], match: "token", exact: true } },
      },
      node({ role: "sender", kind: "email" }),
      { id: "mail", type: "source.document_item", filter: { source: "chat", bind: sender } },
    ]) {
      expect(validateWatch(plan([raw]), ontology).diagnostics.map((d) => d.code)).toContain(
        "IDENTITY_BINDING_INVALID",
      );
    }
    const unbound = { ...node(undefined), output_map: { who: "$e.binding" } };
    expect(validateWatch(plan([unbound]), ontology).diagnostics.map((d) => d.code)).toContain(
      "REF_EVENT_FIELD_UNKNOWN",
    );
  });
});
