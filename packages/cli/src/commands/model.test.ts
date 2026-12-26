// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { CATALOG, CATALOG_ROLE_CAPABILITY, catalogForRole, MODEL_ROLES } from "@omnesis/core";
import { omnesisConfigSchema } from "@omnesis/config";

vi.mock("../utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils.js")>();
  return { ...actual, gatewayJson: vi.fn(), gatewayFetch: vi.fn() };
});

import { gatewayFetch, gatewayJson } from "../utils.js";
import {
  buildCatalogListing,
  modelCommand,
  modelReadyHint,
  pictureRecipient,
  readAssignedModelId,
} from "./model.js";
import type { ResolvedAssignment } from "@omnesis/core";

describe("buildCatalogListing", () => {
  it("filters to the requested role and preselects the recommended entry", () => {
    const listing = buildCatalogListing("embed", undefined);
    expect(listing.role).toBe("embed");
    expect(listing.entries.length).toBe(catalogForRole("embed").length);
    expect(listing.entries.every((e) => e.roles.includes("embed"))).toBe(true);
    const preselected = listing.entries.find((e) => e.id === listing.default);
    expect(preselected?.recommended).toBe(true);
  });

  it("prefers the assigned model over the recommended one", () => {
    const other = catalogForRole("embed").find((e) => e.recommended !== true);
    expect(other).toBeDefined();
    const listing = buildCatalogListing("embed", other!.id);
    expect(listing.default).toBe(other!.id);
    expect(listing.entries.find((e) => e.id === other!.id)?.assigned).toBe(true);
  });

  it("reports an assignment the catalog does not contain, and marks no entry", () => {
    // A model served by an HTTP backend: nothing to download, nothing to mark,
    // but a caller deciding whether to install weights has to see it.
    const listing = buildCatalogListing("embed", "local-vllm/some-embedder");
    expect(listing.assignedId).toBe("local-vllm/some-embedder");
    expect(listing.entries.some((e) => e.assigned)).toBe(false);
    expect(listing.entries.find((e) => e.id === listing.default)?.recommended).toBe(true);
  });

  it("carries the assignment verbatim, and null when there is none", () => {
    expect(buildCatalogListing("embed", undefined).assignedId).toBeNull();
    expect(buildCatalogListing("embed", "bge-small-en-v1.5.Q8_0").assignedId).toBe(
      "bge-small-en-v1.5.Q8_0",
    );
    // Without a role there is no assignment slot to read.
    expect(buildCatalogListing(undefined, "bge-small-en-v1.5.Q8_0").assignedId).toBeNull();
  });

  it("lists the whole catalog with no default when no role is requested", () => {
    const listing = buildCatalogListing(undefined, undefined);
    expect(listing.role).toBeNull();
    expect(listing.default).toBeNull();
    expect(listing.entries.length).toBe(CATALOG.length);
  });

  it("carries the fields a picker needs, and a size only for downloadable weights", () => {
    const listing = buildCatalogListing("embed", undefined);
    const entry = listing.entries[0]!;
    expect(entry.name.length).toBeGreaterThan(0);
    expect(entry.license.length).toBeGreaterThan(0);
    expect(entry.description.length).toBeGreaterThan(0);
    for (const e of listing.entries) {
      if (e.kind === "gguf") expect(typeof e.sizeBytes).toBe("number");
      else expect(e.sizeBytes).toBeNull();
    }
  });

  it("serializes every field the installer's parser reads", () => {
    // scripts/install.sh turns this document into the model menu: it reads
    // `default`, `assignedId`, and each entry's id, name, size and dimension.
    const parsed = JSON.parse(JSON.stringify(buildCatalogListing("embed", undefined))) as {
      default: string;
      assignedId: string | null;
      entries: { id: string; name: string; sizeBytes: number | null; embedDim: number | null }[];
    };
    expect(parsed.entries.map((e) => e.id)).toContain(parsed.default);
    expect(parsed.assignedId).toBeNull();
    for (const entry of parsed.entries) {
      expect(entry.id).toMatch(/\S/);
      expect(entry.name).toMatch(/\S/);
      // Both are null for an entry with no weights to download, which the
      // installer's menu renders as a bare name.
      expect(entry.sizeBytes === null || typeof entry.sizeBytes === "number").toBe(true);
      expect(entry.embedDim === null || typeof entry.embedDim === "number").toBe(true);
    }
  });
});

describe("readAssignedModelId", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-model-catalog-"));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeConfig(body: string): void {
    writeFileSync(join(dir, "omnesis.json"), body);
  }

  it("reads the assignment for each role", () => {
    writeConfig(
      JSON.stringify({
        inference: {
          assignments: {
            embedder: "bge-small-en-v1.5.Q8_0",
            transcriber: "whisper-small",
          },
        },
      }),
    );
    expect(readAssignedModelId("embed", dir)).toBe("bge-small-en-v1.5.Q8_0");
    expect(readAssignedModelId("transcribe", dir)).toBe("whisper-small");
    expect(readAssignedModelId("agent", dir)).toBeUndefined();
    // Every catalog role maps to an assignment slot the config schema accepts.
    // The schema rejects unknown assignment keys, so this fails the day a
    // capability role is renamed without the map following.
    for (const role of MODEL_ROLES) {
      const parsed = omnesisConfigSchema.safeParse({
        inference: { assignments: { [CATALOG_ROLE_CAPABILITY[role]]: "example-model" } },
      });
      expect(parsed.success).toBe(true);
    }
  });

  it("returns undefined when the config is absent, malformed, or shaped differently", () => {
    expect(readAssignedModelId("embed", dir)).toBeUndefined();
    writeConfig("{ not json");
    expect(readAssignedModelId("embed", dir)).toBeUndefined();
    writeConfig(JSON.stringify({ inference: { assignments: { embedder: null } } }));
    expect(readAssignedModelId("embed", dir)).toBeUndefined();
    writeConfig(JSON.stringify({ inference: "nope" }));
    expect(readAssignedModelId("embed", dir)).toBeUndefined();
    writeConfig("[]");
    expect(readAssignedModelId("embed", dir)).toBeUndefined();
  });
});

describe("modelReadyHint", () => {
  const unassigned = { kind: "unresolved" } as unknown as ResolvedAssignment;
  const none = { embedder: unassigned, agent: unassigned, transcriber: unassigned };
  const embedEntry = CATALOG.find(
    (e) => e.kind === "gguf" && e.roles.length === 1 && e.roles[0] === "embed",
  );
  const apiEntry = CATALOG.find((e) => e.kind === "anthropic-api");

  it("names the omnesis command and the role for a local model nobody uses yet", () => {
    expect(embedEntry).toBeDefined();
    const hint = modelReadyHint(embedEntry!, none);
    expect(hint).toContain(`omnesis model assign embedder local/${embedEntry!.id}`);
    expect(hint).not.toContain("cli model");
  });

  it("says the model is already assigned instead of asking to assign it", () => {
    const assigned = { kind: "local", catalogId: embedEntry!.id } as unknown as ResolvedAssignment;
    expect(modelReadyHint(embedEntry!, { ...none, embedder: assigned })).toBe(
      "Already assigned as the embedder.",
    );
  });

  it("assigns an API model by its provider id, not as a local model", () => {
    expect(apiEntry).toBeDefined();
    const hint = modelReadyHint(apiEntry!, none);
    expect(hint).toContain(` ${apiEntry!.id}`);
    expect(hint).not.toContain(`local/${apiEntry!.id}`);
  });
});

function subCommand(name: string) {
  const commands = modelCommand.subCommands as Record<
    string,
    { run: (context: { args: Record<string, unknown> }) => Promise<void> }
  >;
  return commands[name]!;
}

describe("an assignment kind this CLI does not know", () => {
  // A newer gateway may resolve an assignment to a backend kind added after
  // this CLI shipped. It reaches the CLI as JSON, so the CLI has to render it.
  const future = {
    role: "agent",
    kind: "future",
    model: "fictional-model",
    available: true,
  } as unknown as ResolvedAssignment;
  const agentEntry = CATALOG.find((e) => e.roles.includes("agent"))!;
  const embedEntry = CATALOG.find((e) => e.roles.includes("embed"))!;
  const overview = {
    catalog: [agentEntry, embedEntry],
    installed: [],
    inference: { assignments: { embedder: future, agent: future, transcriber: future } },
    capabilities: [{ role: "agent", section: "core" }],
    activeDownloads: [],
  };
  const systemInfo = {
    platform: "linux",
    arch: "arm64",
    cpuModel: "Example CPU",
    cpuCount: 8,
    totalRamGb: 32,
    freeRamGb: 16,
    metalSupported: false,
    cudaSupported: false,
    modelsDir: "/srv/omnesis/models",
    modelsDirFreeGb: 100,
  };
  let printed: string[];

  beforeEach(() => {
    printed = [];
    vi.spyOn(console, "log").mockImplementation((line?: unknown) => {
      printed.push(stripVTControlCharacters(String(line ?? "")));
    });
    (gatewayJson as Mock).mockImplementation((path: string) =>
      Promise.resolve(path === "/admin/system-info" ? systemInfo : overview),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists every model, marking none as active", async () => {
    await subCommand("list").run({ args: { available: true } });
    const rows = printed.filter(
      (line) => line.includes(agentEntry.id) || line.includes(embedEntry.id),
    );
    expect(rows).toHaveLength(2);
    expect(rows.join("\n")).not.toContain("★");
  });

  it("shows the role with the kind it reports", async () => {
    await subCommand("status").run({ args: {} });
    expect(printed.find((line) => line.trimStart().startsWith("agent"))).toMatch(
      /agent\s+future: fictional-model/,
    );
  });

  it.each([
    [null, true],
    ["codex/fictional-model", false],
    [undefined, false],
  ] as const)("only labels a known inherited model (saved %s)", async (assignment, inherited) => {
    const role = "privacy-reviewer";
    vi.mocked(gatewayJson).mockImplementation(async (path) =>
      path === "/admin/system-info"
        ? systemInfo
        : {
            ...overview,
            capabilities: [{ role, section: "core", fallbackRole: "agent" }],
            inference: {
              assignments: { [role]: { kind: "codex", model: "fictional-model", available: true } },
            },
            ...(assignment === undefined ? {} : { modelSettings: { [role]: { assignment } } }),
          },
    );
    await subCommand("status").run({ args: {} });
    const line = printed.find((entry) => entry.trimStart().startsWith(role));
    expect(line).toContain("fictional-model");
    expect(line).not.toMatch(/override/i);
    expect(line?.includes("uses Agent model")).toBe(inherited);
  });

  it("still offers to assign a model to the role", () => {
    const hint = modelReadyHint(agentEntry, {
      embedder: future,
      agent: future,
      transcriber: future,
    });
    expect(hint).toContain("omnesis model assign");
  });
});

describe("model status on a gateway that reports only installed transcription weights", () => {
  let printed: string[];
  let status: unknown;

  beforeEach(() => {
    printed = [];
    status = { dictation: { visible: true, modelAssigned: true, enabled: false, active: false } };
    vi.spyOn(console, "log").mockImplementation((line?: unknown) => {
      printed.push(stripVTControlCharacters(String(line ?? "")));
    });
    vi.mocked(gatewayJson).mockImplementation(async (path) => {
      if (path === "/status") return status;
      if (path === "/admin/system-info") {
        return { platform: "linux", arch: "arm64", cpuCount: 8, modelsDir: "/srv/models" };
      }
      return {
        catalog: [],
        installed: [],
        activeDownloads: [],
        inference: {
          assignments: {
            transcriber: {
              role: "transcriber",
              kind: "local",
              catalogId: "whisper-small",
              modelPath: "/srv/models/ggml-small.bin",
              available: true,
            },
          },
        },
        capabilities: [{ role: "transcriber", section: "core" }],
      };
    });
  });

  afterEach(() => vi.restoreAllMocks());

  async function transcriberLine() {
    await subCommand("status").run({ args: {} });
    return printed.find((line) => line.trimStart().startsWith("transcriber"));
  }

  it("shows an unavailable runtime and its remedy instead of ready weights", async () => {
    status = {
      dictation: {
        visible: true,
        modelAssigned: false,
        reason: "The local transcription runtime is missing. Assign a transcription server.",
      },
    };
    expect(await transcriberLine()).toContain("[unavailable]");
    expect(printed.join("\n")).toContain("Assign a transcription server.");
  });

  it("does not confuse switched-off dictation with an unavailable transcriber", async () => {
    expect(await transcriberLine()).toContain("[ready]");
  });

  it.each([
    {},
    { dictation: { visible: false, modelAssigned: false } },
    { dictation: { visible: true, modelAssigned: "false" } },
  ])(
    "keeps the assignment verdict when no supported runtime verdict is present: %j",
    async (value) => {
      status = value;
      expect(await transcriberLine()).toContain("[ready]");
    },
  );

  it("keeps model status usable when an older gateway cannot serve the optional status read", async () => {
    const previous = vi.mocked(gatewayJson).getMockImplementation()!;
    vi.mocked(gatewayJson).mockImplementation(async (path, ...args) => {
      if (path === "/status") throw new Error("404");
      return previous(path, ...args);
    });
    expect(await transcriberLine()).toContain("[ready]");
  });

  it("bounds the optional runtime check and falls back when its deadline expires", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const previous = vi.mocked(gatewayJson).getMockImplementation()!;
    vi.mocked(gatewayJson).mockImplementation(async (path, options) => {
      if (path === "/status") options?.signal?.throwIfAborted();
      return previous(path, options);
    });
    expect(await transcriberLine()).toContain("[ready]");
    expect(timeout).toHaveBeenCalledWith(3_000);
  });
});

describe("model assign default", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });
  const assign = subCommand("assign");
  it("clears only the override on a gateway advertising inheritance", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(gatewayJson).mockResolvedValue({
      capabilities: [{ role: "background-agent", fallbackRole: "agent" }],
    });
    vi.mocked(gatewayFetch).mockResolvedValue(new Response());
    await assign.run({ args: { role: "background-agent", value: "default" } });
    expect(gatewayFetch).toHaveBeenCalledWith("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ inference: { assignments: { "background-agent": null } } }),
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("(Agent model)"));
  });
  it("does not clear a model on a legacy gateway that would disable the role", async () => {
    vi.mocked(gatewayJson).mockResolvedValue({ capabilities: [{ role: "background-agent" }] });
    await expect(
      assign.run({ args: { role: "background-agent", value: "default" } }),
    ).rejects.toThrow(/does not offer/);
    expect(gatewayFetch).not.toHaveBeenCalled();
  });
});

describe("assigning image-captioner", () => {
  const backends = {
    home: { url: "http://127.0.0.1:9001/v1" },
    studio: { url: "https://models.example.com/v1" },
  };
  const events: string[] = [];

  beforeEach(() => {
    events.length = 0;
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      events.push(stripVTControlCharacters(String(line)));
    });
    (gatewayJson as Mock).mockResolvedValue({
      capabilities: [{ role: "image-captioner", section: "core" }],
      inference: { assignments: {}, backends },
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function assign(value: string, captions: object): Promise<void> {
    (gatewayFetch as Mock).mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") events.push("SENT");
      return Response.json(path === "/admin/image-captions" ? captions : {});
    });
    await subCommand("assign").run({ args: { role: "image-captioner", value } });
  }

  it("names the recipient and the number of pictures before the change is sent", async () => {
    await assign("studio/sees", { images: 1240, describeExisting: true });
    const sent = events.indexOf("SENT");
    expect(sent).toBeGreaterThan(0);
    const before = events.slice(0, sent).join("\n");
    expect(before).toContain("1240 kept pictures");
    expect(before).toContain("models.example.com");
    expect(events.slice(sent).join("\n")).not.toContain("models.example.com");
  });

  it("names nobody for a model on this machine, and says when only new pictures count", async () => {
    await assign("home/sees", { images: 1240, describeExisting: false });
    expect(events.join("\n")).toContain("Pictures that arrive from now on");
    expect(events.join("\n")).not.toContain("Originals are not sent");
  });

  it("knows who runs a cloud account", () => {
    expect(pictureRecipient("anthropic/claude-example", {})).toBe("Anthropic");
    expect(pictureRecipient("claude-code/claude-example", {})).toBe("Anthropic");
    expect(pictureRecipient("codex/gpt-example", {})).toBe("OpenAI");
    expect(pictureRecipient("missing/model", backends)).toBeNull();
  });
});
