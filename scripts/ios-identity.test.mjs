// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { prepareIOSSimulator } from "./ci/prepare-ios-simulator.mjs";
import { waitForIOSDestination } from "./ci/wait-ios-destination.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const spec = parse(read("ios/project.yml"));

function baseIdentity(localConfig = "") {
  const config = read("ios/Config.xcconfig").replace('#include? "Local.xcconfig"', localConfig);
  const definitions = [...config.matchAll(/^OMNESIS_BUNDLE_ID\s*=\s*([^\s/]+)\s*$/gm)];
  return definitions.at(-1)?.[1];
}

function expanded(value, base) {
  return value.replaceAll("$(OMNESIS_BUNDLE_ID)", base);
}

function plistValue(path, key) {
  const xml = read(path);
  const match = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`));
  expect(match, `${path} has ${key}`).not.toBeNull();
  return match[1];
}

/**
 * A target's base build setting, resolving the XcodeGen templates it uses:
 * the target's own setting wins, then its templates' with their
 * `${attribute}` placeholders filled from `templateAttributes`.
 */
function targetSetting(target, key) {
  const definition = spec.targets[target];
  const own = definition?.settings?.base?.[key];
  if (own !== undefined) return own;
  for (const name of definition?.templates ?? []) {
    const value = spec.targetTemplates[name]?.settings?.base?.[key];
    if (value === undefined) continue;
    return value.replace(/\$\{(\w+)\}/g, (_, attribute) =>
      attribute === "target_name" ? target : definition.templateAttributes[attribute],
    );
  }
  return undefined;
}

function targetIdentity(target, base) {
  const configured = targetSetting(target, "PRODUCT_BUNDLE_IDENTIFIER");
  return expanded(configured ?? spec.settings.base.PRODUCT_BUNDLE_IDENTIFIER, base);
}

describe("iOS build identities", () => {
  it.each([
    ["official", "", "dev.omnesis.ios"],
    ["independent", "OMNESIS_BUNDLE_ID = com.example.myomnesis", "com.example.myomnesis"],
  ])("expands the %s base across every target and companion relationship", (_, local, base) => {
    expect(baseIdentity(local)).toBe(base);
    const appTargets = [
      "Omnesis",
      "OmnesisDemo",
      "OmnesisNotificationService",
      "OmnesisWidgets",
      "OmnesisShareExtension",
      "OmnesisDemoShareExtension",
      "OmnesisSafariExtension",
      "OmnesisWatch",
      "OmnesisWatchWidgets",
      "OmnesisDemoWatch",
      "OmnesisDemoWatchWidgets",
    ];
    const identities = Object.fromEntries(
      appTargets.map((target) => [target, targetIdentity(target, base)]),
    );
    expect(identities).toEqual({
      Omnesis: base,
      OmnesisDemo: `${base}.demo`,
      OmnesisNotificationService: `${base}.notification-service`,
      OmnesisWidgets: `${base}.widgets`,
      OmnesisShareExtension: `${base}.share-extension`,
      OmnesisDemoShareExtension: `${base}.demo.share-extension`,
      OmnesisSafariExtension: `${base}.safari-extension`,
      OmnesisWatch: `${base}.watchkitapp`,
      OmnesisWatchWidgets: `${base}.watchkitapp.widgets`,
      OmnesisDemoWatch: `${base}.demo.watchkitapp`,
      OmnesisDemoWatchWidgets: `${base}.demo.watchkitapp.widgets`,
    });
    // Each watch app pairs with the iPhone app that embeds it.
    expect(
      plistValue("ios/Sources/OmnesisWatch/Info.plist", "WKCompanionAppBundleIdentifier"),
    ).toBe("$(OMNESIS_WATCH_COMPANION_BUNDLE_ID)");
    for (const [watch, phone] of [
      ["OmnesisWatch", "Omnesis"],
      ["OmnesisDemoWatch", "OmnesisDemo"],
    ]) {
      expect(expanded(targetSetting(watch, "OMNESIS_WATCH_COMPANION_BUNDLE_ID"), base)).toBe(
        identities[phone],
      );
      expect(spec.targets[phone].dependencies.map((dependency) => dependency.target)).toContain(
        watch,
      );
    }
    expect(targetSetting("Omnesis", "OMNESIS_APP_DISPLAY_NAME")).toBe("Omnesis");
    expect(plistValue("ios/Info.plist", "CFBundleDisplayName")).toBe("$(OMNESIS_APP_DISPLAY_NAME)");
    expect(plistValue("ios/Info.plist", "CFBundleIdentifier")).toBe("$(PRODUCT_BUNDLE_IDENTIFIER)");
    expect(plistValue("ios/Info-Demo.plist", "CFBundleIdentifier")).toBe(
      "$(PRODUCT_BUNDLE_IDENTIFIER)",
    );
  });

  it.each(["dev.omnesis.ios", "com.example.myomnesis"])(
    "isolates app and extension Keychain groups and share containers for %s",
    (base) => {
      const shared = `${base}.notifications`;
      const widgetShared = `${base}.task-widgets`;
      const safariShared = `${base}.safari`;
      const production = read("ios/Omnesis.entitlements");
      const demo = read("ios/Omnesis-Demo.entitlements");
      const service = read("ios/OmnesisNotificationService.entitlements");
      const widgets = read("ios/OmnesisWidgets.entitlements");
      const safari = read("ios/OmnesisSafariExtension.entitlements");
      const group = (xml) =>
        [...xml.matchAll(/<string>\$\(AppIdentifierPrefix\)([^<]+)<\/string>/g)].map((match) =>
          expanded(match[1], base),
        );
      const share = read("ios/OmnesisShareExtension.entitlements");
      expect(group(production)).toEqual([
        base,
        shared,
        widgetShared,
        safariShared,
        `${base}.share`,
      ]);
      expect(group(demo)).toEqual([`${base}.demo`, `${base}.demo.share`]);
      for (const [phone, phoneInfo, entitlements, display] of [
        ["Omnesis", "ios/Info.plist", production, "Omnesis"],
        ["OmnesisDemo", "ios/Info-Demo.plist", demo, "Omnesis Demo"],
      ]) {
        const target = `${phone}ShareExtension`;
        const extension = spec.targets[target];
        const host = targetIdentity(phone, base);
        const resolve = (value) =>
          expanded(
            value.replaceAll(
              "$(OMNESIS_SHARE_APP_ID)",
              targetSetting(target, "OMNESIS_SHARE_APP_ID"),
            ),
            base,
          );
        const embedded = spec.targets[phone].dependencies.filter((dep) =>
          dep.target?.endsWith("ShareExtension"),
        );
        expect(embedded).toEqual([{ target, embed: true }]);
        expect(extension.templates).toEqual(["ShareExtension"]);
        expect(
          spec.targetTemplates.ShareExtension.settings.configs.Release
            .PROVISIONING_PROFILE_SPECIFIER,
        ).toBe("${profile}");
        expect(extension.templateAttributes.profile).toBe(`${display} Share Extension App Store`);
        expect(targetSetting(target, "PRODUCT_NAME")).toBe(target);
        expect(targetSetting(target, "CODE_SIGN_ENTITLEMENTS")).toBe(
          "OmnesisShareExtension.entitlements",
        );
        const info = `ios/${targetSetting(target, "INFOPLIST_FILE")}`;
        expect(plistValue(info, "CFBundleDisplayName")).toBe("$(OMNESIS_SHARE_DISPLAY_NAME)");
        expect(targetSetting(target, "OMNESIS_SHARE_DISPLAY_NAME")).toBe(display);
        expect(group(resolve(share))).toEqual([`${host}.share`]);
        for (const xml of [share, entitlements]) {
          expect(resolve(xml)).toContain("<key>com.apple.security.application-groups</key>");
          expect(resolve(xml).match(/<string>group\.[^<]+<\/string>/g)).toEqual([
            `<string>group.${host}.share</string>`,
          ]);
        }
        for (const path of [phoneInfo, info]) {
          expect(resolve(plistValue(path, "OmnesisShareAccessGroup"))).toBe(
            `$(AppIdentifierPrefix)${host}.share`,
          );
          expect(resolve(plistValue(path, "OmnesisShareContainer"))).toBe(`group.${host}.share`);
        }
      }
      expect(group(service)).toEqual([shared]);
      expect(group(widgets)).toEqual([widgetShared]);
      expect(group(safari)).toEqual([safariShared]);
      expect(targetSetting("OmnesisSafariExtension", "CODE_SIGN_ENTITLEMENTS")).toBe(
        "OmnesisSafariExtension.entitlements",
      );
      for (const path of ["ios/Info.plist", "ios/Sources/OmnesisSafariExtension/Info.plist"]) {
        expect(expanded(plistValue(path, "OmnesisSafariAccessGroup"), base)).toBe(
          `$(AppIdentifierPrefix)${safariShared}`,
        );
      }
      expect(read("ios/Info-Demo.plist")).not.toContain("OmnesisSafariAccessGroup");
      expect(targetSetting("OmnesisWidgets", "CODE_SIGN_ENTITLEMENTS")).toBe(
        "OmnesisWidgets.entitlements",
      );
      for (const path of ["ios/Info.plist", "ios/Sources/OmnesisWidgets/Info.plist"]) {
        expect(expanded(plistValue(path, "OmnesisTaskWidgetAccessGroup"), base)).toBe(
          `$(AppIdentifierPrefix)${widgetShared}`,
        );
      }
      expect(read("ios/Info-Demo.plist")).not.toContain("OmnesisTaskWidgetAccessGroup");
      expect(expanded(plistValue("ios/Info.plist", "OmnesisKeychainAccessGroup"), base)).toBe(
        `$(AppIdentifierPrefix)${shared}`,
      );
      expect(
        expanded(
          plistValue(
            "ios/Sources/OmnesisNotificationService/Info.plist",
            "OmnesisKeychainAccessGroup",
          ),
          base,
        ),
      ).toBe(`$(AppIdentifierPrefix)${shared}`);
    },
  );

  it("declares the signed APNs environment per configuration", () => {
    expect(spec.settings.configs.Debug.OMNESIS_APNS_ENVIRONMENT).toBe("development");
    expect(spec.settings.configs.Release.OMNESIS_APNS_ENVIRONMENT).toBe("production");
    expect(plistValue("ios/Omnesis.entitlements", "aps-environment")).toBe(
      "$(OMNESIS_APNS_ENVIRONMENT)",
    );
    expect(plistValue("ios/Omnesis-Demo.entitlements", "aps-environment")).toBe(
      "$(OMNESIS_APNS_ENVIRONMENT)",
    );
  });

  // Passkey sign-in to the cloud account needs the relay's domain as a web
  // credentials domain, so every distribution profile of the two phone apps
  // must carry the Associated Domains capability.
  it("gives both phone apps the passkey domain and an Associated Domains profile", () => {
    for (const path of ["ios/Omnesis.entitlements", "ios/Omnesis-Demo.entitlements"]) {
      expect(read(path)).toMatch(
        /<key>com\.apple\.developer\.associated-domains<\/key>\s*<array>\s*<string>webcredentials:\$\(OMNESIS_CLOUD_RELAY_RP_ID\)<\/string>\s*<\/array>/,
      );
    }
    expect(read("ios/Config.xcconfig")).toMatch(
      /^OMNESIS_CLOUD_RELAY_RP_ID = relay\.omnesis\.app$/m,
    );
    expect(spec.targets.Omnesis.settings.configs.Release.PROVISIONING_PROFILE_SPECIFIER).toBe(
      "Omnesis Cloud App Store",
    );
    expect(spec.targets.OmnesisDemo.settings.configs.Release.PROVISIONING_PROFILE_SPECIFIER).toBe(
      "Omnesis Cloud Demo App Store",
    );
  });

  it("verifies built background task identities and rejects missing or extra registrations", () => {
    const fixture = mkdtempSync(join(tmpdir(), "ios-built-identities-"));
    const base = "org.example.companion";
    const array = read("ios/Info.plist").match(
      /<key>BGTaskSchedulerPermittedIdentifiers<\/key>\s*<array>([\s\S]*?)<\/array>/,
    )?.[1];
    expect(array).toBeTruthy();
    const declared = [...array.matchAll(/<string>([^<]+)<\/string>/g)].map((match) =>
      match[1].replaceAll("$(PRODUCT_BUNDLE_IDENTIFIER)", base),
    );
    const python = process.platform === "win32" ? "python" : "python3";
    const writeFixture = (identifiers) => {
      const result = spawnSync(
        python,
        [
          "-c",
          `import json, plistlib, sys
from pathlib import Path
root, base = Path(sys.argv[1]), sys.argv[2]
def write(relative, value):
    bundle = root / relative
    bundle.mkdir(parents=True, exist_ok=True)
    (bundle / "Info.plist").write_bytes(plistlib.dumps(value))
common = {"NSLocalNetworkUsageDescription": "Connect to your gateway."}
share = {"OmnesisShareAccessGroup": f"EXAMPLETEAM.{base}.share",
    "OmnesisShareContainer": f"group.{base}.share"}
write("Omnesis.app/PlugIns/OmnesisShareExtension.appex", {**common, **share,
    "CFBundleIdentifier": f"{base}.share-extension",
    "NSExtension": {"NSExtensionPointIdentifier": "com.apple.share-services"}})
group = "EXAMPLETEAM." + base + ".notifications"
write("Omnesis.app", {**common, **share, "CFBundleIdentifier": base,
    "BGTaskSchedulerPermittedIdentifiers": json.loads(sys.argv[3]),
    "OmnesisKeychainAccessGroup": group,
    "OmnesisSafariAccessGroup": "EXAMPLETEAM." + base + ".safari",
    "OmnesisGoogleClientID": "fictional-ios.apps.googleusercontent.com",
    "CFBundleURLTypes": [{"CFBundleURLSchemes": ["omnesis", "com.googleusercontent.apps.fictional-ios"]}],
    "OmnesisCloudRelayURL": "https://relay.example.com"})
for name, suffix in [("OmnesisNotificationService", "notification-service"), ("OmnesisWidgets", "widgets"), ("OmnesisSafariExtension", "safari-extension")]:
    write("Omnesis.app/PlugIns/" + name + ".appex", {**common,
        "CFBundleIdentifier": base + "." + suffix, "OmnesisKeychainAccessGroup": group,
        "OmnesisSafariAccessGroup": "EXAMPLETEAM." + base + ".safari"})
(root / "Omnesis.app/PlugIns/OmnesisSafariExtension.appex/manifest.json").write_text("{}")
write("Omnesis.app/Watch/OmnesisWatch.app", {"CFBundleIdentifier": base + ".watchkitapp",
    "WKCompanionAppBundleIdentifier": base})
write("Omnesis.app/Watch/OmnesisWatch.app/PlugIns/OmnesisWatchWidgets.appex",
    {"CFBundleIdentifier": base + ".watchkitapp.widgets"})`,
          fixture,
          base,
          JSON.stringify(identifiers),
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
    };
    const verify = () =>
      spawnSync(python, [join(root, "ios/scripts/verify-built-identities.py"), fixture, base], {
        encoding: "utf8",
      });
    try {
      writeFixture(declared);
      const complete = verify();
      expect(complete.status, complete.stderr).toBe(0);
      expect(complete.stdout).toContain(
        `Verified processed app, extension, widget and Watch identities for ${base}`,
      );
      for (const invalid of [declared.slice(0, -1), [...declared, `${base}.unexpected`]]) {
        writeFixture(invalid);
        const rejected = verify();
        expect(rejected.status).not.toBe(0);
        expect(rejected.stderr).toContain("app background task IDs");
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("uses only Apple encryption in both calling-capable apps", () => {
    const packages = (target) =>
      spec.targets[target].dependencies.flatMap((dependency) => dependency.package ?? []);
    const sources = (target) => spec.targets[target].sources.map((source) => source.path);
    const exempt = (path) =>
      read(path).match(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<(true|false)\/>/)?.[1];
    for (const target of ["Omnesis", "OmnesisTests", "OmnesisDemo", "OmnesisDemoTests"]) {
      expect(packages(target)).not.toContain("WebRTC");
    }
    for (const target of ["Omnesis", "OmnesisDemo"]) {
      expect(sources(target)).not.toContain("Resources/ThirdParty");
    }
    expect(spec.packages.WebRTC).toBeUndefined();
    expect(exempt("ios/Info.plist")).toBe("false");
    expect(exempt("ios/Info-Demo.plist")).toBe("false");
  });

  it("registers the watch complication link scheme the watch app parses", () => {
    const swift = read("ios/Sources/Omnesis/Intents/WatchComplication.swift");
    const scheme = swift.match(/static let scheme = "([^"]+)"/)?.[1];
    expect(scheme).toBeTruthy();
    const plist = read("ios/Sources/OmnesisWatch/Info.plist");
    const schemes = plist.match(
      /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>([^<]+)<\/string>/,
    )?.[1];
    expect(schemes).toBe(scheme);
  });
});

// Exercise the production xcrun/xcodebuild command seam without owning a real
// simulator. Inventory mutations model the effects of installation and boot.
describe("hosted iOS simulator preparation", () => {
  const ios = "com.apple.CoreSimulator.SimRuntime.iOS-26-6";
  const watch = "com.apple.CoreSimulator.SimRuntime.watchOS-26-6";
  const phone = "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
  const udid = "00000000-0000-0000-0000-000000000017";
  const device = (state = "Shutdown") => ({ name: "iPhone 17", udid, isAvailable: true, state });
  const inventory = () => ({
    runtimes: [
      { identifier: ios, version: "26.6", isAvailable: true },
      { identifier: watch, version: "26.6", isAvailable: true },
    ],
    devicetypes: [{ name: "iPhone 17", identifier: phone }],
    devices: { [ios]: [device()] },
  });

  function prepare(data, override) {
    const calls = [];
    const run = (command, args, timeout) => {
      calls.push({ command, args, timeout });
      const custom = override?.(command, args, data);
      if (custom !== undefined) return custom;
      if (command === "xcodebuild") {
        const platform = args[1];
        data.runtimes.push({
          identifier: platform === "iOS" ? ios : watch,
          version: "26.6",
          isAvailable: true,
        });
        return "Downloaded";
      }
      switch (args[1]) {
        case "list":
          return JSON.stringify(data);
        case "create":
          data.devices[ios] = [{ ...device(), name: "iPhone — Omnesis CI" }];
          return udid;
        case "boot":
          data.devices[ios][0].state = "Booted";
          return "";
        case "bootstatus":
          return "";
        case "shutdown":
        case "erase":
          data.devices[ios][0].state = "Shutdown";
          return "";
        default:
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
      }
    };
    return { result: prepareIOSSimulator({ run, log: () => {} }), calls };
  }

  it("keeps minimum runtime versions aligned with the app and Watch deployment targets", () => {
    const helper = read("scripts/ci/prepare-ios-simulator.mjs");
    expect(Number(helper.match(/MIN_IOS_MAJOR = (\d+)/)[1])).toBe(
      Number(spec.options.deploymentTarget.iOS.split(".")[0]),
    );
    expect(Number(helper.match(/MIN_WATCH_MAJOR = (\d+)/)[1])).toBe(
      Number(spec.targetTemplates.WatchApp.deploymentTarget.split(".")[0]),
    );
  });

  it("boots and verifies an existing phone without downloading or creating anything", () => {
    const { result, calls } = prepare(inventory());
    expect(result).toBe(udid);
    expect(calls.map(({ args }) => args[1])).toEqual(["list", "boot", "bootstatus", "list"]);
    expect(calls.find(({ args }) => args[1] === "bootstatus").timeout).toBe(300_000);
  });

  it("allows cold CoreSimulator inventory and boot commands up to five bounded minutes", () => {
    const { calls } = prepare(inventory());
    expect(
      calls.filter(({ command }) => command === "xcrun").map(({ timeout }) => timeout),
    ).toEqual([300_000, 300_000, 300_000, 300_000]);
  });

  it("identifies the command and deadline when initial inventory times out", () => {
    const messages = [];
    const run = () => {
      throw new Error("spawnSync xcrun ETIMEDOUT");
    };
    expect(() => prepareIOSSimulator({ run, log: (message) => messages.push(message) })).toThrow(
      "xcrun simctl list --json failed (timeout limit 300s): spawnSync xcrun ETIMEDOUT",
    );
    expect(messages).toEqual(["Running xcrun simctl list --json (timeout 300s)."]);
  });

  it("waits for an already booted phone without attempting to boot it again", () => {
    const data = inventory();
    data.devices[ios] = [device("Booted")];
    expect(prepare(data).calls.map(({ args }) => args[1])).toEqual(["list", "bootstatus", "list"]);
  });

  it.each(["boot", "bootstatus"])("recovers once after a %s timeout", (operation) => {
    let attempts = 0;
    const { result, calls } = prepare(inventory(), (_, args) => {
      if (args[1] === operation && attempts++ === 0) {
        throw Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" });
      }
    });
    expect(result).toBe(udid);
    expect(attempts).toBe(2);
    expect(calls.map(({ args }) => args[1])).toEqual(
      operation === "boot"
        ? ["list", "boot", "list", "erase", "boot", "bootstatus", "list"]
        : ["list", "boot", "bootstatus", "list", "shutdown", "erase", "boot", "bootstatus", "list"],
    );
    for (const { args, timeout } of calls.filter(({ args }) => args[1] !== "list")) {
      expect(args[2]).toBe(udid);
      expect(timeout).toBe(300_000);
    }
  });

  it("shuts down a partially booted device after the boot command times out", () => {
    let attempts = 0;
    const { calls } = prepare(inventory(), (_, args, data) => {
      if (args[1] === "boot" && attempts++ === 0) {
        data.devices[ios][0].state = "Booted";
        throw Object.assign(new Error("boot timed out"), { code: "ETIMEDOUT" });
      }
    });
    expect(calls.map(({ args }) => args[1])).toEqual([
      "list",
      "boot",
      "list",
      "shutdown",
      "erase",
      "boot",
      "bootstatus",
      "list",
    ]);
  });

  it("recovers a bootstatus timeout on an already booted phone", () => {
    const data = inventory();
    data.devices[ios] = [device("Booted")];
    let attempts = 0;
    const { calls } = prepare(data, (_, args) => {
      if (args[1] === "bootstatus" && attempts++ === 0) {
        throw Object.assign(new Error("bootstatus timed out"), { code: "ETIMEDOUT" });
      }
    });
    expect(calls.map(({ args }) => args[1])).toEqual([
      "list",
      "bootstatus",
      "list",
      "shutdown",
      "erase",
      "boot",
      "bootstatus",
      "list",
    ]);
  });

  it("fails after a repeated timeout instead of retrying indefinitely", () => {
    let attempts = 0;
    expect(() =>
      prepare(inventory(), (_, args) => {
        if (args[1] === "bootstatus") {
          attempts++;
          throw Object.assign(new Error("bootstatus timed out"), { code: "ETIMEDOUT" });
        }
      }),
    ).toThrow("xcrun simctl bootstatus");
    expect(attempts).toBe(2);
  });

  it.each(["shutdown", "erase"])("stops recovery when %s fails", (operation) => {
    const commands = [];
    expect(() =>
      prepare(inventory(), (_, args) => {
        commands.push(args[1]);
        if (args[1] === "bootstatus") {
          throw Object.assign(new Error("bootstatus timed out"), { code: "ETIMEDOUT" });
        }
        if (args[1] === operation) throw new Error("Recovery failed");
      }),
    ).toThrow(`xcrun simctl ${operation} ${udid} failed`);
    expect(commands.at(-1)).toBe(operation);
    expect(commands.filter((command) => command === "boot")).toHaveLength(1);
  });

  it("does not reset a device for a non-timeout bootstatus failure", () => {
    const commands = [];
    expect(() =>
      prepare(inventory(), (_, args) => {
        commands.push(args[1]);
        if (args[1] === "bootstatus") throw new Error("Runtime is unavailable");
      }),
    ).toThrow("Runtime is unavailable");
    expect(commands).toEqual(["list", "boot", "bootstatus"]);
  });

  it("stops recovery if the selected device disappears, preserving the timeout cause", () => {
    const commands = [];
    const timeout = Object.assign(new Error("bootstatus timed out"), { code: "ETIMEDOUT" });
    let failure;
    try {
      prepare(inventory(), (_, args, data) => {
        commands.push(args[1]);
        if (args[1] === "bootstatus") {
          data.devices[ios] = [];
          throw timeout;
        }
      });
    } catch (error) {
      failure = error;
    }
    expect(failure?.message).toBe(`Simulator disappeared before recovery: ${udid}`);
    expect(failure?.cause?.cause).toBe(timeout);
    expect(commands).toEqual(["list", "boot", "bootstatus", "list"]);
  });

  it("creates a phone when the installed runtime has no registered devices", () => {
    const data = inventory();
    data.devices = {};
    const { calls } = prepare(data);
    expect(calls.find(({ args }) => args[1] === "create").args).toEqual([
      "simctl",
      "create",
      "iPhone — Omnesis CI",
      phone,
      ios,
    ]);
    expect(calls.some(({ command }) => command === "xcodebuild")).toBe(false);
  });

  it("reuses its own created phone on a later preparation call", () => {
    const data = inventory();
    data.devices = {};
    prepare(data);
    expect(prepare(data).calls.map(({ args }) => args[1])).toEqual(["list", "bootstatus", "list"]);
  });

  it.each(["iOS", "watchOS"])(
    "installs only the missing %s runtime then verifies it",
    (platform) => {
      const data = inventory();
      data.runtimes = data.runtimes.filter((item) => !item.identifier.includes(`.${platform}-`));
      const { calls } = prepare(data);
      expect(calls.filter(({ command }) => command === "xcodebuild")).toEqual([
        { command: "xcodebuild", args: ["-downloadPlatform", platform], timeout: 900_000 },
      ]);
    },
  );

  it("does not select unavailable or pre-deployment runtimes", () => {
    const data = inventory();
    data.runtimes[0].version = "16.4";
    data.runtimes[0].identifier = "com.apple.CoreSimulator.SimRuntime.iOS-16-4";
    data.runtimes.push({
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0",
      version: "27.0",
      isAvailable: false,
    });
    expect(prepare(data).calls.some(({ command }) => command === "xcodebuild")).toBe(true);
  });

  it("propagates installation failures without exporting a destination", () => {
    const data = inventory();
    data.runtimes = [];
    expect(() =>
      prepare(data, (command) => {
        if (command === "xcodebuild") throw new Error("Runtime download failed");
      }),
    ).toThrow("Runtime download failed");
  });

  it("fails loudly when runtime installation does not register an available runtime", () => {
    const data = inventory();
    data.runtimes = [];
    expect(() =>
      prepare(data, (command) =>
        command === "xcodebuild" ? "Downloaded but unusable" : undefined,
      ),
    ).toThrow("No available iOS simulator runtime after download");
  });

  it("fails rather than exporting an unavailable or unbooted destination", () => {
    const data = inventory();
    expect(() => prepare(data, (_, args) => (args[1] === "boot" ? "" : undefined))).toThrow(
      "Simulator did not become available and booted",
    );
  });

  it("propagates boot failures without running tests on another simulator", () => {
    expect(() =>
      prepare(inventory(), (_, args) => {
        if (args[1] === "boot") throw new Error("Boot failed");
      }),
    ).toThrow("Boot failed");
  });

  it("validates the created identity and chooses a runtime-compatible iPhone type", () => {
    const data = inventory();
    data.devices = {};
    const supportedPhone = "com.apple.CoreSimulator.SimDeviceType.iPhone-16";
    data.runtimes[0].supportedDeviceTypes = [{ identifier: supportedPhone }];
    data.devicetypes.push({ name: "iPhone 16", identifier: supportedPhone });
    expect(prepare(data).calls.find(({ args }) => args[1] === "create").args[3]).toBe(
      supportedPhone,
    );
    expect(() =>
      prepare(inventory(), (_, args) =>
        args[1] === "list"
          ? JSON.stringify({ ...inventory(), devices: {} })
          : args[1] === "create"
            ? "not-a-uuid"
            : undefined,
      ),
    ).toThrow("Simulator creation returned no valid UDID");
  });

  it("wires every hosted iOS lane to preparation and an exact destination", () => {
    const workflow = parse(read(".github/workflows/ios.yml"));
    for (const [job, variable] of [
      ["build-and-test", "IOS_DESTINATION"],
      ["live-gateway-e2e", "OMNESIS_E2E_DEST"],
    ]) {
      const steps = workflow.jobs[job].steps;
      const setup = steps.findIndex((step) =>
        step.run?.includes("node scripts/ci/prepare-ios-simulator.mjs"),
      );
      expect(setup).toBeGreaterThan(0);
      expect(steps[setup].run).toContain(`${variable}=platform=iOS Simulator,id=$udid`);
      expect(setup).toBeLessThan(steps.findIndex((step) => step.name?.startsWith("lane [")));
      expect(workflow.jobs[job].env?.[variable]).toBeUndefined();
    }
    // A booted phone can be missing from Xcode's destinations for a while;
    // xcodebuild then exits 70 before compiling anything.
    const build = workflow.jobs["build-and-test"].steps;
    const discover = build.findIndex((step) =>
      step.run?.includes("scripts/ci/wait-ios-destination.mjs"),
    );
    expect(discover).toBeGreaterThan(
      build.findIndex((step) => step.run?.includes("scripts/ci/resolve-ios-packages.sh")),
    );
    expect(discover).toBeLessThan(build.findIndex((step) => step.name === "lane [ios-build]"));
    expect(build[discover].run).toContain('"$IOS_DESTINATION"');
    const mobile = parse(read(".github/workflows/mobile-journeys.yml")).jobs;
    const journeys = mobile.ios.steps;
    expect(journeys.find((step) => step.name === "Prepare iPhone simulator").run).toContain(
      "OMNESIS_JOURNEY_IOS_UDID=$udid",
    );
    expect(read("scripts/run-mobile-journeys.sh")).toContain('udid="$OMNESIS_JOURNEY_IOS_UDID"');
    // The cloud pairing interaction tests need no gateway: they run in a job
    // of their own, beside the journeys, under the same conditions.
    expect(journeys.map((step) => step.name)).not.toContain(
      "lane [ios-cloud-pairing-interactions]",
    );
    const cloud = mobile["ios-cloud-pairing"];
    expect(cloud.if).toBe(mobile.ios.if);
    expect(cloud.needs).toBe(mobile.ios.needs);
    expect(cloud["runs-on"]).toBe(mobile.ios["runs-on"]);
    const steps = cloud.steps;
    const index = (name) => steps.findIndex((step) => step.name === name);
    expect(steps[index("Prepare iPhone simulator")].run).toContain("OMNESIS_IOS_UDID=$udid");
    const generate = steps[index("Generate the project and resolve its packages")];
    expect(generate.run).toContain("xcodegen generate");
    expect(generate.run).toContain("scripts/ci/resolve-ios-packages.sh OmnesisDemoUITests");
    const lane = index("lane [ios-cloud-pairing-interactions]");
    expect(lane).toBeGreaterThan(index("Generate the project and resolve its packages"));
    expect(lane).toBeGreaterThan(index("Prepare iPhone simulator"));
    const wait = steps[lane - 1];
    expect(wait.run).toContain(
      'node scripts/ci/wait-ios-destination.mjs "platform=iOS Simulator,id=$OMNESIS_IOS_UDID"',
    );
    expect(wait.run).toContain("-scheme OmnesisDemoUITests");
    expect(lane - 1).toBeGreaterThan(index("Generate the project and resolve its packages"));
    const interactions = steps[lane];
    expect(interactions.run).toContain("-scheme OmnesisDemoUITests");
    expect(interactions.run).toContain(
      "-only-testing:OmnesisDemoUITests/CloudPairingInteractionUITests",
    );
    expect(interactions.run).toContain("platform=iOS Simulator,id=$OMNESIS_IOS_UDID");
    expect(interactions.run).toContain("-disableAutomaticPackageResolution");
    expect(interactions.run).toContain("-enableCodeCoverage YES");
    expect(interactions.run).toContain("${{ runner.temp }}/cloud-pairing/cloud-pairing.xcresult");
    // The step's status is xcodebuild's, through the wrapper that retries
    // only a run that ended before any test started.
    expect(interactions.run).toMatch(
      /^\s*node scripts\/ci\/xcodebuild-ui-tests\.mjs \\\n\s*--log "\$\{\{ runner\.temp \}\}\/cloud-pairing\/cloud-pairing-xcodebuild\.log" -- \\\n\s*test \\$/m,
    );
    expect(interactions.run).not.toContain("| tee");
    const upload = steps[index("Upload cloud pairing artifacts")];
    expect(upload.if).toBe("failure() || cancelled()");
    expect(upload.with).toMatchObject({
      name: "ios-cloud-pairing",
      path: "${{ runner.temp }}/cloud-pairing/",
    });
    expect(index("Upload cloud pairing artifacts")).toBeGreaterThan(lane);
  });
});

describe("Xcode simulator destination discovery", () => {
  const udid = "00000000-0000-0000-0000-000000000017";
  const destination = `platform=iOS Simulator,id=${udid}`;
  const heading = 'Available destinations for the "Omnesis" scheme:';
  const phone = `{ platform:iOS Simulator, arch:arm64, id:${udid}, OS:26.5, name:iPhone 17 }`;
  const placeholder =
    "{ platform:iOS Simulator, id:dvtdevice-DVTiOSDeviceSimulatorPlaceholder-iphonesimulator:placeholder, name:Any iOS simulator }";

  function discovery(outputs, options = {}) {
    let elapsed = 0;
    const calls = [];
    const logs = [];
    return {
      calls,
      logs,
      elapsed: () => elapsed,
      invoke: () =>
        waitForIOSDestination({
          destination,
          timeoutMs: 5000,
          packageFlags: [
            "-clonedSourcePackagesDirPath",
            "build/packages",
            "-disableAutomaticPackageResolution",
          ],
          run: (command, args, timeout) => {
            calls.push({ command, args, timeout });
            const output = outputs[Math.min(calls.length - 1, outputs.length - 1)];
            if (output instanceof Error) throw output;
            return output;
          },
          now: () => elapsed,
          wait: (milliseconds) => {
            elapsed += milliseconds;
          },
          log: (message) => logs.push(message),
          ...options,
        }),
    };
  }

  it("waits for a concrete eligible phone after Xcode initially lists placeholders", () => {
    const check = discovery([`${heading}\n${placeholder}`, `${heading}\n${phone}`]);
    check.invoke();
    expect(check.calls).toHaveLength(2);
    expect(check.elapsed()).toBe(2000);
    expect(check.calls[0]).toEqual({
      command: "xcodebuild",
      args: [
        "-project",
        "Omnesis.xcodeproj",
        "-scheme",
        "Omnesis",
        "-showdestinations",
        "-clonedSourcePackagesDirPath",
        "build/packages",
        "-disableAutomaticPackageResolution",
      ],
      timeout: 5000,
    });
    expect(check.calls[1].timeout).toBe(3000);
  });

  it("asks for the caller's project and scheme in place of the app's", () => {
    const queries = [];
    waitForIOSDestination({
      destination,
      packageFlags: ["-project", "ios/Omnesis.xcodeproj", "-scheme", "OmnesisDemoUITests"],
      run: (_command, args) => {
        queries.push(args);
        return `${heading}\n${phone}`;
      },
      log: () => {},
    });
    expect(queries).toEqual([
      ["-showdestinations", "-project", "ios/Omnesis.xcodeproj", "-scheme", "OmnesisDemoUITests"],
    ]);
  });

  it("bounds absent destinations by wall time and preserves the final inventory", () => {
    const inventory = `${heading}\n${placeholder}`;
    const check = discovery([inventory]);
    expect(check.invoke).toThrow("within 5s");
    expect(check.elapsed()).toBe(5000);
    expect(check.calls.map((call) => call.timeout)).toEqual([5000, 3000, 1000]);
    expect(check.logs.at(-1)).toContain(inventory);
  });

  it("retains the actual inventory when an unexpected row cannot be parsed", () => {
    const inventory = `${heading}\n{ invalid field }`;
    const check = discovery([inventory]);
    expect(check.invoke).toThrow("did not discover eligible destination");
    expect(check.logs.at(-1)).toContain(inventory);
    expect(check.logs.at(-1)).toContain("Invalid iOS destination field");
  });

  it("does not accept the selected UDID from ineligible destinations", () => {
    const check = discovery([
      `${heading}\n${placeholder}\nIneligible destinations for the "Omnesis" scheme:\n${phone}`,
    ]);
    expect(check.invoke).toThrow("did not discover eligible destination");
  });

  it("reads Xcode 27.1's compatible and incompatible destination headings", () => {
    const compatible = 'Destinations compatible with the "Omnesis" scheme:';
    const incompatible = 'Destinations incompatible with the "Omnesis" scheme:';
    discovery([`${compatible}\n${placeholder}\n${phone}\n\n${incompatible}`]).invoke();
    const check = discovery([`${compatible}\n${placeholder}\n${incompatible}\n${phone}`]);
    expect(check.invoke).toThrow("did not discover eligible destination");
  });

  it("honors explicit name, OS and architecture selectors", () => {
    const check = discovery(
      [
        `${heading}\n${phone.replace("26.5", "26.4")}`,
        `${heading}\n${phone.replace("arm64", "x86_64")}`,
        `${heading}\n${phone}`,
      ],
      { destination: "platform=iOS Simulator,name=iPhone 17,OS=26.5,arch=arm64" },
    );
    check.invoke();
    expect(check.calls).toHaveLength(3);
  });

  it("allows a cold Xcode query longer than thirty seconds within the overall budget", () => {
    let elapsed = 0;
    const check = discovery([], {
      now: () => elapsed,
      timeoutMs: 90000,
      run: (_command, _args, timeout) => {
        elapsed += 45000;
        if (timeout < 45000) throw new Error("cold Xcode query timed out");
        return `${heading}\n${phone}`;
      },
      wait: (milliseconds) => {
        elapsed += milliseconds;
      },
    });
    check.invoke();
    expect(elapsed).toBe(45000);
  });

  it("kills a hung discovery probe and tries again within the default budget", () => {
    let elapsed = 0;
    const timeouts = [];
    waitForIOSDestination({
      destination: "platform=iOS Simulator,id=00000000-0000-0000-0000-000000000000",
      now: () => elapsed,
      wait: () => {},
      log: () => {},
      run: (_command, _args, timeout) => {
        timeouts.push(timeout);
        if (timeouts.length === 1) {
          elapsed += timeout;
          throw new Error("spawnSync xcodebuild ETIMEDOUT");
        }
        elapsed += 160_000;
        return [
          "Available destinations for the scheme:",
          "{ platform:iOS Simulator, id:00000000-0000-0000-0000-000000000000, OS:26.0, name:iPhone 17 }",
        ].join("\n");
      },
    });
    expect(timeouts).toEqual([300_000, 300_000]);
    expect(elapsed).toBe(460_000);
  });

  it("bounds a slow discovery probe by the remaining wall budget and includes diagnostics", () => {
    let elapsed = 0;
    const check = discovery([], {
      timeoutMs: 35000,
      now: () => elapsed,
      wait: (milliseconds) => {
        elapsed += milliseconds;
      },
      run: (_command, _args, timeout) => {
        expect(timeout).toBe(35000);
        elapsed += timeout;
        const error = new Error("discovery probe timed out");
        error.stderr = "CoreSimulator discovery unavailable";
        throw error;
      },
    });
    expect(check.invoke).toThrow("within 35s");
    expect(elapsed).toBe(35000);
    expect(check.logs.at(-1)).toContain("CoreSimulator discovery unavailable");
  });
});

it.skipIf(process.platform === "win32")(
  "reads eligible Xcode destinations emitted on stderr by a successful command",
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "ios-destination-output-"));
    try {
      const command = join(fixture, "xcodebuild");
      const udid = "00000000-0000-0000-0000-000000000017";
      writeFileSync(
        command,
        `#!/usr/bin/env bash\ncat >&2 <<'DESTINATIONS'\nAvailable destinations for the "Omnesis" scheme:\n{ platform:macOS, arch:arm64, variant:Designed for [iPad,iPhone], id:mac, name:local }\n{ platform:iOS Simulator, id:${udid}, OS:26.5, name:iPhone 17 }\nDESTINATIONS\n`,
      );
      chmodSync(command, 0o755);
      const result = spawnSync(
        process.execPath,
        [join(root, "scripts/ci/wait-ios-destination.mjs"), `platform=iOS Simulator,id=${udid}`],
        {
          env: { ...process.env, PATH: `${fixture}:${process.env.PATH}` },
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("Xcode destination ready");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);

describe("latest iOS destination discovery", () => {
  const udid = "00000000-0000-0000-0000-000000000017";
  const heading = 'Available destinations for the "Omnesis" scheme:';
  const row = (version) =>
    `${heading}\n{ platform:iOS Simulator, id:${udid}, OS:${version}, name:iPhone 17 }`;
  const runtime = (version, isAvailable = true) => ({
    identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version.replaceAll(".", "-")}`,
    version,
    isAvailable,
  });

  it("waits for the latest installed runtime even when an older phone is already visible", () => {
    let elapsed = 0;
    let probes = 0;
    const logs = [];
    waitForIOSDestination({
      destination: "platform=iOS Simulator,name=iPhone 17,OS=latest",
      now: () => elapsed,
      wait: (milliseconds) => {
        elapsed += milliseconds;
      },
      log: (message) => logs.push(message),
      run: (command, args) => {
        if (command === "xcrun") {
          expect(args).toEqual(["simctl", "list", "runtimes", "--json"]);
          return JSON.stringify({
            runtimes: [runtime("26.4"), runtime("26.5.0"), runtime("27.0", false)],
          });
        }
        probes += 1;
        return row(probes === 1 ? "26.4" : "26.5");
      },
    });
    expect(probes).toBe(2);
    expect(elapsed).toBe(2000);
    expect(logs[0]).toContain("26.5.0");
  });

  it("fails when latest has no available installed iOS runtime", () => {
    expect(() =>
      waitForIOSDestination({
        destination: "platform=iOS Simulator,name=iPhone 17,OS=latest",
        run: () => JSON.stringify({ runtimes: [runtime("27.0", false)] }),
        log: () => {},
      }),
    ).toThrow("No available iOS runtime");
  });
});

// Run the actual wrapper without Xcode or a gateway. Child stubs record the
// order of each step, so startup and test-run failures show what ran and what
// was cleaned up.
// These wrappers run the macOS Xcode/iOS lane; identity and planning checks above remain portable.
describe.skipIf(process.platform === "win32")("iOS live gateway wrapper", () => {
  const LOST =
    "xcodebuild: error: Unable to find a device matching the provided destination specifier:";

  /**
   * `xcodebuild` lists one outcome per `xcodebuild test` call: `lost` refuses
   * the destination as Xcode does (exit 70, result bundle already created),
   * `failed` is a test failure (exit 65) and `passed` succeeds. Without it the
   * gateway fails to start. `discoveryFailsAt` makes that readiness wait fail.
   */
  function runWrapper({
    destination,
    simulatorFails = false,
    discoveryFailsAt,
    xcodebuild,
    screens = 0,
    share = 0,
  } = {}) {
    const fixture = mkdtempSync(join(tmpdir(), "ios-e2e-startup-"));
    try {
      const scripts = join(fixture, "scripts");
      const bin = join(fixture, "bin");
      const config = join(fixture, "config");
      const calls = join(fixture, "calls");
      mkdirSync(scripts);
      mkdirSync(join(scripts, "ci"));
      mkdirSync(join(fixture, "ios"));
      mkdirSync(bin);
      copyFileSync(join(root, "scripts/run-ios-e2e.sh"), join(scripts, "run-ios-e2e.sh"));
      function executable(path, source) {
        writeFileSync(path, `#!/usr/bin/env bash\nset -eu\n${source}`);
        chmodSync(path, 0o755);
      }
      executable(
        join(bin, "node"),
        `
        if [[ "$1" == */wait-ios-destination.mjs ]]; then
          echo "discover:$2" >> "$TEST_CALLS"
          if [[ "$(grep -c '^discover:' "$TEST_CALLS")" == "\${TEST_DISCOVERY_FAILS_AT:-}" ]]; then
            exit 71
          fi
          exit 0
        fi
        if [[ "$1" == */verify-ios-e2e-results.mjs ]]; then
          echo "verify" >> "$TEST_CALLS"
          exit 0
        fi
        if [[ "$1" == */native-e2e-pair.mjs ]]; then
          echo "pair:$5:$7" >> "$TEST_CALLS"
          exit 0
        fi
        if [[ "$1" == */xcodebuild-ui-tests.mjs ]]; then
          if [[ "$*" == *" -scheme ShareSender "* ]]; then
            [[ "$*" == *" -- test-without-building "* ]]
            [[ "$*" == *"-only-testing:ShareJourneyTests/ShareJourneyTests"* ]]
          fi
          while [[ "$1" != -scheme ]]; do shift; done
          echo "screens:$2" >> "$TEST_CALLS"
          if [[ "$2" == ShareSender ]]; then exit "\${TEST_SHARE_STATUS:-0}"; fi
          exit "\${TEST_SCREENS_STATUS:-0}"
        fi
        echo "prepare:$*" >> "$TEST_CALLS"
        ${simulatorFails ? "exit 70" : 'echo "00000000-0000-0000-0000-000000000017"'}
      `,
      );
      executable(
        join(bin, "sqlite3"),
        `
        [[ "$1" == /simulator/Library/TCC/TCC.db && "$2" == *"client = 'dev.omnesis.sharefixture'" ]]
        echo "full-access" >> "$TEST_CALLS"
      `,
      );
      executable(join(bin, "xcodegen"), 'echo "project" >> "$TEST_CALLS"');
      executable(join(scripts, "ci/resolve-ios-packages.sh"), 'echo "packages" >> "$TEST_CALLS"');
      executable(
        join(scripts, "ci/native-live-fixture.sh"),
        `
        echo "fixture:$1" >> "$TEST_CALLS"
        if [[ "$1" == start ]]; then
          mkdir -p "$OMNESIS_CONFIG_DIR-fixture"
          : > "$OMNESIS_CONFIG_DIR-fixture/fixture.env"
          echo "$OMNESIS_CONFIG_DIR-fixture"
        fi
      `,
      );
      executable(
        join(scripts, "synth-gateway.sh"),
        `
        echo "$1:$OMNESIS_SYNTH_READY_TIMEOUT" >> "$TEST_CALLS"
        if [[ "$1" == start ]]; then
          echo "\${OMNESIS_E2E_DISABLE_ICON_FETCH:-}:\${OMNESIS_E2E_DISABLE_RELEASE_CHECK:-}" > "$TEST_CALLS.network"
          mkdir -p "$OMNESIS_CONFIG_DIR/logs"
          echo "synthetic startup diagnostic" > "$OMNESIS_CONFIG_DIR/logs/gateway.stdout.log"
          if [[ -n "\${TEST_XCODEBUILD:-}" ]]; then
            echo "synthetic-token" > "$OMNESIS_CONFIG_DIR/token"
            exit 0
          fi
          echo "SYNTH_GATEWAY_NOT_READY" >&2
          exit 23
        fi
      `,
      );
      executable(join(bin, "openssl"), "echo 'sha256 Fingerprint=AB:CD:12'");
      executable(
        join(bin, "curl"),
        `
        if [[ "$*" == *"/admin/lab/watches"* && "$*" == *'{"enabled":false}'* ]]; then
          echo "watches:off" >> "$TEST_CALLS"
        elif [[ "$*" == *"/notes/history"* ]]; then
          echo "history" >> "$TEST_CALLS"
        fi
        echo '{"items":[{"id":"person"}]}'
      `,
      );
      executable(
        join(bin, "xcodebuild"),
        `
        if [[ "$*" == *" -scheme ShareSender "* ]]; then
          if [[ "$1" == build-for-testing ]]; then
            echo "sender:build" >> "$TEST_CALLS"
            exit 0
          fi
          exit 1
        fi
        [[ "$1" == test ]]
        [[ "$*" == *"OMNESIS_BUNDLE_ID=dev.omnesis.sharefixture"* ]]
        [[ "$*" == *"OMNESIS_APP_DISPLAY_NAME=NotesQA OMNESIS_SHARE_DISPLAY_NAME=NotesQA"* ]]
        while [[ "$1" != -resultBundlePath ]]; do shift; done
        bundle="$2"
        attempt="$(( $(grep -c '^test:' "$TEST_CALLS" || true) + 1 ))"
        outcome="$(cut -d, -f"$attempt" <<<"$TEST_XCODEBUILD")"
        echo "test:$outcome" >> "$TEST_CALLS"
        if [[ -e "$bundle" ]]; then
          echo "xcodebuild: error: Existing file at -resultBundlePath" >&2
          exit 64
        fi
        mkdir "$bundle"
        case "$outcome" in
          lost)
            echo "${LOST}" >&2
            echo '  Available destinations for the "Omnesis" scheme:' >&2
            exit 70 ;;
          failed)
            echo "** TEST FAILED **"
            exit 65 ;;
          passed)
            echo "** TEST SUCCEEDED **" ;;
        esac
      `,
      );
      executable(
        join(bin, "xcrun"),
        `
        if [[ "$1 $2" == "simctl bootstatus" ]]; then exit 0; fi
        if [[ "$1 $2" == "simctl privacy" ]]; then
          echo "$4-$5:$3:$6" >> "$TEST_CALLS"
          exit 0
        fi
        if [[ "$1 $2" == "simctl getenv" ]]; then echo "/simulator"; exit 0; fi
        if [[ "$1 $2" == "simctl spawn" ]]; then
          if [[ "$*" == *"category == \\"share\\""* ]]; then
            echo "share-log:$3" >> "$TEST_CALLS"
          elif [[ "$*" == *"category BEGINSWITH \\"signin\\""* ]]; then
            echo "sign-in-log:$3" >> "$TEST_CALLS"
          else
            exit 1
          fi
          exit 0
        fi
        [[ "$1 $2" == "xcresulttool get" ]]
        echo "results" >> "$TEST_CALLS"
        echo '{"testNodes":[]}'
      `,
      );
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OMNESIS_CONFIG_DIR: config,
        OMNESIS_SYNTH_READY_TIMEOUT: "300",
        TEST_CALLS: calls,
        TEST_SCREENS_STATUS: String(screens),
        TEST_SHARE_STATUS: String(share),
      };
      delete env.OMNESIS_E2E_DEST;
      delete env.OMNESIS_E2E_DISABLE_ICON_FETCH;
      delete env.OMNESIS_E2E_DISABLE_RELEASE_CHECK;
      delete env.TEST_XCODEBUILD;
      delete env.TEST_DISCOVERY_FAILS_AT;
      if (destination) env.OMNESIS_E2E_DEST = destination;
      if (xcodebuild) env.TEST_XCODEBUILD = xcodebuild.join(",");
      if (discoveryFailsAt) env.TEST_DISCOVERY_FAILS_AT = String(discoveryFailsAt);
      const result = spawnSync("bash", [join(scripts, "run-ios-e2e.sh")], {
        env,
        encoding: "utf8",
        timeout: 10_000,
      });
      const started = !simulatorFails && discoveryFailsAt !== 1;
      return {
        ...result,
        calls: readFileSync(calls, "utf8").trim().split("\n"),
        gatewayNetworkFlags: started ? readFileSync(`${calls}.network`, "utf8") : undefined,
        log: started ? readFileSync(join(config, "logs/gateway.stdout.log"), "utf8") : undefined,
      };
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }

  it("resolves an available iPhone before startup and cleans up failed startup", () => {
    const result = runWrapper();
    expect(result.status).toBe(1);
    expect(result.calls[0]).toMatch(/prepare:.*scripts\/ci\/prepare-ios-simulator.mjs$/);
    expect(result.calls.slice(1)).toEqual([
      "project",
      "packages",
      "discover:platform=iOS Simulator,id=00000000-0000-0000-0000-000000000017",
      "fixture:start",
      "start:300",
      "stop:300",
      "fixture:stop",
    ]);
    expect(result.stderr).toContain("SYNTH_GATEWAY_NOT_READY");
    expect(result.stderr).toContain("synthetic startup diagnostic");
    expect(result.log).toBe("synthetic startup diagnostic\n");
  });

  it("boots a gateway that fetches no hosted icons and checks no releases", () => {
    expect(runWrapper().gatewayNetworkFlags).toBe("1:1\n");
  });

  it("honors a destination already prepared by CI", () => {
    const result = runWrapper({
      destination: "platform=iOS Simulator,id=00000000-0000-0000-0000-000000000018",
    });
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([
      "project",
      "packages",
      "discover:platform=iOS Simulator,id=00000000-0000-0000-0000-000000000018",
      "fixture:start",
      "start:300",
      "stop:300",
      "fixture:stop",
    ]);
  });

  it("does not spawn a gateway when simulator preparation fails", () => {
    const result = runWrapper({ simulatorFails: true });
    expect(result.status).toBe(70);
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toMatch(/^prepare:/);
  });

  it("does not spawn a gateway when Xcode cannot discover the prepared phone", () => {
    const result = runWrapper({ discoveryFailsAt: 1 });
    expect(result.status).toBe(71);
    expect(result.calls.map((call) => call.split(":")[0])).toEqual([
      "prepare",
      "project",
      "packages",
      "discover",
    ]);
  });

  const discovered = "discover:platform=iOS Simulator,id=00000000-0000-0000-0000-000000000017";
  const beforeTests = [
    expect.stringMatching(/^prepare:/),
    "project",
    "packages",
    discovered,
    "fixture:start",
    "start:300",
    "grant-photos:00000000-0000-0000-0000-000000000017:dev.omnesis.sharefixture",
    "full-access",
    // The live tests use a genuinely paired owner phone, which pins the certificate.
    "pair:ios:abcd12",
    "fixture:seed",
  ];

  it("runs the live tests once and verifies their results", () => {
    const result = runWrapper({ xcodebuild: ["passed"] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      ...beforeTests,
      "test:passed",
      "results",
      "verify",
      "stop-collector:300",
      "watches:off",
      "sender:build",
      "history",
      "screens:ShareSender",
      "share-log:00000000-0000-0000-0000-000000000017",
      "results",
      "verify",
      "screens:OmnesisLiveUITests",
      "sign-in-log:00000000-0000-0000-0000-000000000017",
      "results",
      "verify",
      "stop:300",
      "fixture:stop",
    ]);
    expect(result.stdout).toContain("** TEST SUCCEEDED **");
  });

  it("waits again and retries once when Xcode loses the destination before building", () => {
    const result = runWrapper({ xcodebuild: ["lost", "passed"] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      ...beforeTests,
      "test:lost",
      discovered,
      "test:passed",
      "results",
      "verify",
      "stop-collector:300",
      "watches:off",
      "sender:build",
      "history",
      "screens:ShareSender",
      "share-log:00000000-0000-0000-0000-000000000017",
      "results",
      "verify",
      "screens:OmnesisLiveUITests",
      "sign-in-log:00000000-0000-0000-0000-000000000017",
      "results",
      "verify",
      "stop:300",
      "fixture:stop",
    ]);
    expect(result.stdout).toContain("Unable to find a device matching");
    expect(result.stderr).toContain("retrying once");
  });

  it("fails when Xcode loses the destination a second time", () => {
    const result = runWrapper({ xcodebuild: ["lost", "lost", "passed"] });
    expect(result.status).toBe(70);
    expect(result.calls).toEqual([
      ...beforeTests,
      "test:lost",
      discovered,
      "test:lost",
      "stop:300",
      "fixture:stop",
    ]);
  });

  it("does not retry a test failure", () => {
    const result = runWrapper({ xcodebuild: ["failed", "passed"] });
    expect(result.status).toBe(65);
    expect(result.calls).toEqual([...beforeTests, "test:failed", "stop:300", "fixture:stop"]);
  });

  it("prints the share extension's log and fails when the share journey fails", () => {
    const result = runWrapper({ xcodebuild: ["passed"], share: 65 });
    expect(result.status).toBe(65);
    expect(result.calls.slice(-4)).toEqual([
      "screens:ShareSender",
      "share-log:00000000-0000-0000-0000-000000000017",
      "stop:300",
      "fixture:stop",
    ]);
  });

  it("saves the sign-in log and fails when the app's screens fail", () => {
    const result = runWrapper({ xcodebuild: ["passed"], screens: 65 });
    expect(result.status).toBe(65);
    expect(result.calls.slice(-4)).toEqual([
      "screens:OmnesisLiveUITests",
      "sign-in-log:00000000-0000-0000-0000-000000000017",
      "stop:300",
      "fixture:stop",
    ]);
  });

  it("fails without a second test run when the destination does not come back", () => {
    const result = runWrapper({ xcodebuild: ["lost", "passed"], discoveryFailsAt: 2 });
    expect(result.status).toBe(71);
    expect(result.calls).toEqual([
      ...beforeTests,
      "test:lost",
      discovered,
      "stop:300",
      "fixture:stop",
    ]);
  });

  it("allows a cold macOS boot and uploads only failure logs after the live lane", () => {
    const job = parse(read(".github/workflows/ios.yml")).jobs["live-gateway-e2e"];
    expect(job.env.OMNESIS_SYNTH_READY_TIMEOUT).toBe("300");
    const upload = job.steps.find((step) => step.name === "Upload live gateway failure logs");
    expect(job.steps.indexOf(upload)).toBeGreaterThan(
      job.steps.findIndex((step) => step.name === "lane [ios-live-e2e]"),
    );
    expect(upload.if).toBe("failure() || cancelled()");
    expect(upload["continue-on-error"]).toBe(true);
    expect(upload.with.path).toBe("${{ env.OMNESIS_CONFIG_DIR }}/logs/*.log");
    expect(upload.with["retention-days"]).toBe(7);
  });
});

/** Run the real wrapper through fixture setup, stopping at the mocked Xcode launch. */
function bootstrap(failedFeature = "") {
  const fixture = mkdtempSync(join(tmpdir(), "ios-lab-fixture-"));
  try {
    const scripts = join(fixture, "scripts");
    const bin = join(fixture, "bin");
    const calls = join(fixture, "calls");
    const handoff = join(fixture, "simulator-handoff.json");
    mkdirSync(join(scripts, "ci"), { recursive: true });
    mkdirSync(join(fixture, "ios"));
    mkdirSync(bin);
    const wrapper = readFileSync(join(root, "scripts/run-ios-e2e.sh"), "utf8");
    // Relocate the simulator's fixed handoff only in this stubbed copy, so
    // parallel tests cannot touch a real native lane's /tmp configuration.
    const fixedHandoff = "CONFIG_FILE=/tmp/omnesis-ios-e2e-config.json";
    if (!wrapper.includes(fixedHandoff)) throw new Error("Update the fixture handoff isolation");
    writeFileSync(
      join(scripts, "run-ios-e2e.sh"),
      wrapper.replace(fixedHandoff, 'CONFIG_FILE="$TEST_HANDOFF"'),
    );
    function executable(path, source) {
      writeFileSync(path, `#!/usr/bin/env bash\nset -eu\n${source}`);
      chmodSync(path, 0o755);
    }
    executable(
      join(bin, "node"),
      'if [[ "$1" == */native-e2e-pair.mjs ]]; then echo "pair" >> "$TEST_CALLS"; else echo "discovery" >> "$TEST_CALLS"; fi',
    );
    executable(join(bin, "xcodegen"), 'echo "project" >> "$TEST_CALLS"');
    executable(join(scripts, "ci/resolve-ios-packages.sh"), 'echo "packages" >> "$TEST_CALLS"');
    executable(
      join(scripts, "ci/native-live-fixture.sh"),
      `
      echo "fixture:$1" >> "$TEST_CALLS"
      if [[ "$1" == start ]]; then
        mkdir -p "$OMNESIS_CONFIG_DIR-fixture"
        : > "$OMNESIS_CONFIG_DIR-fixture/fixture.env"
        echo "$OMNESIS_CONFIG_DIR-fixture"
      fi
    `,
    );
    executable(
      join(scripts, "synth-gateway.sh"),
      `
      if [[ "$1" == start ]]; then
        echo "start:experimental=$OMNESIS_EXPERIMENTAL" >> "$TEST_CALLS"
        mkdir -p "$OMNESIS_CONFIG_DIR/logs" "$OMNESIS_CONFIG_DIR/tls"
        echo fixture-token > "$OMNESIS_CONFIG_DIR/token"
        echo fixture-certificate > "$OMNESIS_CONFIG_DIR/tls/cert.pem"
      else
        echo stop >> "$TEST_CALLS"
      fi
    `,
    );
    executable(
      join(bin, "curl"),
      `
      route=""
      for argument in "$@"; do
        if [[ "$argument" == https://localhost:17601/* ]]; then route="$argument"; fi
      done
      if [[ "$route" == */admin/lab/* ]]; then
        feature="\${route##*/}"
        [[ "$*" == *"--cacert $OMNESIS_CONFIG_DIR/tls/cert.pem"* ]]
        [[ "$*" == *"Authorization: Bearer fixture-token"* ]]
        [[ "$*" == *'-X PUT --data {"enabled":true}'* ]]
        echo "lab:$feature" >> "$TEST_CALLS"
        if [[ "$feature" == "$TEST_FAILED_FEATURE" ]]; then exit 22; fi
        echo '{}'
      elif [[ "$route" == */people/search* ]]; then
        echo people >> "$TEST_CALLS"
        echo '{"items":[{"id":"person_example"}]}'
      else
        echo unexpected-route >&2
        exit 77
      fi
    `,
    );
    executable(
      join(bin, "xcrun"),
      'if [[ "$2" == privacy ]]; then echo "$4-$5:$3:$6" >> "$TEST_CALLS"; fi',
    );
    executable(join(bin, "sqlite3"), "exit 0");
    executable(join(bin, "openssl"), "echo 'sha256 Fingerprint=AB:CD:12'");
    executable(join(bin, "xcodebuild"), 'echo xcodebuild >> "$TEST_CALLS"; exit 59');
    const result = spawnSync("bash", [join(scripts, "run-ios-e2e.sh")], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OMNESIS_CONFIG_DIR: join(fixture, "config"),
        OMNESIS_GATEWAY_PORT: "17601",
        OMNESIS_E2E_DEST: "platform=iOS Simulator,name=Fixture phone",
        OMNESIS_EXPERIMENTAL: "0",
        TEST_CALLS: calls,
        TEST_HANDOFF: handoff,
        TEST_FAILED_FEATURE: failedFeature,
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n") };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "win32")("iOS live gateway Lab fixture", () => {
  it("opts into Tasks and Watches before launching native tests, keeping Brain off", () => {
    const result = bootstrap();
    expect(result.status, result.stderr).toBe(59);
    expect(result.calls).toEqual([
      "project",
      "packages",
      "discovery",
      "fixture:start",
      "start:experimental=1",
      "lab:tasks",
      "lab:watches",
      "people",
      "grant-photos:Fixture phone:dev.omnesis.sharefixture",
      "pair",
      "fixture:seed",
      "xcodebuild",
      "stop",
      "fixture:stop",
    ]);
  });

  it.each(["tasks", "watches"])(
    "fails before Xcode and cleans up when %s opt-in fails",
    (feature) => {
      const result = bootstrap(feature);
      expect(result.status, result.stderr).toBe(22);
      expect(result.calls).toContain(`lab:${feature}`);
      expect(result.calls).not.toContain("xcodebuild");
      expect(result.calls.slice(-2)).toEqual(["stop", "fixture:stop"]);
    },
  );
});

const processedIdentityBase = "com.example.myomnesis";
const processedIdentityFixture = `
import plistlib, sys
from pathlib import Path
products, source, base, change = sys.argv[1:]
with Path(source).open("rb") as stream:
    identifiers = plistlib.load(stream)["BGTaskSchedulerPermittedIdentifiers"]
identifiers = [value.replace("$(PRODUCT_BUNDLE_IDENTIFIER)", base) for value in identifiers]
if change == "missing":
    identifiers.pop()
elif change == "extra":
    identifiers.append(f"{base}.unexpected")

def write(relative, info):
    bundle = Path(products) / "Omnesis.app" / relative
    bundle.mkdir(parents=True, exist_ok=True)
    with (bundle / "Info.plist").open("wb") as stream:
        plistlib.dump(info, stream)

group = f"EXAMPLETEAM.{base}.notifications"
share = {"OmnesisShareAccessGroup": f"EXAMPLETEAM.{base}.share",
    "OmnesisShareContainer": f"group.{base}.share"}
write("PlugIns/OmnesisShareExtension.appex", {**share,
    "CFBundleIdentifier": f"{base}.share-extension",
    "NSLocalNetworkUsageDescription": "Connect to a fictional gateway.",
    "NSExtension": {"NSExtensionPointIdentifier": "com.apple.share-services"}})
write("", {**share,
    "CFBundleIdentifier": base,
    "BGTaskSchedulerPermittedIdentifiers": identifiers,
    "OmnesisKeychainAccessGroup": group,
    "NSLocalNetworkUsageDescription": "Connect to a fictional gateway.",
    "OmnesisGoogleClientID": "fixture.apps.googleusercontent.com",
    "CFBundleURLTypes": [{"CFBundleURLSchemes": ["omnesis", "com.googleusercontent.apps.fixture"]}],
    "OmnesisCloudRelayURL": "https://relay.example.com",
    "OmnesisSafariAccessGroup": f"EXAMPLETEAM.{base}.safari",
})
for name, suffix in [("OmnesisNotificationService", "notification-service"), ("OmnesisWidgets", "widgets")]:
    write(f"PlugIns/{name}.appex", {
        "CFBundleIdentifier": f"{base}.{suffix}",
        "OmnesisKeychainAccessGroup": group,
        "NSLocalNetworkUsageDescription": "Connect to a fictional gateway.",
    })
write("PlugIns/OmnesisSafariExtension.appex", {
    "CFBundleIdentifier": f"{base}.safari-extension",
    "OmnesisSafariAccessGroup": f"EXAMPLETEAM.{base}.safari",
    "NSLocalNetworkUsageDescription": "Connect to a fictional gateway.",
})
(Path(products) / "Omnesis.app/PlugIns/OmnesisSafariExtension.appex/manifest.json").write_text("{}")
write("Watch/OmnesisWatch.app", {
    "CFBundleIdentifier": f"{base}.watchkitapp", "WKCompanionAppBundleIdentifier": base,
})
write("Watch/OmnesisWatch.app/PlugIns/OmnesisWatchWidgets.appex", {
    "CFBundleIdentifier": f"{base}.watchkitapp.widgets",
})
`;

describe.skipIf(process.platform === "win32")("processed iOS background-task identities", () => {
  for (const source of ["Info.plist", "Info-Demo.plist"]) {
    it.each(["unchanged", "missing", "extra"])(`${source}: %s task identifiers`, (change) => {
      const products = mkdtempSync(join(tmpdir(), "omnesis-built-identities-"));
      try {
        const setup = spawnSync(
          "python3",
          [
            "-c",
            processedIdentityFixture,
            products,
            join(root, "ios", source),
            processedIdentityBase,
            change,
          ],
          { encoding: "utf8", timeout: 5000 },
        );
        expect(setup.status, setup.stderr).toBe(0);
        const checked = spawnSync(
          "python3",
          [join(root, "ios/scripts/verify-built-identities.py"), products, processedIdentityBase],
          { encoding: "utf8", timeout: 5000 },
        );
        if (change === "unchanged") {
          expect(checked.status, checked.stderr).toBe(0);
          expect(checked.stdout).toContain(
            `Verified processed app, extension, widget and Watch identities for ${processedIdentityBase}`,
          );
        } else {
          expect(checked.status).toBe(1);
          expect(checked.stderr).toContain("app background task IDs: expected");
        }
      } finally {
        rmSync(products, { recursive: true, force: true });
      }
    });
  }
});
