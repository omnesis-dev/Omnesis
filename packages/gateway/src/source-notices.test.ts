// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { STORAGE_REFUSED_MESSAGE } from "@omnesis/core";
import { SourceId } from "@omnesis/types";
import { buildSourceNotices } from "./source-notices.js";
import type { DisplaySyncStatus } from "./sync-status.js";

const base: DisplaySyncStatus = {
  sourceId: SourceId("example-source:local"),
  state: "synced",
  lastSyncAt: "2026-03-01T10:00:00.000Z",
};

describe("buildSourceNotices", () => {
  test("a healthy source with nothing to say has no notices", () => {
    expect(buildSourceNotices(base)).toEqual([]);
  });

  test("a sync refused to protect the storage reads as a pause, not a failure", () => {
    expect(
      buildSourceNotices({ ...base, state: "error", errorMessage: STORAGE_REFUSED_MESSAGE }),
    ).toEqual([
      {
        kind: "error",
        severity: "warning",
        title: "Paused to protect the gateway's storage",
        detail: "Syncing resumes on its own once the gateway can store more data.",
        steps: ["Open Settings → Storage to see what is needed."],
      },
    ]);
  });

  test("unknown coverage keeps the source's own reason and asks nothing", () => {
    const [notice] = buildSourceNotices({
      ...base,
      coverage: "unknown",
      coverageDetail: "The app deletes old items on its own",
    });
    expect(notice).toEqual({
      kind: "coverage-unknown",
      severity: "info",
      title: "Older history may be incomplete",
      detail: "The app deletes old items on its own. Nothing needs doing.",
    });
  });

  test("partial coverage says only what the source said", () => {
    const [notice] = buildSourceNotices({
      ...base,
      coverage: "partial",
      coverageDetail: "One profile could not be read on this pass.",
    });
    expect(notice).toEqual({
      kind: "coverage-partial",
      severity: "info",
      title: "Some history is not here",
      detail: "One profile could not be read on this pass.",
    });
  });

  test("complete coverage says nothing", () => {
    expect(buildSourceNotices({ ...base, coverage: "complete" })).toEqual([]);
  });

  test("a replica dispute names the device that deleted, in the source's unit", () => {
    const [notice] = buildSourceNotices(
      { ...base, unitName: "messages", restoredClaims: 9 },
      { dispute: { count: 9, deletedBy: ["travel-laptop"] } },
    );
    expect(notice).toMatchObject({
      kind: "replica-dispute",
      severity: "info",
      title: "Keeping 9 messages that travel-laptop no longer has",
    });
    expect(notice!.detail).toContain("nothing is lost");
    expect(notice!.steps).toHaveLength(1);
  });

  test("a dispute whose deleter is unnamed still reads, in the singular", () => {
    const [notice] = buildSourceNotices(
      { ...base, unitName: "messages" },
      { dispute: { count: 1, deletedBy: [] } },
    );
    expect(notice!.title).toBe("Keeping 1 item that another device no longer has");
  });

  test("several deleters are named together", () => {
    const [notice] = buildSourceNotices(base, {
      dispute: { count: 2, deletedBy: ["studio-desk", "travel-laptop"] },
    });
    expect(notice!.title).toBe("Keeping 2 items that studio-desk and travel-laptop no longer have");
  });

  test("an error with a remedy leads with the remedy and keeps the raw message as detail", () => {
    const [notice] = buildSourceNotices({
      ...base,
      state: "error",
      errorMessage: "EPERM: operation not permitted",
      erroredAt: "2026-03-02T08:00:00.000Z",
      remediation: {
        summary: "Disk access is required",
        steps: ["Open the settings pane.", "Turn on disk access for the collector."],
        executable: "/usr/local/bin/node",
        restartRequired: true,
      },
    });
    expect(notice).toEqual({
      kind: "error",
      severity: "error",
      title: "Disk access is required",
      detail: "EPERM: operation not permitted",
      steps: [
        "Open the settings pane.",
        "Turn on disk access for the collector.",
        "The program running the collector is /usr/local/bin/node.",
        "Then restart the collector.",
      ],
      since: "2026-03-02T08:00:00.000Z",
    });
  });

  test.each([
    [
      "Cannot read the folder at /srv/notes: ENOENT: no such file or directory, lstat '/srv/notes'",
      "Cannot read the folder at /srv/notes: it isn’t there any more. It may have been moved, or its disk disconnected.",
    ],
    [
      "EACCES: permission denied, scandir '/srv/notes'",
      "Omnesis can’t read /srv/notes: its permissions don’t allow it.",
    ],
    ["EIO: i/o error, read", "Omnesis can’t read a file or folder: its disk doesn’t answer."],
    [
      "TypeError: fetch failed",
      "The device couldn’t connect. Check its network. Omnesis tries again by itself.",
    ],
    [
      "NSURLErrorDomain Code=-1009 offline",
      "The device couldn’t connect. Check its network. Omnesis tries again by itself.",
    ],
    [
      "NSURLErrorDomain Code=-1200 failure",
      "The device couldn’t complete the request. Check its connection.",
    ],
    [
      'Gateway error 507: {"error":"No room."}',
      "There isn’t enough free space for new items. Collection continues by itself once there is room.",
    ],
    [
      'Gateway error 409: {"error":"Another computer is collecting this source."}',
      "Another computer is collecting this source.",
    ],
    [
      'Gateway error 500: {"error":"TypeError: x is undefi',
      "Your library couldn’t take in the new items.",
    ],
  ])("%s is said in plain words, with the report kept as detail", (errorMessage, title) => {
    expect(buildSourceNotices({ ...base, state: "error", errorMessage })).toEqual([
      {
        kind: "error",
        severity: "error",
        title,
        detail: errorMessage,
        steps: ["It is retried on the next sync."],
      },
    ]);
  });

  test.each(["store locked", "EWEIRD: something, lstat '/srv/notes'", undefined])(
    "an error with no plain words (%s) keeps the general title",
    (errorMessage) => {
      const [notice] = buildSourceNotices({ ...base, state: "error", errorMessage });
      expect(notice!.title).toBe("The last sync failed");
      expect(notice!.detail).toBe(errorMessage);
    },
  );

  test("needs-auth asks for a reconnect, naming the account when it can", () => {
    const [auth] = buildSourceNotices({
      ...base,
      state: "needs-auth",
      providerId: "example:account-1",
      errorMessage: "needs reauth: run `cli -- sources reauth example:account-1`",
    });
    expect(auth).toMatchObject({
      kind: "needs-auth",
      severity: "error",
      steps: [
        "Reconnect the account — in the portal, or with: omnesis sources reauth example:account-1",
      ],
    });
    expect(buildSourceNotices({ ...base, state: "needs-auth" })[0]!.steps).toEqual([
      "Reconnect the account.",
    ]);
  });

  test("rate-limited is information, without a retry window that would go stale", () => {
    const [limited] = buildSourceNotices({
      ...base,
      state: "rate-limited",
      errorMessage: "rate-limited: rate limited; retrying in ~6h",
      erroredAt: "2026-03-02T08:00:00.000Z",
    });
    expect(limited).toEqual({
      kind: "rate-limited",
      severity: "info",
      title: "Paused by the provider's rate limit",
      detail: "Syncing resumes on its own once the provider allows it. Nothing needs doing.",
      since: "2026-03-02T08:00:00.000Z",
    });
  });

  test("a phone permission that keeps the source from syncing names the capability", () => {
    const [notice] = buildSourceNotices({
      ...base,
      state: "permission-degraded",
      permissionHealth: {
        state: "permission-degraded",
        reportedState: "permission-degraded",
        checkedAt: Date.UTC(2026, 2, 4),
        receivedAt: Date.UTC(2026, 2, 4),
        validUntil: Date.UTC(2026, 2, 5),
        reportStale: false,
        capabilities: [
          {
            id: "library",
            label: "Photo library",
            state: "permission-degraded",
            requirement: "required",
            impact: "only selected photos are read",
            remediation: "Allow access to all photos in the app's settings",
            repairAction: "open-app-settings",
          },
        ],
      },
    });
    expect(notice).toEqual({
      kind: "permission",
      severity: "warning",
      title: "A permission this source needs is limited",
      detail: "Photo library: only selected photos are read.",
      steps: ["Allow access to all photos in the app's settings."],
      since: "2026-03-04T00:00:00.000Z",
    });
  });

  test("a sync issue carries its remedy and first-observed time", () => {
    const [notice] = buildSourceNotices({
      ...base,
      issues: [
        {
          code: "snapshot-withheld",
          scope: "partition",
          kind: "unknown",
          count: 1,
          message:
            "Items deleted at the source are not being removed yet: a folder was unreadable.",
          remediation: {
            summary: "Nothing is lost.",
            steps: ["This clears on its own."],
            restartRequired: false,
          },
          since: Date.UTC(2026, 2, 3),
        },
      ],
    });
    expect(notice).toEqual({
      kind: "sync-issue",
      severity: "warning",
      title: "Items deleted at the source are not being removed yet: a folder was unreadable.",
      detail: "Nothing is lost.",
      steps: ["This clears on its own."],
      since: "2026-03-03T00:00:00.000Z",
    });
  });

  test("an issue the source marks as information is an info notice", () => {
    const [notice] = buildSourceNotices({
      ...base,
      issues: [
        {
          code: "transcription-awaiting",
          scope: "item",
          kind: "transient",
          count: 4,
          severity: "info",
          message: "4 voice notes awaiting transcription",
          since: Date.UTC(2026, 2, 3),
        },
      ],
    });
    expect(notice.kind).toBe("sync-issue");
    expect(notice.severity).toBe("info");
    expect(notice.title).toBe("4 voice notes awaiting transcription");
  });

  test("notices come most severe first", () => {
    const notices = buildSourceNotices(
      {
        ...base,
        state: "error",
        errorMessage: "boom",
        coverage: "unknown",
        issues: [
          { scope: "item", kind: "unknown", count: 2, message: "Two rows were skipped.", since: 1 },
        ],
      },
      { dispute: { count: 3, deletedBy: ["studio-desk"] } },
    );
    expect(notices.map((n) => n.severity)).toEqual(["error", "warning", "info", "info"]);
  });

  test("a stale source without a hint still explains itself", () => {
    expect(buildSourceNotices({ ...base, state: "stale" })[0]).toMatchObject({
      kind: "stale",
      severity: "warning",
    });
  });

  test("stale and auth-expiring become warnings", () => {
    expect(
      buildSourceNotices({
        ...base,
        state: "stale",
        staleHint: "Open the app so it records again.",
      })[0],
    ).toMatchObject({
      kind: "stale",
      severity: "warning",
      detail: "Open the app so it records again.",
    });
    expect(
      buildSourceNotices({
        ...base,
        state: "auth-expiring",
        consentExpiresAt: "2026-10-12T00:00:00Z",
      })[0],
    ).toMatchObject({ kind: "auth-expiring", title: "Connection expires on 12 October 2026" });
  });
});

test("a retry keeps its known scoped access warning without turning unrelated stale errors into notices", () => {
  const remediation = {
    summary: "Review collection access",
    steps: ["Check the selected source again"],
    restartRequired: false,
    access: {
      status: "denied" as const,
      checkedAt: "2026-01-01T00:00:00Z",
      scopeDigest: "a".repeat(64),
      target: "unverified" as const,
    },
  };
  expect(buildSourceNotices({ ...base, state: "syncing", remediation })).toMatchObject([
    { kind: "error", title: "Review collection access", severity: "error" },
  ]);
  expect(
    buildSourceNotices({
      ...base,
      state: "syncing",
      remediation: { summary: "Old generic failure", steps: [], restartRequired: false },
    }),
  ).toEqual([]);
  expect(buildSourceNotices({ ...base, state: "synced" })).toEqual([]);
});

describe("how current it is", () => {
  const now = Date.parse("2026-03-10T10:00:00.000Z");
  const kinds = (currency: NonNullable<DisplaySyncStatus["currency"]>, extra = {}) =>
    buildSourceNotices({ ...base, ...extra, currency }, { now }).map((n) => n.kind);

  test("a current source says nothing", () => {
    expect(kinds({ standard: "vouched", vouchedThrough: "2026-03-10T09:55:00.000Z" })).toEqual([]);
    expect(kinds({ standard: "clock" })).toEqual([]);
  });

  test("a stopped source tells a lost claim from lost reads", () => {
    const title = (currency: NonNullable<DisplaySyncStatus["currency"]>) =>
      buildSourceNotices({ ...base, currency }, { now })[0]!.title;
    const checkedThrough = "2026-03-10T09:00:00.000Z";
    expect(title({ standard: "read", stopped: true })).toBe("It has stopped reporting");
    expect(title({ standard: "vouched", stopped: true, checkedThrough })).toBe(
      "It can no longer tell whether anything is missing",
    );
    // A read that vouched moves both dates, so equal ones mean that no read followed.
    const vouchedThrough = checkedThrough;
    expect(title({ standard: "vouched", stopped: true, checkedThrough, vouchedThrough })).toBe(
      "It has stopped reporting",
    );
    expect(
      title({
        standard: "vouched",
        stopped: true,
        checkedThrough: "2026-03-06T09:00:00.000Z",
        vouchedThrough: "2026-03-05T09:00:00.000Z",
      }),
    ).toBe("It has stopped reporting");
  });

  test("a failing source is not also called stopped, and names what it blocks", () => {
    const heldWatches = [
      { id: "w1", name: "No reply from Jamie", dueAt: "2026-03-10T09:50:00.000Z" },
    ];
    expect(
      kinds(
        { standard: "vouched", stopped: true, heldWatches },
        { state: "error", errorMessage: "timed out" },
      ),
    ).toEqual(["error", "holding-watches"]);
    // An ordinary wait of a few minutes is not a warning.
    expect(kinds({ standard: "vouched", heldWatches })).toEqual([]);
  });

  test("a quiet device is asked about with both answers", () => {
    const [notice] = buildSourceNotices(
      { ...base, currency: { standard: "read", quiet: true, stopped: true } },
      { now },
    );
    expect(notice).toMatchObject({
      kind: "quiet-device",
      actions: ["keep-waiting", "stop-waiting"],
    });
  });

  test("a device set aside can be taken back", () => {
    const [notice] = buildSourceNotices(
      { ...base, currency: { standard: "read", setAside: true } },
      { now },
    );
    expect(notice).toMatchObject({ kind: "set-aside", actions: ["keep-waiting"] });
  });

  test("unread parts and a backlog are named", () => {
    expect(kinds({ standard: "vouched", gaps: ["Archive"], queued: { count: 2 } }).sort()).toEqual([
      "unread-parts",
      "waiting-to-send",
    ]);
  });
});
