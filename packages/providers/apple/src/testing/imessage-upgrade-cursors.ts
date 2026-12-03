// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Cursors captured by running each named release's imessage.ts against the
 * synthetic history in imessage-upgrade.test.ts. sourceBlob identifies the
 * exact historical source. Both a completed cycle and a page interrupted at
 * 500 of 514 messages are kept, so tests need no Git checkout or old runtime.
 */
export const historicalIMessageCursors = [
  {
    ref: "v0.6.0",
    sourceBlob: "46179b3f964f1e9eb4c2d310efcdfd7fa7eb199a",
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
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
    },
    midCycleHasMore: true,
  },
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
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
    },
    midCycleHasMore: true,
  },
  {
    ref: "v0.8.0",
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
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
    },
    midCycleHasMore: true,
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
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
    },
    midCycleHasMore: true,
  },
  {
    ref: "c6b7912917ba0b77064a9fc100a27e000aad67bd",
    sourceBlob: "00072c010b7a3778088aece04ce8c3ef37991367",
    cursor: {
      lastRowId: 4,
      lastSnapshotSignature: "583a538a61f88e7612d95cf6584008830ae9ef2ad74e39b4451d50f26c0183dd",
      lastDaySignatures: {
        "+15550100101:2024-01-03":
          "a2f04e22e7836d4a80cdd88150d1f00a4a6fc6cf8421ad116d3a69dc184ce7d6~3405e492ac7cb21e6cf8cf8f5e583af6a554cbc44bd4464f5a70ff37215fe723",
        "+15550100101:2024-02-05":
          "1e2f87ec894f57b7ec6658583221177ec7b5b7731d693046c61c72b65174a054~699e705f123ed1dffbde7a139456fe9774676c642f5a5abfab772cddb9076d16",
        "chat-upgrade-group:2024-01-04":
          "13b9a3afdf6b98de1531d1f805a4e677506309c3a2e0156308d5df0fa7d0586a~ca41b757880a4bee868ba77830c801026118d176804af84e079ce2d12cdebb44",
      },
      mediaBackfill: {
        version: 1,
      },
    },
    externalIds: [
      "+15550100101:2024-01-03",
      "+15550100101:2024-02-05",
      "chat-upgrade-group:2024-01-04",
    ],
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
      mediaBackfill: {
        version: 1,
      },
    },
    midCycleHasMore: true,
  },
  {
    ref: "88e027877",
    sourceBlob: "6658b597c720056414667832d60985ceb96f7ec1",
    cursor: {
      lastRowId: 4,
      dayIndex: {
        days: {
          "+15550100101": {
            "2024-01": "03a2f04e222ceb65c1",
            "2024-02": "051e2f87eccb84b16e",
          },
          "chat-upgrade-group": {
            "2024-01": "0413b9a3af552d3a8d",
          },
        },
        coverage: {
          context: "8d35f6bb193ba205531a7590cae1aa009180622c1473229915d5f5d80b2bbba2",
          cutoff: null,
          upTo: 4,
          months: {
            "2024-01": [2, 3, 3, 0, 0, 0],
            "2024-02": [2, 7, 2, 0, 0, 0],
          },
          chats: {
            "+15550100101": "d946540e71803c28",
            "chat-upgrade-group": "f5c8217e5be408e6",
          },
          listedAt: 1796083200000,
          changedAt: 1796083200000,
        },
      },
      mediaBackfill: {
        version: 1,
      },
    },
    externalIds: [
      "+15550100101:2024-01-03",
      "+15550100101:2024-02-05",
      "chat-upgrade-group:2024-01-04",
    ],
    midCycleCursor: {
      lastRowId: 500,
      cycleQueueTotal: 514,
      cycleProcessed: 500,
      dayIndex: {
        days: {
          "+15550100101": {
            "2024-01": "03a2f04e222ceb65c1",
            "2024-02": "051e2f87eccb84b16e",
            "2024-03": "07d50f0a29b4007858",
          },
          "chat-upgrade-group": {
            "2024-01": "0413b9a3af552d3a8d",
          },
        },
      },
      mediaBackfill: {
        version: 1,
      },
    },
    midCycleHasMore: true,
    secondsCutoffCursor: {
      lastRowId: 4,
      dayIndex: {
        days: {},
        coverage: {
          context: "8d35f6bb193ba205531a7590cae1aa009180622c1473229915d5f5d80b2bbba2",
          cutoff: 728438400000000000,
          upTo: 4,
          months: {
            "2024-01": [2, 3, 3, 0, 0, 0],
            "2024-02": [2, 7, 2, 0, 0, 0],
          },
          chats: {
            "+15550100101": "d946540e71803c28",
            "chat-upgrade-group": "f5c8217e5be408e6",
          },
          listedAt: 1796083200000,
          changedAt: 1796083200000,
        },
      },
      mediaBackfill: {
        version: 1,
      },
    },
  },
] as const;
