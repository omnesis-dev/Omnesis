// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readJson = (path) => JSON.parse(readFileSync(join(repoRoot, path), "utf8"));

describe("Claude plugin release", () => {
  test("stays in lockstep with the Omnesis product version", () => {
    const cli = readJson("packages/cli/package.json");
    for (const path of [
      "plugins/omnesis-claude/.claude-plugin/plugin.json",
      "plugins/omnesis-watches/.claude-plugin/plugin.json",
    ]) {
      expect(readJson(path).version).toBe(cli.version);
    }
  });

  test("provides one native HTTP MCP server for both grant capabilities", () => {
    const marketplace = readJson(".claude-plugin/marketplace.json");
    const manifest = readJson("plugins/omnesis-claude/.claude-plugin/plugin.json");
    const mcp = readJson("plugins/omnesis-claude/.mcp.json");

    expect(marketplace.plugins).toHaveLength(2);
    expect(marketplace.plugins[0]).toMatchObject({
      name: "omnesis",
      source: "./plugins/omnesis-claude",
    });
    const pluginRoot = join(repoRoot, marketplace.plugins[0].source);
    expect(statSync(pluginRoot).isDirectory()).toBe(true);
    expect(statSync(join(pluginRoot, ".claude-plugin", "plugin.json")).isFile()).toBe(true);
    // The host loads `.mcp.json` and `skills/` from the plugin root by
    // default; naming them again in the manifest only loads them twice.
    expect(manifest.name).toBe("omnesis");
    expect(manifest).not.toHaveProperty("mcpServers");
    expect(manifest).not.toHaveProperty("skills");
    expect(statSync(join(pluginRoot, ".mcp.json")).isFile()).toBe(true);
    expect(statSync(join(pluginRoot, "skills")).isDirectory()).toBe(true);
    expect(manifest.userConfig).toEqual({
      omnesis_mcp_url: {
        type: "string",
        title: "MCP URL",
        description: expect.stringMatching(/HTTPS URL.*\/mcp/u),
        required: true,
      },
    });
    expect(mcp).toEqual({
      mcpServers: {
        omnesis: {
          type: "http",
          url: "${user_config.omnesis_mcp_url}",
        },
      },
    });
    const references = [
      ...JSON.stringify(mcp).matchAll(/\$\{user_config\.([A-Za-z_][A-Za-z0-9_]*)\}/gu),
    ].map((match) => match[1]);
    const requiredConfig = Object.entries(manifest.userConfig)
      .filter(([, definition]) => definition.required === true)
      .map(([name]) => name);
    expect([...new Set(references)].sort()).toEqual(requiredConfig.sort());
    const configuredUrl = "https://gateway.example.org/mcp";
    const resolved = JSON.parse(
      JSON.stringify(mcp).replace("${user_config.omnesis_mcp_url}", configuredUrl),
    );
    expect(resolved.mcpServers).toEqual({
      omnesis: { type: "http", url: configuredUrl },
    });
  });

  test("offers the watches plugin apart, on the omnesis plugin's server", () => {
    const marketplace = readJson(".claude-plugin/marketplace.json");
    const omnesis = readJson("plugins/omnesis-claude/.claude-plugin/plugin.json");
    const manifest = readJson("plugins/omnesis-watches/.claude-plugin/plugin.json");

    expect(marketplace.plugins[1]).toMatchObject({
      name: "omnesis-watches",
      source: "./plugins/omnesis-watches",
      description: expect.stringMatching(/experimental/iu),
    });
    expect(manifest.name).toBe("omnesis-watches");
    expect(manifest.dependencies).toEqual(["omnesis"]);
    for (const field of ["author", "repository", "license", "privacyPolicyUrl", "supportUrl"]) {
      expect(manifest[field]).toEqual(omnesis[field]);
    }
    // It calls the omnesis plugin's server, which holds the session's sign-in,
    // and declares none of its own.
    const pluginRoot = join(repoRoot, "plugins", "omnesis-watches");
    expect(manifest).not.toHaveProperty("mcpServers");
    expect(existsSync(join(pluginRoot, ".mcp.json"))).toBe(false);
    expect(readJson("plugins/omnesis-watches/hooks/hooks.json")).toEqual({
      modules: ["./register.ts"],
    });
    // Its helper opens the push streams at the same URL the omnesis plugin's server uses.
    expect(manifest.userConfig).toEqual({
      omnesis_mcp_url: { ...omnesis.userConfig.omnesis_mcp_url, description: expect.any(String) },
    });

    // The omnesis plugin carries no code of its own.
    for (const folder of ["hooks", "helper"]) {
      expect(existsSync(join(repoRoot, "plugins", "omnesis-claude", folder))).toBe(false);
    }
  });
});
