// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, it, expect } from "vitest";
// @ts-expect-error — sibling .js module, no .d.ts in the portal tree.
import {
  buildModelPickerOptions,
  buildAddBackendOptions,
  isAnthropicConfigured,
  catalogProviderForBackend,
  isDecisionRole,
  isClaudeCodeReady,
  httpBackendModelSummary,
} from "./backend-options.js";

const PRESETS = [
  { id: "openai", name: "OpenAI", defaultUrl: "https://api.openai.com/v1" },
  { id: "groq", name: "Groq", defaultUrl: "https://api.groq.com/openai/v1" },
];

function overview(partial: Record<string, unknown> = {}) {
  return {
    presets: PRESETS,
    catalog: [
      { kind: "gguf", id: "nomic", roles: ["embed"] },
      { kind: "gguf", id: "qwen", roles: ["agent"] },
      { kind: "anthropic-api", id: "claude-sonnet-5", roles: ["agent"] },
      { kind: "anthropic-api", id: "claude-fable-5", roles: ["agent"] },
    ],
    inference: { backends: {} },
    ...partial,
  };
}

describe("runtimes of the gateway's operating system", () => {
  const speech = { id: "apple-speech", role: "transcriber", name: "Apple Speech", available: true };
  const vision = { id: "apple-vision", role: "ocr", name: "Apple Vision", available: false, issue: "tools-missing" };
  const onMac = overview({ inference: { backends: {}, nativeRuntimes: [vision, speech] } });

  it("come first in the picker of their own role, runnable or not", () => {
    expect(buildModelPickerOptions(onMac, "transcriber")[0]).toEqual({ kind: "native", id: "apple-speech", runtime: speech });
    expect(buildModelPickerOptions(onMac, "ocr")[0]).toEqual({ kind: "native", id: "apple-vision", runtime: vision });
    expect(buildModelPickerOptions(onMac, "agent").some((o: { kind: string }) => o.kind === "native")).toBe(false);
  });

  it("are absent on a gateway that reports none", () => {
    expect(buildModelPickerOptions(overview(), "ocr").some((o: { kind: string }) => o.kind === "native")).toBe(false);
  });
});

describe("while the gateway offers models that read pictures", () => {
  type Option = { kind: string; id?: string };
  const pictures = { capabilities: [{ role: "agent" }, { role: "image-embedder" }, { role: "image-captioner" }] };
  const backends = {
    studio: { type: "http", status: "ok", modelRoles: { chat: ["agent"] } },
    groq: { type: "http", status: "ok", modelRoles: { chat: ["agent"] } },
  };
  const speech = { id: "speech-example", name: "Speech Example", defaultUrl: "https://speech.example.com", transcription: { protocol: "assemblyai" } };
  const order = (options: Option[]) => options.map((o) => o.id ?? o.kind);

  it("puts what can be used now before what still needs a key or an address, and only then", () => {
    expect(order(buildModelPickerOptions(overview({ ...pictures, inference: { backends } }), "agent"))).toEqual([
      "local", "groq", "studio", "openai", "anthropic", "add-custom",
    ]);
    expect(order(buildModelPickerOptions(overview({ inference: { backends } }), "agent"))).toEqual([
      "local", "openai", "groq", "studio", "anthropic", "add-custom",
    ]);
  });

  it("offers a provider that only transcribes for transcription alone, and only then", () => {
    const ids = (extra: object, role: string) =>
      order(buildModelPickerOptions(overview({ ...extra, presets: [...PRESETS, speech] }), role));
    expect(ids(pictures, "transcriber")).toContain("speech-example");
    expect(ids(pictures, "image-captioner")).not.toContain("speech-example");
    expect(ids(pictures, "agent")).not.toContain("speech-example");
    expect(ids({}, "agent")).toContain("speech-example");
  });

  it("image descriptions: Anthropic, and never the bundled chat models, which read no pictures", () => {
    const kinds = buildModelPickerOptions(overview(pictures), "image-captioner").map((o: Option) => o.kind);
    expect(kinds).toEqual(["preset", "preset", "anthropic", "add-custom"]);
  });

  it("says a backend has models when none of them is known to serve the role, and only then", () => {
    const summary = (extra: object) =>
      httpBackendModelSummary(
        buildModelPickerOptions(overview({ ...extra, inference: { backends: { studio: { ...backends.studio, modelRoles: { a: ["agent"], b: ["agent"] } } } } }), "embedder")
          .find((o: Option) => o.kind === "custom"),
      );
    expect(summary(pictures)).toBe("2 models, none recognized");
    expect(summary({})).toBe("0 models");
  });
});

describe("buildModelPickerOptions", () => {
  it("keeps a custom backend key for selection while using its catalog serving-provider logo", () => {
    const data = overview({
      inference: { backends: { "custom-host": { type: "http", status: "ok", modelRoles: { "gpt-example": ["agent"] } } } },
      modelControls: { "custom-host/gpt-example": { providerId: "openai", source: "models.dev" } },
    });
    expect(catalogProviderForBackend(data, "custom-host")).toBe("openai");
    expect(buildModelPickerOptions(data, "agent")).toContainEqual(expect.objectContaining({
      kind: "custom", id: "custom-host", logoProviderId: "openai",
    }));
  });

  it("embedder: Local (has GGUF) + presets + add-custom, no Anthropic (no embed anthropic entry)", () => {
    const opts = buildModelPickerOptions(overview(), "embedder");
    const kinds = opts.map((o: { kind: string }) => o.kind);
    expect(kinds).toEqual(["local", "preset", "preset", "add-custom"]);
  });

  it("agent: Local + presets + Anthropic (has agent anthropic entry) + add-custom", () => {
    const opts = buildModelPickerOptions(overview(), "agent");
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "local",
      "preset",
      "preset",
      "anthropic",
      "add-custom",
    ]);
    expect(opts.find((o: { kind: string }) => o.kind === "anthropic")).toMatchObject({
      count: 2,
    });
  });

  it("agent: includes Codex when the gateway exposes a Codex catalog", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {},
          codex: {
            type: "codex",
            configured: true,
            status: "ok",
            loggedIn: true,
            models: ["gpt-example-a", "gpt-example-b"],
            modelRoles: {
              "gpt-example-a": ["agent", "background-agent"],
              "gpt-example-b": ["agent", "background-agent"],
            },
          },
        },
      }),
      "agent",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "local",
      "preset",
      "preset",
      "codex",
      "anthropic",
      "add-custom",
    ]);
    expect(opts.find((o: { kind: string }) => o.kind === "codex")).toMatchObject({
      configured: true,
      fitCount: 2,
      loggedIn: true,
    });
  });

  it("privacy reviewer uses agent-class catalog entries and its independent backend role", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {},
          codex: {
            type: "codex",
            configured: true,
            status: "ok",
            loggedIn: true,
            models: ["review-model"],
            modelRoles: { "review-model": ["privacy-reviewer"] },
          },
        },
      }),
      "privacy-reviewer",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "local",
      "preset",
      "preset",
      "codex",
      "anthropic",
      "add-custom",
    ]);
  });

  it("background-agent offers local, Anthropic and Codex overrides; non-chat capabilities do not", () => {
    const base = overview({
      inference: {
        backends: {},
        codex: {
          type: "codex",
          configured: true,
          status: "ok",
          loggedIn: true,
          models: ["gpt-example-a"],
          modelRoles: { "gpt-example-a": ["agent", "background-agent"] },
        },
      },
    });
    expect(buildModelPickerOptions(base, "background-agent").map((o: { kind: string }) => o.kind))
      .toEqual(expect.arrayContaining(["local", "anthropic", "codex"]));
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {},
          codex: {
            type: "codex",
            configured: true,
            status: "ok",
            loggedIn: true,
            models: ["gpt-example-a"],
            modelRoles: { "gpt-example-a": ["agent", "background-agent"] },
          },
        },
      }),
      "embedder",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).not.toContain("codex");
  });

  it("Watch judge offers Codex when advertised by the gateway", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {
            custom: {
              type: "http",
              status: "ok",
              modelRoles: { "short-judge": ["watch-judge"] },
            },
          },
          codex: {
            type: "codex",
            configured: true,
            status: "ok",
            loggedIn: true,
            models: ["gpt-example-a"],
            modelRoles: { "gpt-example-a": ["agent", "background-agent", "watch-judge"] },
          },
        },
      }),
      "watch-judge",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "local",
      "preset",
      "preset",
      "custom",
      "codex",
      "anthropic",
      "add-custom",
    ]);
    expect(opts.find((o: { kind: string }) => o.kind === "custom").fitCount).toBe(1);
  });

  it("Watch judge does not offer Responses-only HTTP backends", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {
            chat: {
              type: "http",
              status: "ok",
              protocol: "chat-completions",
              modelRoles: { judge: ["watch-judge"] },
            },
            responses: {
              type: "http",
              status: "ok",
              protocol: "responses",
              modelRoles: { judge: ["watch-judge"] },
            },
          },
        },
      }),
      "watch-judge",
    );
    expect(opts.some((option: { id?: string }) => option.id === "chat")).toBe(true);
    expect(opts.some((option: { id?: string }) => option.id === "responses")).toBe(false);
  });

  it.each(["privacy-reviewer", "entailment-verifier", "ocr"])("offers advertised Codex models for %s", (role: string) => {
    const opts = buildModelPickerOptions(overview({ inference: { codex: {
      type: "codex", configured: true, status: "ok", loggedIn: true,
      models: ["gpt-example-a"], modelRoles: { "gpt-example-a": [role] },
    } } }), role);
    expect(opts.find((o: { kind: string }) => o.kind === "codex")).toMatchObject({ configured: true, fitCount: 1 });
  });

  it("agent: does not offer Codex as a model source after the Codex backend is removed", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {},
          codex: {
            type: "codex",
            configured: false,
            status: "unreachable",
            loggedIn: false,
            models: [],
          },
        },
      }),
      "agent",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "local",
      "preset",
      "preset",
      "anthropic",
      "add-custom",
    ]);
  });

  it("ocr: no catalog role → no Local, no Anthropic; just presets + add-custom", () => {
    const opts = buildModelPickerOptions(overview(), "ocr");
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual(["preset", "preset", "add-custom"]);
  });

  it("a configured preset reports role-fit model count; an unconfigured one is not configured", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {
            openai: {
              type: "http",
              status: "ok",
              modelRoles: { "text-embedding-3-small": ["embedder"], "gpt-4o": ["agent"] },
            },
          },
        },
      }),
      "embedder",
    );
    const openai = opts.find((o: { id?: string }) => o.id === "openai");
    const groq = opts.find((o: { id?: string }) => o.id === "groq");
    expect(openai).toMatchObject({ configured: true, fitCount: 1 });
    expect(groq).toMatchObject({ configured: false, fitCount: 0 });
  });

  it("existing custom (non-preset) HTTP backends each get their own card", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {
            "my-vllm": { type: "http", status: "ok", modelRoles: { "bge-m3": ["embedder"] } },
          },
        },
      }),
      "embedder",
    );
    const custom = opts.find((o: { kind: string }) => o.kind === "custom");
    expect(custom).toMatchObject({ kind: "custom", id: "my-vllm", configured: true, fitCount: 1 });
  });
});

describe("buildAddBackendOptions", () => {
  it("is presets + anthropic + add-custom, with configured flags, no Local", () => {
    const opts = buildAddBackendOptions(
      overview({ inference: { backends: { openai: { type: "http", status: "ok" }, anthropic: { status: "ok" } } } }),
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual(["preset", "preset", "anthropic", "add-custom"]);
    expect(opts.find((o: { id?: string }) => o.id === "openai")).toMatchObject({ configured: true });
    expect(opts.find((o: { id?: string }) => o.id === "groq")).toMatchObject({ configured: false });
    expect(opts.find((o: { kind: string }) => o.kind === "anthropic")).toMatchObject({ configured: true });
  });

  it("includes Codex as a built-in backend when exposed by the gateway", () => {
    const opts = buildAddBackendOptions(
      overview({
        inference: {
          backends: {},
          codex: {
            type: "codex",
            configured: false,
            status: "unreachable",
            loggedIn: false,
            models: [],
            reason: "Codex is not logged in.",
          },
        },
      }),
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual([
      "preset",
      "preset",
      "anthropic",
      "codex",
      "add-custom",
    ]);
    expect(opts.find((o: { kind: string }) => o.kind === "codex")).toMatchObject({
      configured: false,
      loggedIn: false,
      status: "unreachable",
    });
  });
});

describe("Claude Code options", () => {
  const signedIn = {
    type: "claude-code",
    installed: true,
    status: "ok",
    loggedIn: true,
    models: ["sonnet", "opus", "haiku"],
    modelRoles: { sonnet: ["agent", "background-agent"], opus: ["agent"], haiku: ["background-agent"] },
  };

  it("offers Claude Code next to Codex for roles its catalog serves", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: {
          backends: {},
          codex: { type: "codex", configured: true, status: "ok", loggedIn: true, models: ["gpt-example-a"], modelRoles: { "gpt-example-a": ["agent"] } },
          claudeCode: signedIn,
        },
      }),
      "agent",
    );
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual(["local", "preset", "preset", "codex", "claude-code", "anthropic", "add-custom"]);
    expect(opts.find((o: { kind: string }) => o.kind === "claude-code")).toMatchObject({ configured: true, fitCount: 2, loggedIn: true });
  });

  it("leaves Claude Code out of the picker when it is missing, signed out, or serves no model for the role", () => {
    const kinds = (claudeCode: unknown, role = "agent") =>
      buildModelPickerOptions(overview({ inference: { backends: {}, claudeCode } }), role).map((o: { kind: string }) => o.kind);
    expect(kinds({ ...signedIn, installed: false, status: "unreachable", models: [] })).not.toContain("claude-code");
    expect(kinds({ ...signedIn, status: "unreachable", loggedIn: false, models: [], modelRoles: {} })).not.toContain("claude-code");
    expect(kinds(signedIn, "embedder")).not.toContain("claude-code");
  });

  it("is always offered from Add backend, with its install and sign-in state", () => {
    const missing = { type: "claude-code", installed: false, status: "unreachable", loggedIn: false, models: [] };
    const opts = buildAddBackendOptions(overview({ inference: { backends: {}, claudeCode: missing } }));
    expect(opts.map((o: { kind: string }) => o.kind)).toEqual(["preset", "preset", "anthropic", "claude-code", "add-custom"]);
    expect(opts.find((o: { kind: string }) => o.kind === "claude-code")).toMatchObject({ configured: false, installed: false, loggedIn: false });
    const ready = buildAddBackendOptions(overview({ inference: { backends: {}, claudeCode: signedIn } }));
    expect(ready.find((o: { kind: string }) => o.kind === "claude-code")).toMatchObject({ configured: true, installed: true, fitCount: 3 });
    expect(buildAddBackendOptions(overview()).map((o: { kind: string }) => o.kind)).not.toContain("claude-code");
  });

  it("is ready only when signed in with a catalog", () => {
    expect(isClaudeCodeReady(signedIn)).toBe(true);
    expect(isClaudeCodeReady({ ...signedIn, status: "probing" })).toBe(false);
    expect(isClaudeCodeReady({ ...signedIn, loggedIn: false })).toBe(false);
    expect(isClaudeCodeReady(undefined)).toBe(false);
  });

  it("is withheld from the Decision model", () => {
    const kinds = buildModelPickerOptions(overview({ inference: { backends: {}, claudeCode: { ...signedIn, modelRoles: { sonnet: ["decision"] } } } }), "decision").map((o: { kind: string }) => o.kind);
    expect(kinds).not.toContain("claude-code");
  });
});

describe("buildModelPickerOptions — the Decision model", () => {
  // Every kind of backend configured, so an omission is the rule and not an
  // empty overview.
  const everything = overview({
    inference: {
      backends: {
        openai: { type: "http", status: "ok", modelRoles: { "gpt-example": ["agent"] } },
        "custom-host": { type: "http", status: "ok", modelRoles: { "model-a": ["agent"] } },
        "responses-host": { type: "http", status: "ok", protocol: "responses", modelRoles: { "model-r": ["agent"] } },
        anthropic: { type: "anthropic", status: "ok", hasApiKey: true },
      },
      codex: { configured: true, status: "ok", loggedIn: true, models: ["codex-a"], modelRoles: { "codex-a": ["agent", "decision"] } },
      decisionChatModels: true,
    },
  });

  it("offers only TypeSafe when the gateway allows no chat model for it", () => {
    const stable = { ...everything, inference: { ...everything.inference, decisionChatModels: false } };
    expect(buildModelPickerOptions(stable, "decision")).toEqual([{ kind: "typesafe" }]);
    // A gateway that predates the flag offers TypeSafe only, as it always did.
    const older = { ...everything, inference: { ...everything.inference, decisionChatModels: undefined } };
    expect(buildModelPickerOptions(older, "decision")).toEqual([{ kind: "typesafe" }]);
  });

  it("in experimental mode offers TypeSafe first, then chat-completions HTTP backends — no cloud chat runtime", () => {
    expect(isDecisionRole("decision")).toBe(true);
    const options = buildModelPickerOptions(everything, "decision");
    expect(options[0]).toEqual({ kind: "typesafe" });
    const ids = options.map((o: { kind: string; id?: string }) => o.id ?? o.kind);
    expect(ids).toContain("openai");
    expect(ids).toContain("custom-host");
    expect(ids).not.toContain("responses-host");
    for (const kind of ["codex", "claude-code", "anthropic"]) expect(ids).not.toContain(kind);
    expect(ids.at(-1)).toBe("add-custom");
  });

  it("offers TypeSafe to no other capability", () => {
    for (const role of ["embedder", "agent", "privacy-reviewer", "entailment-verifier", "watch-judge", "transcriber", "ocr", "background-agent"]) {
      expect(isDecisionRole(role)).toBe(false);
      const kinds = buildModelPickerOptions(everything, role).map((o: { kind: string }) => o.kind);
      expect(kinds, role).not.toContain("typesafe");
    }
  });

  it("the Add-a-backend grid never lists TypeSafe", () => {
    const kinds = buildAddBackendOptions(everything).map((o: { kind: string }) => o.kind);
    expect(kinds).not.toContain("typesafe");
  });
});

describe("isAnthropicConfigured", () => {
  it("recognizes an effective environment key even when discovery is unavailable", () => {
    expect(
      isAnthropicConfigured({
        anthropic: {
          type: "anthropic",
          status: "unreachable",
          hasApiKey: true,
        },
      }),
    ).toBe(true);
  });
});

describe("httpBackendModelSummary", () => {
  it("counts the role's models on a backend that lists them", () => {
    expect(httpBackendModelSummary({ status: "ok", fitCount: 1 })).toBe("1 model");
    expect(httpBackendModelSummary({ status: "ok", fitCount: 0 })).toBe("0 models");
  });

  it("says a backend that answers without a model list doesn't list them, instead of none", () => {
    const opts = buildModelPickerOptions(
      overview({
        inference: { backends: { "whisper-server": { type: "http", status: "reachable", reason: "HTTP 404" } } },
      }),
      "transcriber",
    );
    const custom = opts.find((o: { kind: string }) => o.kind === "custom");
    expect(httpBackendModelSummary(custom)).toBe("Doesn't list its models");
  });
});

it("speech selection offers only actual supported OpenAI backends and the OpenAI setup preset", () => {
  const opts = buildModelPickerOptions(overview({inference:{backends:{
    cloud:{type:"http",status:"probing",modelRoles:{"gpt-live-1":["speech-to-speech"]}},
    other:{type:"http",status:"ok",modelRoles:{"gpt-chat":["agent"]}},
  }}}),"speech-to-speech");
  expect(opts.map((option: {id:string}) => option.id)).toEqual(["openai","cloud"]);
  expect(opts.map((option: {kind:string}) => option.kind)).not.toContain("add-custom");
});
