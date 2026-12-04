// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Released cursors captured against seedHistory in imessage-release-upgrade.test.ts.
 * sourceBlob identifies the exact release source; identities and watermarks
 * remain unchanged through verification, failure and process restart. */
export const historicalIMessageCursors = [
  {
    ref: "v0.7.0",
    sourceBlob: "08074c886ad6812f6fdabddd0aecd2d414d948ac",
    cursor: {
      lastRowId: 4,
      lastSnapshotSignature: "66e63dbb65353f425b4c3018069f82fabbae99a9a2e8dcc6b9897da0d2178a2a",
      lastDaySignatures: {
        "+15550100101:2024-01-03":
          "a2f04e22e7836d4a80cdd88150d1f00a4a6fc6cf8421ad116d3a69dc184ce7d6",
        "+15550100101:2024-02-05":
          "1e2f87ec894f57b7ec6658583221177ec7b5b7731d693046c61c72b65174a054",
        "chat-upgrade-group:2024-01-04":
          "13b9a3afdf6b98de1531d1f805a4e677506309c3a2e0156308d5df0fa7d0586a",
      },
    },
    externalIds: [
      "+15550100101:2024-01-03",
      "+15550100101:2024-02-05",
      "chat-upgrade-group:2024-01-04",
    ],
  },
  {
    ref: "v0.8.1",
    sourceBlob: "33ed6d8c96f5367dedd4216d8d4bfc6ce2efa5f5",
    cursor: {
      lastRowId: 4,
      lastSnapshotSignature: "66e63dbb65353f425b4c3018069f82fabbae99a9a2e8dcc6b9897da0d2178a2a",
      lastDaySignatures: {
        "+15550100101:2024-01-03":
          "a2f04e22e7836d4a80cdd88150d1f00a4a6fc6cf8421ad116d3a69dc184ce7d6",
        "+15550100101:2024-02-05":
          "1e2f87ec894f57b7ec6658583221177ec7b5b7731d693046c61c72b65174a054",
        "chat-upgrade-group:2024-01-04":
          "13b9a3afdf6b98de1531d1f805a4e677506309c3a2e0156308d5df0fa7d0586a",
      },
    },
    externalIds: [
      "+15550100101:2024-01-03",
      "+15550100101:2024-02-05",
      "chat-upgrade-group:2024-01-04",
    ],
  },
] as const;

/** Captured with the same history and dataCutoff 2024-02-01T00:00:00Z. */
export const historicalLimitedCursors = [
  {
    ref: "v0.7.0",
    cursor: {
      lastRowId: 4,
      lastSnapshotSignature: "8cfbc6088daa4adde6b9f1d37263878f5a270ba0150c29955f436aa61932cf8f",
      lastDaySignatures: {
        "+15550100101:2024-02-05":
          "1e2f87ec894f57b7ec6658583221177ec7b5b7731d693046c61c72b65174a054",
      },
    },
  },
  {
    ref: "v0.8.1",
    cursor: {
      lastRowId: 4,
      lastSnapshotSignature: "8cfbc6088daa4adde6b9f1d37263878f5a270ba0150c29955f436aa61932cf8f",
      lastDaySignatures: {
        "+15550100101:2024-02-05":
          "1e2f87ec894f57b7ec6658583221177ec7b5b7731d693046c61c72b65174a054",
      },
    },
  },
] as const;
