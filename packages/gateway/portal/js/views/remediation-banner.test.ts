// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
// @ts-expect-error — sibling .js module, no .d.ts in the portal tree.
import { RemediationCard } from "./remediation-banner.js";
// @ts-expect-error — portal modules are plain JS.
import { setSourceMeta } from "../lib/format.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
function collectText(vnode: any): string {
  if (vnode == null || typeof vnode === "boolean" || vnode.props?.["aria-hidden"] === "true") return "";
  if (Array.isArray(vnode)) return vnode.map(collectText).join("");
  if (typeof vnode === "string" || typeof vnode === "number") return String(vnode);
  if (typeof vnode.type === "function") return collectText(vnode.type(vnode.props));
  return collectText(vnode.props?.children);
}

describe("RemediationCard", () => {
  test("renders the condition on the device, the sources, the steps, the executable and the restart", () => {
    const text = collectText(
      RemediationCard({
        group: {
          deviceId: "dev-a",
          remediation: {
            summary: "Disk access is required",
            steps: [
              "Open the privacy settings pane.",
              "Add the executable.",
            ],
            executable: "/opt/example/bin/node",
            restartRequired: true,
          },
          affectedSourceIds: ["apple-imessage:local", "apple-notes:local"],
        },
        deviceName: "Maya-Laptop",
      }),
    );
    expect(text).toContain("Disk access is required on Maya-Laptop");
    expect(text).toContain("2 sources waiting:");
    expect(text).toContain("Open the privacy settings pane.");
    expect(text).toContain("Add the executable.");
    expect(text).toContain("Restart the collector.");
    expect(text).toContain("/opt/example/bin/node");
  });

  test("keeps only the required action and target device visible until expanded", () => {
    const card = RemediationCard({
      group: {
        deviceId: "desk",
        affectedSourceIds: ["files:work"],
        remediation: { summary: "Grant access", steps: ["Open Settings."] },
      },
      deviceName: "Studio",
    });
    expect(card.type).toBe("details");
    expect(card.props.open).toBeFalsy();
    const [heading, explanation] = card.props.children;
    expect(heading.type).toBe("summary");
    expect(collectText(heading)).toBe("Grant access on Studio");
    expect(collectText(explanation)).toContain("Open Settings.");
  });

  test("keeps one icon per distinct source image in the summary, with every account still listed", () => {
    setSourceMeta({
      letters: { icon: "/letters.png", label: "Letters" },
      "files:one": { icon: "/folder.png", label: "Folder" },
    });
    try {
      const card = RemediationCard({
        group: {
          deviceId: "desk",
          affectedSourceIds: ["letters:a", "letters:b", "files:one"],
          remediation: { summary: "Grant access", steps: ["Open Settings."] },
        },
        deviceName: "Studio",
      });
      const [heading, explanation] = card.props.children;
      const [marks] = heading.props.children;
      expect(marks.map((mark: any) => mark.props.children.props.src)).toEqual(["/letters.png", "/folder.png"]);
      expect(collectText(heading)).toBe("Grant access on Studio");
      expect(collectText(explanation)).toContain("3 sources waiting:");
      expect(collectText(explanation)).toContain("Letters, Letters, Folder");
    } finally {
      setSourceMeta({});
    }
  });

  test("omits the executable and the restart when the remedy has neither", () => {
    const text = collectText(
      RemediationCard({
        group: {
          deviceId: "dev-a",
          remediation: {
            summary: "Access is required",
            steps: ["Grant it."],
            restartRequired: false,
          },
          affectedSourceIds: ["vault-notes:operator"],
        },
        deviceName: "Maya-Laptop",
      }),
    );
    expect(text).toContain("1 source waiting:");
    expect(text).not.toContain("Restart the collector");
    expect(text).not.toContain("Executable");
  });
});

test("pairing cards link to their own device flows only when the roster needs pairing", () => {
  const props = {
    group: { deviceId: "device&one", affectedSourceIds: ["example:local"],
      remediation: { summary: "Pairing required", steps: ["Pair again."], restartRequired: false } },
    deviceName: "Fictional notebook",
  };
  function links(vnode: any): string[] {
    if (vnode == null || typeof vnode !== "object") return [];
    if (Array.isArray(vnode)) return vnode.flatMap(links);
    return [...(vnode.type === "a" ? [vnode.props.href] : []), ...links(vnode.props?.children)];
  }
  expect(links(RemediationCard({ ...props, device: { kind: "collector", revokedAt: 1, needsPairing: true } }))).toEqual([
    "/portal/settings/devices?device=device%26one&deviceAction=repair",
    "/portal/settings/devices?device=device%26one&deviceAction=forget",
  ]);
  expect(links(RemediationCard(props))).toEqual([]);
  expect(links(RemediationCard({ ...props, device: { kind: "collector", needsPairing: false } }))).toEqual([]);
});
