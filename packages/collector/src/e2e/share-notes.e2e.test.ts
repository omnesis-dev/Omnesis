// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const harness = new SyntheticE2EHarness({ gatewayMode: "stable", transcriberBackend: "replay" });
beforeAll(() => harness.start(), gatewayBootBudgetMs() + 60000);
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
  const encoded = upload(id, text);
  return harness.gatewayFetch("/notes/share", {
    method: "POST",
    headers: { "Content-Type": encoded.headers.get("content-type")! },
    body: await encoded.arrayBuffer(),
  });
}
async function search() {
  const result = await harness.gatewayJson<{ results: { source_id: string }[] }>(
    "/documents/search?q=Jadegreenworkshop&limit=10",
  );
  return result.results.filter((r) => r.source_id === "omnesis-notes").length;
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
    expect((await send(id, "Check the supply list")).status).toBe(202);
    expect((await send(id, "Another version")).status).toBe(409);
    const entries = (
      await harness.gatewayJson<{ entries: { id: string; text: string }[] }>(
        "/notes?day=2026-05-02",
      )
    ).entries.filter((e) => e.id === id);
    expect(entries).toMatchObject([{ text: "Check the supply list" }]);
    await harness.restartGateway();
    expect(await search()).toBe(1);
    expect((await harness.gatewayFetch("/notes/" + id, { method: "DELETE" })).status).toBe(204);
    await vi.waitFor(async () => expect(await search()).toBe(0), { timeout: 15000 });
    expect((await harness.gatewayFetch("/notes/share/" + id)).status).toBe(404);
    await harness.restartGateway();
    expect(await search()).toBe(0);
  },
  gatewayBootBudgetMs() * 2 + 60000,
);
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
