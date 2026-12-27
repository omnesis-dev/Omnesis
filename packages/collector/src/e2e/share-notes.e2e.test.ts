// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const harness = new SyntheticE2EHarness({ gatewayMode: "stable", transcriberBackend: "replay" });
beforeAll(async () => {
  await harness.start();
  // Match a phone-only gateway. No collector can run the link backfill
  // during capture or republish its declarations on restart.
  await harness.stopSyncLoopsAndDrain();
  for (const device of harness.getDevices()) device.ws?.disconnect();
  await vi.waitFor(
    async () => {
      const { items } = await harness.gatewayJson<{ items: { id: string; online: boolean }[] }>(
        "/admin/devices",
      );
      for (const device of harness.getDevices().filter((d) => d.ws))
        expect(items.find((d) => d.id === device.deviceId)?.online).toBe(false);
    },
    { timeout: 10000 },
  );
}, gatewayBootBudgetMs() + 60000);
afterAll(() => harness.destroy());

function upload(id: string, annotation: string) {
  const form = new FormData();
  form.set(
    "note",
    JSON.stringify({
      id,
      capturedAt: "2026-05-02T12:30:00Z",
      surface: "ios-share",
      text: annotation,
      items: [
        { kind: "url", url: "https://example.org/demo?t=29", enrich: "off" },
        { kind: "file", name: "studio.pdf", mimeType: "application/pdf" },
        { kind: "text", text: "An excerpt about cyanotype exposure." },
        { kind: "file", name: "sample.mp3", mimeType: "audio/mpeg", transcribe: true },
      ],
    }),
  );
  form.set(
    "item1",
    new Blob([new Uint8Array(createMinimalPdf("Jadegreenworkshop supplies"))], {
      type: "application/pdf",
    }),
    "studio.pdf",
  );
  form.set(
    "item3",
    new Blob(["ID3 Cotton rag paper for prints."], { type: "audio/mpeg" }),
    "sample.mp3",
  );
  return new Response(form);
}
async function send(id: string, text: string) {
  return submit(upload(id, text));
}
async function submit(encoded: Response) {
  return harness.gatewayFetch("/notes/share", {
    method: "POST",
    headers: { "Content-Type": encoded.headers.get("content-type")! },
    body: await encoded.arrayBuffer(),
  });
}
async function search(word = "Jadegreenworkshop") {
  const result = await harness.gatewayJson<{ results: { source_id: string }[] }>(
    `/documents/search?q=${word}&limit=10`,
  );
  return result.results.filter((r) => r.source_id === "omnesis-notes").length;
}
// Exercise the same graph endpoints used by the document inspector
// and the attachment browser.
async function checkDayGraph(children: string[], day: string) {
  return vi.waitFor(
    async () => {
      const refs = await Promise.all(
        children.map(async (child) => {
          const { items } = await harness.gatewayJson<{
            items: { linkType: string; targetDocId: string; normalizedTarget: string }[];
          }>(`/documents/${child}/refs/outbound`);
          const parents = items.filter((r) => r.linkType === "contains");
          expect(parents).toMatchObject([
            { normalizedTarget: day, targetDocId: expect.any(String) },
          ]);
          return parents[0]!.targetDocId;
        }),
      );
      expect(new Set(refs).size).toBe(1);
      const parent = refs[0]!;
      const { inbound } = await harness.gatewayJson<{
        inbound: { linkType: string; sourceDocId: string }[];
      }>(`/documents/${parent}/refs`);
      expect(
        inbound
          .filter((r) => r.linkType === "contains")
          .map((r) => r.sourceDocId)
          .sort(),
      ).toEqual([...children].sort());
      const { attachments } = await harness.gatewayJson<{ attachments: { id: string }[] }>(
        `/documents/${parent}/attachments`,
      );
      expect(attachments.map((a) => a.id).sort()).toEqual([...children].sort());
      return parent;
    },
    { timeout: 15000, interval: 300 },
  );
}

test(
  "shared files become searchable children of one note and deletion survives restart",
  async () => {
    const id = randomUUID();
    const response = await send(id, "Check the supply list");
    expect(response.status, await response.clone().text()).toBe(202);
    await vi.waitFor(
      async () => {
        const receipt = await harness.gatewayJson("/notes/share/" + id);
        expect(receipt).toMatchObject({
          status: "ready",
          items: [
            { kind: "url", text: "https://example.org/demo?t=29\nShared time marker: 00:00:29" },
            {
              kind: "file",
              text: expect.stringContaining("Jadegreenworkshop"),
              hasOriginal: false,
            },
            { kind: "text", text: "An excerpt about cyanotype exposure." },
            { kind: "file", text: "ID3 Cotton rag paper for prints." },
          ],
        });
        expect(await search()).toBe(1);
      },
      { timeout: 30000, interval: 300 },
    );
    const summary = await harness.gatewayJson<{ items: { documentId: string }[] }>(
      "/notes/share/" + id + "?summary=1",
    );
    expect(new Set(summary.items.map((item) => item.documentId)).size).toBe(4);
    for (const item of summary.items) {
      expect(item.documentId).toBeTruthy();
      expect(item).not.toHaveProperty("text");
      expect(
        (await harness.gatewayFetch("/documents/" + encodeURIComponent(item.documentId))).status,
      ).toBe(200);
    }
    expect((await send(id, "Check the supply list")).status).toBe(202);
    expect((await send(id, "Another version")).status).toBe(409);
    const entries = (
      await harness.gatewayJson<{ entries: { id: string; text: string }[] }>(
        "/notes?day=2026-05-02",
      )
    ).entries.filter((e) => e.id === id);
    expect(entries).toMatchObject([{ text: "Check the supply list" }]);
    const children = summary.items.map((item) => item.documentId);
    const parent = await checkDayGraph(children, "2026-05-02");
    await harness.restartGateway(() => {
      // Simulate a previous build with child documents but no edges.
      const db = new Database(harness.getDbPath());
      try {
        expect(
          db
            .prepare("DELETE FROM document_links WHERE target_doc_id=? AND link_type='contains'")
            .run(parent).changes,
        ).toBe(children.length);
      } finally {
        db.close();
      }
    });
    expect(await checkDayGraph(children, "2026-05-02")).toBe(parent);
    expect(await search()).toBe(1);
    expect((await harness.gatewayFetch("/notes/" + id, { method: "DELETE" })).status).toBe(204);
    await vi.waitFor(async () => expect(await search()).toBe(0), { timeout: 15000 });
    expect((await harness.gatewayFetch("/notes/share/" + id)).status).toBe(404);
    await harness.restartGateway();
    expect(await search()).toBe(0);
  },
  gatewayBootBudgetMs() * 2 + 60000,
);
// Simulate a file manager that supplies generic MIME types. The server must
// verify the bytes rather than trusting the file provider or a stale client.
function files(id: string, parts: [string, string | Uint8Array][], appendTo?: string) {
  const form = new FormData();
  const items = parts.map(([name, value], i) => {
    const mimeType = "application/octet-stream";
    const data = typeof value === "string" ? value : new Uint8Array(value);
    form.set(`item${i}`, new Blob([data], { type: mimeType }), name);
    return { kind: "file", name, mimeType, keepOriginal: name.endsWith(".md") };
  });
  form.set(
    "note",
    JSON.stringify({
      id,
      appendTo,
      capturedAt: appendTo ? "2026-05-04T09:00:00Z" : "2026-05-03T09:00:00Z",
      surface: "android-share",
      text: appendTo ? "Bring the guide" : "Workshop details",
      items,
    }),
  );
  return submit(new Response(form));
}

test("Android mixed share and cross-day append preserve order, field privacy, downloads and retries", async () => {
  const id = randomUUID();
  const guide = "# Indigo workshops";
  const first = await files(id, [
    [
      "schedule.ics",
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Printmaking\r\nDTSTART:20270105T080000Z\r\nDTEND:20270105T090000Z\r\nDESCRIPTION:PrivateDialIn\r\nEND:VEVENT\r\nEND:VCALENDAR",
    ],
    [
      "host.vcf",
      "BEGIN:VCARD\nVERSION:3.0\nFN:example.org\nNOTE:PrivateBiography\nPHOTO:PrivateAvatar\nEND:VCARD",
    ],
    ["agenda.md", guide],
  ]);
  expect(first.status, await first.clone().text()).toBe(202);
  const op = randomUUID();
  const append = () =>
    files(
      op,
      [["notice.eml", "Subject: Date\r\nContent-Type: text/plain\r\n\r\nAquamarineweekend"]],
      id,
    );
  for (const response of await Promise.all([append(), append()])) {
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ id });
  }
  await vi.waitFor(
    async () => {
      const receipt = await harness.gatewayJson("/notes/share/" + id);
      expect(receipt).toMatchObject({
        status: "ready",
        items: [
          { text: expect.stringContaining("Printmaking"), hasOriginal: false },
          { text: expect.stringContaining("example.org"), hasOriginal: false },
          { text: expect.stringContaining("Indigo"), hasOriginal: true },
          { text: expect.stringContaining("Aquamarineweekend"), hasOriginal: false },
        ],
      });
      expect(JSON.stringify(receipt)).not.toMatch(/PrivateDialIn|PrivateBiography|PrivateAvatar/);
      expect(await search("Aquamarineweekend")).toBe(1);
      expect(await readdir(join(harness.getConfigDir(), "share-cache", "incoming"))).toEqual([]);
    },
    { timeout: 45000, interval: 300 },
  );
  const day = await harness.gatewayJson<{ entries: { id: string; text: string }[] }>(
    "/notes?day=2026-05-03",
  );
  expect(day.entries.filter((e) => e.id === id)).toMatchObject([
    { text: "Workshop details\n\nBring the guide" },
  ]);
  const { items } = await harness.gatewayJson<{ items: { documentId: string }[] }>(
    "/notes/share/" + id + "?summary=1",
  );
  await checkDayGraph(
    items.map((i) => i.documentId),
    "2026-05-03",
  );
  const original = "/notes/share/" + id + "/original/2";
  const download = await harness.gatewayFetch(original);
  expect(download.headers.get("cache-control")).toContain("no-store");
  expect(await download.text()).toBe(guide);
  expect((await harness.gatewayFetch("/notes/" + id, { method: "DELETE" })).status).toBe(204);
  expect((await harness.gatewayFetch(original)).status).toBe(404);
  expect((await append()).status).toBe(409);
  await vi.waitFor(async () => expect(await search("Aquamarineweekend")).toBe(0), {
    timeout: 15000,
  });
}, 75000);

test.each([
  ["negative.dng", "II*\x00"],
  ["movie.mov", "\x00\x00\x00\x18ftypqt  "],
  ["renamed.txt", "\x00\x00\x00\x18ftypmp42"],
  ["renamed.jpg", "FUJIFILMCCD-RAW "],
  ["archive.zip", "PK\x03\x04"],
])("rejects %s without staging a partial share", async (name, bytes) => {
  const id = randomUUID();
  const response = await files(id, [
    ["first.txt", "Should never be committed"],
    [name, bytes],
  ]);
  expect(response.status).toBe(400);
  expect((await harness.gatewayFetch("/notes/share/" + id)).status).toBe(404);
  expect(await readdir(join(harness.getConfigDir(), "share-cache", "incoming"))).toEqual([]);
});

function createMinimalPdf(text: string): Uint8Array {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT /F1 12 Tf 100 700 Td (${escaped}) Tj ET`;
  const streamLen = stream.length;

  const lines = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj`,
    `4 0 obj << /Length ${streamLen} >> stream\n${stream}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    "xref",
    "0 6",
    "0000000000 65535 f ",
    "0000000009 00000 n ",
    "0000000058 00000 n ",
    "0000000115 00000 n ",
    `0000000${(266).toString().padStart(4, "0")} 00000 n `,
    `0000000${(266 + streamLen + 44).toString().padStart(4, "0")} 00000 n `,
    "trailer << /Size 6 /Root 1 0 R >>",
    "startxref",
    "0",
    "%%EOF",
  ];

  return new TextEncoder().encode(lines.join("\n"));
}
