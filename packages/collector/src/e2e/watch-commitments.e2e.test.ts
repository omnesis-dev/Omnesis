// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { expect, test, vi } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

test(
  "two distinct new senders fill a roster and a late, addressed deadline catches up once",
  async () => {
    const harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "e2e-minimal",
    });
    try {
      await harness.start();
      const { fingerprint } = await harness.gatewayJson<{ fingerprint: string }>(
        "/admin/watch/ontology",
      );
      async function install(
        name: string,
        nodes: unknown[],
        input: string,
        output_map: Record<string, string>,
      ) {
        const { watch } = await harness.gatewayJson<{ watch: { id: string } }>(
          "/admin/watch/watches",
          {
            method: "POST",
            body: JSON.stringify({
              dsl: {
                watch: {
                  name,
                  nodes,
                  ontology_fingerprint: fingerprint,
                  firing_policy: "stays_active",
                  sink: { input, output_map },
                },
              },
            }),
          },
        );
        return async () => {
          const { firings } = await harness.gatewayJson<{ firings: { payload: unknown }[] }>(
            `/admin/watch/watches/${watch.id}/firings`,
          );
          return firings.map((f) => f.payload);
        };
      }
      const bind = { kind: "email", role: "sender" };
      const filter = { source: "gmail", event: ["created"], documentType: "email", bind };
      const first = "volunteer-a@example.org";
      const second = "volunteer-b@example.org";
      const roster = await install(
        "distinct-volunteers",
        [
          {
            id: "reply",
            type: "source.document_event",
            filter,
            output_map: { member: "$e.binding" },
          },
          {
            id: "roster",
            type: "stateful.collection",
            inputs: { reply: { role: "arm" } },
            member: ".member",
            fire_when: "count >= 2",
          },
        ],
        "roster",
        { members: "$n.roster.count" },
      );
      const reminder = await install(
        "new-volunteer-deadline",
        [
          {
            id: "notice",
            type: "source.document_event",
            filter: { ...filter, bind: { ...bind, value: second } },
            output_map: { due_at: "$e.title" },
          },
          {
            id: "remind",
            type: "stateful.wait",
            inputs: { notice: { role: "arm" } },
            until: { timestamp: ".due_at", if_past: "fire_now" },
            on_collision: "reset",
            output_map: { due_at: "$n.notice.due_at" },
          },
        ],
        "remind",
        { deadline: "$n.remind.due_at" },
      );
      const due = new Date(Date.now() - 60_000).toISOString();
      function reply(address: string, n: number) {
        return {
          providerId: "google",
          sourceId: "gmail",
          documentType: "email",
          externalId: `shift-${n}`,
          title: due,
          content: `Shift confirmation ${n}`,
          metadata: {
            people: [{ role: "sender", identifiers: [{ kind: "email", value: address }] }],
          },
        };
      }
      await harness.pushDocuments([reply(first, 1), reply(first, 2), reply(second, 3)]);
      await vi.waitFor(
        async () => {
          expect(await reminder()).toEqual([{ deadline: due }]);
          expect(await roster()).toEqual([{ members: 2 }]);
        },
        { timeout: 90000, interval: 1000 },
      );
    } finally {
      await harness.destroy();
    }
  },
  gatewayBootBudgetMs() + 120000,
);
