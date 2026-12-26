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

describe("capability texts", () => {
  it("name and describe every capability exactly as the gateway does in English", () => {
    expect(localizeCapabilities({ capabilities: served }).capabilities).toEqual(served);
    for (const { role, title } of served) expect(capabilityTitle(role)).toBe(title);
  });

  it("translate every capability the gateway can send", async () => {
    await __setLocaleForTest("de");
    const { capabilities } = localizeCapabilities({ capabilities: served });
    for (const [index, capability] of capabilities.entries()) {
      expect(capability.description, capability.role).not.toBe(served[index].description);
    }
    expect(capabilityTitle("image-captioner")).toBe("Bildbeschreibungen");
  });

  it("translate the text experimental mode appends", async () => {
    const { description, experimentalDescription } = CAPABILITY_METADATA.decision;
    const decision = {
      ...CAPABILITY_METADATA.decision,
      description: `${description} ${experimentalDescription}`,
    };
    await __setLocaleForTest("de");
    const [translated] = localizeCapabilities({ capabilities: [decision] }).capabilities;
    expect(translated.description).toContain("Im experimentellen Modus");
    expect(translated.description).not.toContain("experimental mode");
  });

  it("keep the gateway's text for a capability or a wording the portal does not know", async () => {
    await __setLocaleForTest("de");
    const unknown = { role: "future-role", title: "Future", description: "Does something new." };
    const reworded = { role: "ocr", title: "Text reader", description: "Reads text." };
    expect(localizeCapabilities({ capabilities: [unknown, reworded] }).capabilities).toEqual([unknown, reworded]);
    expect(capabilityTitle("future-role")).toBeNull();
  });
});
