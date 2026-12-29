// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it } from "vitest";
import { CAPABILITY_METADATA } from "@omnesis/core";

// @ts-expect-error — portal modules ship as plain JS without type declarations.
import { capabilityTitle, localizeCapabilities } from "./capability-text.js";
// @ts-expect-error — portal modules ship as plain JS without type declarations.
import { __setLocaleForTest } from "./i18n.js";

afterEach(() => __setLocaleForTest("en"));

const served = Object.values(CAPABILITY_METADATA).map((meta) => ({ ...meta }));

const readsPictures = (role: string) => role.startsWith("image-");

describe("capability texts", () => {
  it("are the gateway's own in English", () => {
    expect(localizeCapabilities({ capabilities: served }).capabilities).toEqual(served);
    for (const { role, title } of served) expect(capabilityTitle(role)).toBe(readsPictures(role) ? title : null);
  });

  it("are translated for the capabilities that read pictures, and no other", async () => {
    await __setLocaleForTest("de");
    const { capabilities } = localizeCapabilities({ capabilities: served });
    for (const [index, capability] of capabilities.entries()) {
      expect(capability.description !== served[index].description, capability.role).toBe(readsPictures(capability.role));
    }
    expect(capabilityTitle("image-captioner")).toBe("Bildbeschreibungen");
  });

  it("keep the gateway's text for a capability or a wording the portal does not know", async () => {
    await __setLocaleForTest("de");
    const unknown = { role: "future-role", title: "Future", description: "Does something new." };
    const reworded = { role: "image-captioner", title: "Picture reader", description: "Reads pictures." };
    expect(localizeCapabilities({ capabilities: [unknown, reworded] }).capabilities).toEqual([unknown, reworded]);
    expect(capabilityTitle("future-role")).toBeNull();
  });
});
