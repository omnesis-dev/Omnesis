// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { beeperIcon, KNOWN_NETWORK_KEYS, networkIcon } from "./icons.js";

describe("networkIcon", () => {
  test("shows the network's own mark for the bridge types Beeper reports", () => {
    expect(networkIcon("instagramgo").url).toContain("domain=instagram.com");
    expect(networkIcon("facebookgo").url).toContain("domain=facebook.com");
    expect(networkIcon("twitter").url).toContain("domain=x.com");
    expect(networkIcon("slackgo").url).toContain("domain=slack.com");
    expect(networkIcon("discordgo").url).toContain("domain=discord.com");
    expect(networkIcon("whatsapp").url).toContain("static.whatsapp.net");
    expect(networkIcon("gmessages").url).toContain("messages_48dp");
  });

  test("recognizes a network by its display name", () => {
    expect(networkIcon(undefined, "Instagram").url).toContain("instagram.com");
    expect(networkIcon(undefined, "facebook-messenger").url).toContain("facebook.com");
    expect(networkIcon(undefined, "X").url).toContain("x.com");
    expect(networkIcon(undefined, "google-messages").url).toContain("messages_48dp");
  });

  test("takes the first candidate it recognizes", () => {
    expect(networkIcon("slackgo", "Instagram").url).toContain("slack.com");
    expect(networkIcon("unknownbridge", "Discord").url).toContain("discord.com");
  });

  test("keeps Beeper's glyph for its own chats, the networks left out and anything unknown", () => {
    expect(networkIcon("matrix", "Beeper")).toBe(beeperIcon);
    expect(networkIcon("signal", "Signal")).toBe(beeperIcon);
    expect(networkIcon("telegram", "Telegram")).toBe(beeperIcon);
    expect(networkIcon("linkedin", "LinkedIn")).toBe(beeperIcon);
    expect(networkIcon("chatgpt-dots")).toBe(beeperIcon);
    expect(networkIcon()).toBe(beeperIcon);
    expect(networkIcon("", "  ")).toBe(beeperIcon);
    expect(networkIcon("constructor", "toString")).toBe(beeperIcon);
  });

  test("a network icon is complete and hot-linked, never bundled", () => {
    for (const key of KNOWN_NETWORK_KEYS) {
      const icon = networkIcon(key);
      expect(icon).not.toBe(beeperIcon);
      expect(icon).toMatchObject({
        sfSymbol: expect.any(String),
        color: expect.stringMatching(/^#[0-9A-F]{6}$/i),
        bgColor: expect.stringMatching(/^#[0-9A-F]{6}$/i),
        url: expect.stringMatching(/^https:\/\//),
      });
      expect(icon.imageDataUri).toBeUndefined();
    }
  });
});
