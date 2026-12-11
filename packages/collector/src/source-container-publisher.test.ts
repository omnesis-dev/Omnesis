// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { SourceId, ProviderId } from "@omnesis/types";
import { SourceContainerPublisher, newSourceContainerCycle } from "./source-container-publisher.js";
import type { SourceInstance, GatewayClient } from "@omnesis/source-sdk";

const sourceId = SourceId("filing:atlas");
const page = {
  cursor: { seen: 1 },
  hasMore: false,
  wipeEpoch: 0,
  sourceVersion: 1,
  signal: new AbortController().signal,
  holder: true,
};

it("publishes only source-owned navigation trees when filters are disabled", async () => {
  const folders = vi.fn(() => [{ id: "event", label: "Launch event" }]);
  const labels = vi.fn(() => [{ id: "internal-label", label: "Not a tree" }]);
  const state = vi.fn(async () => ({ fields: ["extra.folders"], digests: {} }));
  const upload = vi.fn<GatewayClient["upsertWithCursor"]>(async (args) => ({
    ingested: 0,
    reconciledDeleted: 0,
    indexCleanedRows: 0,
    filterLists: args.filterLists?.map((entry) => ({
      field: entry.field,
      digest: entry.digest,
      part: entry.part,
      outcome: "published" as const,
    })),
  }));
  const publisher = new SourceContainerPublisher({
    getSourceContainerListState: state,
    getFilterListDigests: async () => undefined,
    upsertWithCursor: upload,
  });
  await publisher.publish(
    {
      id: sourceId,
      containerFields: ["extra.folders"],
      providerId: ProviderId("filing:atlas"),
      instance: {
        filterLists: { "extra.folders": folders, "extra.labels": labels },
      } as unknown as SourceInstance,
    },
    page,
    newSourceContainerCycle(),
  );
  expect(folders).toHaveBeenCalledTimes(1);
  expect(labels).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledWith(
    expect.objectContaining({
      cursor: page.cursor,
      documents: [],
      filterLists: [
        expect.objectContaining({
          field: "extra.folders",
          items: [{ id: "event", label: "Launch event" }],
        }),
      ],
    }),
  );
});

it("does not duplicate publication when ordinary filter publication owns the lists", async () => {
  const state = vi.fn();
  const folders = vi.fn();
  const upload = vi.fn();
  const publisher = new SourceContainerPublisher({
    getSourceContainerListState: state,
    getFilterListDigests: async () => ({}),
    upsertWithCursor: upload,
  });
  await publisher.publish(
    {
      id: sourceId,
      containerFields: ["extra.folders"],
      providerId: ProviderId("filing:atlas"),
      instance: { filterLists: { "extra.folders": folders } } as unknown as SourceInstance,
    },
    page,
    newSourceContainerCycle(),
  );
  expect(state).not.toHaveBeenCalled();
  expect(folders).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("does not ask a gateway for lists when the source declares no container trees", async () => {
  const state = vi.fn();
  const filterDigests = vi.fn();
  const publisher = new SourceContainerPublisher({
    getSourceContainerListState: state,
    getFilterListDigests: filterDigests,
    upsertWithCursor: vi.fn(),
  });
  await publisher.publish(
    {
      id: sourceId,
      providerId: ProviderId("filing:atlas"),
      containerFields: [],
      instance: { filterLists: { "extra.labels": vi.fn() } } as unknown as SourceInstance,
    },
    page,
    newSourceContainerCycle(),
  );
  expect(state).not.toHaveBeenCalled();
  expect(filterDigests).not.toHaveBeenCalled();
});

it("keeps legacy sources and clients without optional container discovery inert", async () => {
  for (const legacy of ["source", "client", "both"] as const) {
    const state = vi.fn();
    const filterDigests = vi.fn();
    const folders = vi.fn();
    const upload = vi.fn();
    const publisher = new SourceContainerPublisher({
      ...(legacy === "source" ? { getSourceContainerListState: state } : {}),
      getFilterListDigests: filterDigests,
      upsertWithCursor: upload,
    });
    const originalCursor = structuredClone(page.cursor);
    await publisher.publish(
      {
        id: sourceId,
        providerId: ProviderId("filing:atlas"),
        ...(legacy === "client" ? { containerFields: ["extra.folders"] } : {}),
        instance: { filterLists: { "extra.folders": folders } } as unknown as SourceInstance,
      },
      page,
      newSourceContainerCycle(),
    );
    expect(state).not.toHaveBeenCalled();
    expect(filterDigests).not.toHaveBeenCalled();
    expect(folders).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(page.cursor).toEqual(originalCursor);
  }
});
