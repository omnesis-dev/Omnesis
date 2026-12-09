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
    expect(networkIcon("chatgpt-dots").url).toContain("domain=chatgpt.com");
    expect(networkIcon("linego").url).toContain("domain=line.me");
    expect(networkIcon("groupme").url).toContain("domain=web.groupme.com");
  });

  test("covers the other networks Beeper connects by name", () => {
    const domains: Record<string, string> = {
      "chatgpt-dots": "chatgpt.com",
      "claude-duet": "claude.ai",
      "grok-bot": "grok.com",
      tumblr: "tumblr.com",
      viber: "viber.com",
      snapchat: "snapchat.com",
      wechat: "wechat.com",
      reddit: "reddit.com",
      threads: "threads.com",
    };
    for (const [name, domain] of Object.entries(domains)) {
      expect(networkIcon(undefined, name).url).toContain(`domain=${domain}`);
    }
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
    expect(networkIcon("imessagego", "imessage")).toBe(beeperIcon);
    expect(networkIcon(undefined, "kakaotalk")).toBe(beeperIcon);
    expect(networkIcon(undefined, "muse")).toBe(beeperIcon);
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
