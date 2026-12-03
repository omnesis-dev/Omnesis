// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_CONNECTION_CONFIG,
  generateLoginNode,
  generateRegistrationNode,
  initAuthCreds,
  proto,
} from "@whiskeysockets/baileys";
import { describe, expect, test } from "vitest";

const { Platform } = proto.ClientPayload.UserAgent;
const { WebSubPlatform } = proto.ClientPayload.WebInfo;

describe("Baileys companion platform payloads", () => {
  test.each([
    ["Mac OS", "Desktop", true, Platform.MACOS, WebSubPlatform.DARWIN],
    ["Mac OS", "Desktop", false, Platform.WEB, WebSubPlatform.WEB_BROWSER],
    ["Mac OS", "Chrome", true, Platform.WEB, WebSubPlatform.WEB_BROWSER],
    ["Windows", "Desktop", true, Platform.WEB, WebSubPlatform.WIN_HYBRID],
    ["Windows", "Desktop", false, Platform.WEB, WebSubPlatform.WEB_BROWSER],
    ["Ubuntu", "Chrome", true, Platform.WEB, WebSubPlatform.WEB_BROWSER],
    ["Ubuntu", "Android", true, Platform.ANDROID, undefined],
    ["Ubuntu", "android", false, Platform.ANDROID, undefined],
  ] as const)(
    "%s/%s with full history %s advertises compatible login and registration platforms",
    (os, browser, syncFullHistory, platform, webSubPlatform) => {
      const config = {
        ...DEFAULT_CONNECTION_CONFIG,
        browser: [os, browser, "1.0"] as [string, string, string],
        syncFullHistory,
      };
      const payloads = [
        generateLoginNode("15550100001:1@s.whatsapp.net", config),
        generateRegistrationNode(initAuthCreds(), config),
      ];

      for (const payload of payloads) {
        expect(payload.userAgent?.platform).toBe(platform);
        expect(payload.webInfo?.webSubPlatform).toBe(webSubPlatform);
      }
    },
  );
});
