// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import {
  joined,
  answeringModels,
  credentialsAnswer,
  display,
  modelsAnswer,
  settingsTests,
} from "../../testing/settings.js";

const tests = settingsTests();
const SECRET = "sk-invented-secret-123";

/** Answers with the models as they are now, so a change shows after it is saved. */
function withModels(first: Record<string, unknown>) {
  const now = { models: first, credentials: credentialsAnswer() };
  tests.library
    .on("GET", "/admin/models", () => now.models)
    .on("GET", "/admin/model-credentials", () => now.credentials)
    .on("PATCH", "/admin/config", {})
    .on("POST", "/admin/inference/backends/acme/verify", { supported: true });
  return now;
}

const patches = () => tests.library.to("PATCH", "/admin/config").map(({ body }) => body);

/** The services a page offers for one kind of work. */
const serviceKeys = (ui: Awaited<ReturnType<typeof tests.open>>["ui"], role: string): string[] =>
  ((ui.find(`model-backend-${role}`)?.props.options ?? []) as { value: string }[]).map(
    ({ value }) => value,
  );

describe("the AI section", () => {
  it("says what each kind of work uses, with no answers yet", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    expect(ui.get("ai-hero").props.kind).toBe("attention");
    expect(ui.get("model-capability-embedder").props.value).toContain("small-embed");
    expect(ui.get("model-capability-agent").props.title).toBe("Answers questions");
  });

  it("asks for nothing when answers work", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    expect(ui.find("ai-hero")).toBeUndefined();
    // Another service stays one step away.
    expect(ui.get("ai-offer-chatgpt")).toBeDefined();
    expect(ui.get("ai-provider-more").props.title).toBe("More AI services");
  });

  it("shows how far the private models it sets up are, and why one can’t be", async () => {
    const reason = "A private model needs 3 GB free on this computer; it has 1 GB.";
    withModels(
      modelsAnswer(
        {},
        {
          localSetup: {
            transcriber: {
              state: "downloading",
              modelId: "small-speech",
              name: "small-speech",
              sizeBytes: 1_600_000_000,
            },
            agent: { state: "unavailable", reason },
          },
          activeDownloads: [
            {
              modelId: "small-speech",
              progress: { downloadedBytes: 400_000_000, totalBytes: 1_600_000_000 },
            },
          ],
        },
      ),
    );
    const { ui } = await tests.open("ai");
    expect(ui.get("model-capability-transcriber").props).toMatchObject({
      subtitle: "Setting up small-speech: 400 MB of 1.6 GB",
      status: { kind: "working", label: "Setting up" },
    });
    expect(ui.get("model-capability-agent").props).toMatchObject({
      subtitle: reason,
      value: "Not set up",
    });
  });

  it("lists what it sets up above the services once answers work", async () => {
    withModels({
      ...answeringModels(),
      localSetup: {
        transcriber: { state: "downloading", modelId: "small-speech", sizeBytes: 1_600_000_000 },
      },
    });
    const { ui } = await tests.open("ai");
    expect(ui.get("model-capability-transcriber").props.status).toMatchObject({
      label: "Setting up",
    });
    const shown = ui.all().map(({ name }) => name);
    expect(shown.indexOf("model-capability-transcriber")).toBeLessThan(
      shown.indexOf("ai-provider-preset-acme"),
    );
  });

  it("says so when the library can’t be read, and recovers", async () => {
    tests.library.on("GET", "/admin/models", () => {
      throw refusal(500);
    });
    const { ui } = await tests.open("ai");
    expect(ui.get("ai-unavailable").props.kind).toBe("attention");
  });
});

describe("getting answers", () => {
  const codex = { loggedIn: false, models: [], runtime: { supported: true } };
  const signedIn = {
    loggedIn: true,
    models: ["chat-1"],
    modelRoles: { "chat-1": ["agent"] },
    runtime: { supported: true },
  };

  it("offers ChatGPT first, and starts its sign-in at once", async () => {
    withModels(modelsAnswer({ codex }));
    tests.library.on("POST", "/admin/inference/codex/login", {
      status: "pending",
      verificationUri: "https://login.example.com/device",
      userCode: "ABCD-1234",
    });
    const { ui } = await tests.open("ai");
    expect(ui.find("ai-hero")).toBeUndefined();
    expect(ui.find("ai-offer-chatgpt")).toBeUndefined();
    await ui.act("ai-hero-sign-in");
    expect(ui.get("chatgpt-code").props).toMatchObject({ text: "ABCD-1234", compare: true });
  });

  it("offers the Claude plan only where the library can run its program", async () => {
    withModels(modelsAnswer({ codex }));
    const elsewhere = await tests.open("ai", joined);
    expect(elsewhere.ui.get("ai-offer-claude-code").props.subtitle).toBe("Use your Claude plan");
    const here = await tests.open("ai");
    expect(here.ui.get("ai-hero-sign-in")).toBeDefined();
    expect(here.ui.find("ai-offer-claude-code")).toBeUndefined();
    await here.ui.act("ai-provider-more");
    expect(here.ui.find("ai-provider-claude-code")).toBeUndefined();
  });

  it("leaves the other ways to the lists on the page", async () => {
    withModels(modelsAnswer({ codex }));
    const { ui } = await tests.open("ai");
    expect(ui.find("ai-hero-other")).toBeUndefined();
    await ui.act("model-capability-agent");
    expect(ui.page.props.title).toBe("Answers questions");
  });

  it("does not offer a sign-in that can’t work on the library’s computer", async () => {
    withModels(modelsAnswer({ codex: { ...codex, runtime: { supported: false } } }));
    const { ui } = await tests.open("ai");
    expect(ui.find("chatgpt-invitation")).toBeUndefined();
    expect(ui.get("ai-hero")).toBeDefined();
  });

  it("finishes a sign-in that never chose a model", async () => {
    const now = withModels(modelsAnswer({ codex: signedIn }));
    tests.library
      .on("POST", "/admin/inference/codex/refresh", {})
      .on("POST", "/admin/inference/codex/agent", () => {
        now.models = modelsAnswer(
          { codex: signedIn, assignments: { agent: { kind: "codex", model: "chat-1" } } },
          { assignmentDisplays: { agent: display("codex", "ChatGPT", "chat-1") } },
        );
      });
    const { ui } = await tests.open("ai");
    expect(ui.get("ai-hero").props.title).toBe("Finish setting up ChatGPT");
    await ui.act("ai-hero-use-chatgpt");
    expect(ui.find("ai-hero")).toBeUndefined();
    await ui.act("ai-provider-chatgpt");
    expect(ui.get("chatgpt-connected").props).toMatchObject({
      kind: "ready",
      message: "Answering with chat-1.",
    });
  });

  it("says that ChatGPT is ready, and which model still answers", async () => {
    const now = withModels(modelsAnswer({ codex: signedIn }));
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-chatgpt");
    expect(ui.get("chatgpt-connected").props).toMatchObject({
      kind: "ready",
      title: "Signed in to ChatGPT",
      message: "ChatGPT is ready to use.",
    });
    now.models = answeringModels({ codex: signedIn });
    const answering = await tests.open("ai");
    await answering.ui.act("ai-provider-chatgpt");
    expect(answering.ui.get("chatgpt-connected").props.message).toBe(
      "Your chosen answer model is still acme-large.",
    );
    expect(answering.ui.get("chatgpt-use-for-answers")).toBeDefined();
  });

  it("signs out of ChatGPT from its menu, after asking", async () => {
    withModels(modelsAnswer({ codex: signedIn }));
    tests.library.on("DELETE", "/admin/inference/codex", {});
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-chatgpt");
    expect(ui.get("chatgpt-use-for-answers").props.style).toBe("suggested");
    await ui.act("chatgpt-actions", "choose", "sign-out");
    expect(tests.library.to("DELETE", "/admin/inference/codex")).toHaveLength(0);
    expect(ui.get("chatgpt-sign-out-confirm").props.message).toContain(
      "normally uses your model for answers goes back to it",
    );
    await ui.act("chatgpt-sign-out-confirm", "choose", "confirm");
    expect(tests.library.to("DELETE", "/admin/inference/codex")).toHaveLength(1);
  });

  it("says when the plan has no model for answers", async () => {
    withModels(modelsAnswer({ codex: { ...signedIn, models: [] } }));
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-chatgpt");
    expect(ui.get("chatgpt-connected").props.message).toContain("No ChatGPT model is available");
    expect(ui.find("chatgpt-use-for-answers")).toBeUndefined();
  });

  it("asks a restored library which of the services it kept answers", async () => {
    withModels(modelsAnswer({ codex }));
    const { ui, app } = await tests.open("ai");
    app.session.noteRestored();
    await ui.settle();
    expect(ui.find("chatgpt-invitation")).toBeUndefined();
    expect(ui.get("ai-hero").props.message).toContain("kept after restoring");
  });

  it("says what a connected service does, and when it stops answering", async () => {
    const now = withModels(answeringModels());
    const { ui, app } = await tests.open("ai");
    expect(ui.get("ai-provider-preset-acme").props).toMatchObject({
      subtitle: "API key",
      value: "Connected",
    });
    await ui.act("ai-provider-preset-acme");
    expect(ui.get("ai-connected-acme").props).toMatchObject({
      kind: "ready",
      title: "Acme AI is connected",
      message: "Answering with acme-large.",
    });
    const silent = answeringModels() as Record<string, any>;
    silent.inference.backends.acme.status = "unreachable";
    now.models = silent;
    app.nav.back();
    app.nav.show("settings");
    const { ui: again } = await tests.open("ai");
    expect(again.get("ai-provider-preset-acme").props.status).toMatchObject({
      label: "Not responding",
    });
    await again.act("ai-provider-preset-acme");
    expect(again.get("ai-connected-acme").props.kind).toBe("attention");
  });
});

describe("choosing a model", () => {
  it("offers the service first, then only its models made for the work", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    expect(ui.get("model-backend-agent").props.value).toBe("acme");
    expect(ui.get("model-choice-agent-acme/acme-large").props.value).toBe("Recommended");
    expect(ui.find("model-choice-agent-acme/acme-old")).toBeUndefined();
    await ui.act("model-others-toggle-agent");
    expect(ui.get("model-choice-agent-acme/acme-old").props.subtitle).toBe(
      "Not typically used for this",
    );
  });

  it("asks once before information leaves the library’s computer, checks the model and uses it", async () => {
    const now = withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-acme/acme-large");
    expect(ui.get("model-role-confirm-agent").props.title).toBe("Send information to Acme AI?");
    expect(tests.library.to("POST", "/admin/inference/backends/acme/verify")).toEqual([]);
    now.models = answeringModels();
    await ui.act("model-role-confirm-agent", "choose", "confirm");
    expect(tests.library.to("POST", "/admin/inference/backends/acme/verify")[0]!.body).toEqual({
      model: "acme-large",
      role: "agent",
      force: false,
    });
    // The library asks a service outside its computer only once that is allowed.
    const sent = tests.library.requests.filter(({ method }) => method !== "GET");
    expect(
      sent.map(({ path, body }) => [path, path === "/admin/config" ? body : undefined]),
    ).toEqual([
      ["/admin/config", { inference: { allowRemoteInference: true } }],
      ["/admin/inference/backends/acme/verify", undefined],
      ["/admin/config", { inference: { assignments: { agent: "acme/acme-large" } } }],
    ]);
    expect(ui.get("model-current-agent").props.title).toBe("Using acme-large · Acme AI");
  });

  it("takes the permission back when the model it was given for doesn’t answer", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/inference/backends/acme/verify", () => {
      throw refusal(502);
    });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-acme/acme-large");
    await ui.act("model-role-confirm-agent", "choose", "confirm");
    expect(patches()).toEqual([
      { inference: { allowRemoteInference: true } },
      { inference: { allowRemoteInference: false } },
    ]);
  });

  it("changes nothing when the owner declines", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-acme/acme-large");
    await ui.act("model-role-confirm-agent", "choose", "cancel");
    expect(patches()).toEqual([]);
  });

  it("says who receives information at every choice, also once sending is allowed", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-recent-agent-acme/acme-small");
    expect(ui.get("model-role-confirm-agent").props.title).toBe("Send information to Acme AI?");
    await ui.act("model-role-confirm-agent", "choose", "cancel");
    expect(tests.library.to("POST", "/admin/inference/backends/acme/verify")).toEqual([]);
    expect(patches()).toEqual([]);
    await ui.act("model-recent-agent-acme/acme-small");
    await ui.act("model-role-confirm-agent", "choose", "confirm");
    expect(patches()).toEqual([{ inference: { assignments: { agent: "acme/acme-small" } } }]);
  });

  it("says that a service receives the documents, before it prepares the library for search", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-embedder");
    await ui.act("model-backend-embedder", "change", "acme");
    await ui.act("model-others-toggle-embedder");
    await ui.act("model-choice-embedder-acme/acme-large");
    const { title, message } = ui.get("model-role-confirm-embedder").props;
    expect(title).toBe("Send information to Acme AI?");
    expect(message).toContain("Acme AI receives your documents");
    expect(message).toContain("prepares everything in your library again");
    await ui.act("model-role-confirm-embedder", "choose", "confirm");
    expect(ui.find("model-reindex")).toBeUndefined();
    expect(patches()).toEqual([{ inference: { assignments: { embedder: "acme/acme-large" } } }]);
  });

  it("says why no private model can do the work", async () => {
    const reason = "A private model needs 3 GB free on this computer; it has 1 GB.";
    withModels(modelsAnswer({}, { localSetup: { agent: { state: "unavailable", reason } } }));
    const { ui } = await tests.open("ai");
    expect(ui.get("model-capability-agent").props.value).toBe("Not set up");
    await ui.act("model-capability-agent");
    expect(ui.get("model-setup-agent").props).toMatchObject({
      kind: "off",
      title: "Not set up",
      message: `${reason} Choose a model below to turn this on.`,
    });
  });

  it("warns about a model that fails its check, and lets the owner decide", async () => {
    withModels(answeringModels());
    tests.library.on("POST", "/admin/inference/backends/acme/verify", {
      supported: false,
      detail: "no tools",
    });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-acme/acme-small");
    await ui.act("model-role-confirm-agent", "choose", "confirm");
    await ui.act("model-use-anyway-agent", "choose", "cancel");
    expect(patches()).toEqual([]);
  });

  it("keeps the model in use when the new one doesn’t answer", async () => {
    withModels(answeringModels());
    tests.library.on("POST", "/admin/inference/backends/acme/verify", () => {
      throw refusal(502);
    });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-acme/acme-small");
    await ui.act("model-role-confirm-agent", "choose", "confirm");
    expect(ui.get("settings-problem").props.title).toContain("acme-small didn’t answer");
    expect(patches()).toEqual([]);
  });

  it("checks that the model in use answers", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-check");
    expect(ui.get("model-current-agent").props).toMatchObject({
      kind: "ready",
      message: "It answered the check.",
    });
  });

  it("stops using a model for the work", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    await ui.act("model-choice-agent-none");
    expect(patches()).toEqual([{ inference: { assignments: { agent: null } } }]);
  });

  describe("for work the Agent model does by default", () => {
    const reviewing = (
      assignment: string | null,
      resolved: object = {},
    ): Record<string, unknown> => {
      const models = answeringModels() as Record<string, any>;
      const agent = models.inference.assignments.agent;
      models.inference.backends.acme.modelRoles["acme-large"] = ["agent", "privacy-reviewer"];
      return {
        ...models,
        capabilities: [
          ...models.capabilities,
          {
            role: "privacy-reviewer",
            title: "Privacy reviewer",
            description: "",
            fallbackRole: "agent",
          },
        ],
        inference: {
          ...models.inference,
          assignments: { agent, "privacy-reviewer": { ...agent, ...resolved } },
        },
        assignmentDisplays: {
          ...models.assignmentDisplays,
          ...("kind" in resolved
            ? {}
            : { "privacy-reviewer": display("acme", "Acme AI", "acme-large") }),
        },
        modelSettings: { "privacy-reviewer": { assignment, values: {} } },
      };
    };

    it("says that it follows, and lets the owner choose the same model for good", async () => {
      withModels(reviewing(null));
      const { ui } = await tests.open("ai");
      expect(ui.get("model-capability-privacy-reviewer").props).toMatchObject({
        subtitle: "Uses the model for answers",
        value: "acme-large · Acme AI",
      });
      await ui.act("model-capability-privacy-reviewer");
      expect(ui.get("model-current-privacy-reviewer").props).toMatchObject({
        title: "Using acme-large · Acme AI",
        message: "Uses the model for answers.",
      });
      const follow = ui.get("model-choice-privacy-reviewer-none").props;
      expect(follow.title).toContain("Agent model");
      expect(follow.selected).toBe(true);
      // The platform marks a chosen row, so the page adds no sign of its own.
      expect(ui.get("model-choice-privacy-reviewer-none").slots.get("trailing")?.length ?? 0).toBe(
        0,
      );
      expect(ui.get("model-choice-privacy-reviewer-acme/acme-large").props.selected).toBe(false);
    });

    it("returns to it only once the owner agrees who receives the information", async () => {
      withModels(reviewing("acme/acme-large"));
      const { ui } = await tests.open("ai");
      expect(ui.get("model-capability-privacy-reviewer").props.subtitle).not.toContain(
        "Agent model",
      );
      await ui.act("model-capability-privacy-reviewer");
      expect(ui.get("model-choice-privacy-reviewer-acme/acme-large").props.selected).toBe(true);
      await ui.act("model-choice-privacy-reviewer-none");
      await ui.act("model-default-confirm-privacy-reviewer", "choose", "cancel");
      expect(patches()).toEqual([]);
      await ui.act("model-choice-privacy-reviewer-none");
      await ui.act("model-default-confirm-privacy-reviewer", "choose", "confirm");
      expect(patches()).toEqual([{ inference: { assignments: { "privacy-reviewer": null } } }]);
    });

    it("says why the model can’t do it, and offers to return from one chosen for it", async () => {
      withModels(reviewing("gone/model", { kind: "unresolved", reason: "Unknown service: gone" }));
      const { ui } = await tests.open("ai");
      expect(ui.get("model-capability-privacy-reviewer").props.status).toEqual({
        kind: "attention",
        label: "Unavailable",
      });
      await ui.act("model-capability-privacy-reviewer");
      expect(ui.get("model-current-privacy-reviewer").props).toMatchObject({
        title: "The chosen model can’t do this work",
        message: "Unknown service: gone. Choose another model below.",
      });
      expect(ui.get("model-choice-privacy-reviewer-none").props.selected).toBe(false);
    });

    it("points to the model for answers when none is set up", async () => {
      withModels(reviewing(null, { kind: "disabled" }));
      const { ui } = await tests.open("ai");
      expect(ui.get("model-capability-privacy-reviewer").props.value).toBe("Not set up");
      await ui.act("model-capability-privacy-reviewer");
      expect(ui.get("model-setup-privacy-reviewer").props.message).toContain(
        "Choose a model for answers",
      );
    });

    it("leaves out services that can’t judge a watch", async () => {
      const models = reviewing(null) as Record<string, any>;
      models.capabilities[models.capabilities.length - 1].role = "watch-judge";
      models.inference.backends.acme.protocol = "responses";
      withModels(models);
      const { ui } = await tests.open("ai");
      await ui.act("model-capability-watch-judge");
      expect(ui.find("model-backend-watch-judge")).toBeUndefined();
      expect(ui.get("model-choices-empty-watch-judge")).toBeDefined();
    });
  });

  it("downloads a private model with its progress, and can stop", async () => {
    const now = withModels(modelsAnswer());
    tests.library
      .on("POST", "/admin/models/install", () => {
        now.models = modelsAnswer(
          {},
          {
            activeDownloads: [
              {
                modelId: "large-embed",
                progress: { downloadedBytes: 500_000_000, totalBytes: 2_000_000_000 },
              },
            ],
          },
        );
      })
      .on("POST", "/admin/models/cancel-download", () => {
        now.models = modelsAnswer();
      });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-embedder");
    expect(ui.get("model-choice-embedder-local/large-embed").props.subtitle).toBe(
      "2 GB to download",
    );
    await ui.act("model-choice-embedder-local/large-embed");
    await ui.act("model-reindex", "choose", "confirm");
    expect(ui.get("download-large-embed").props.value).toBe(0.25);
    expect(ui.get("downloading-large-embed").props).toMatchObject({
      kind: "working",
      message: "500 MB of 2 GB. Omnesis uses it once it’s here.",
    });
    await ui.act("download-cancel-large-embed");
    expect(tests.library.to("POST", "/admin/models/cancel-download")[0]!.body).toEqual({
      id: "large-embed",
    });
    expect(ui.find("download-large-embed")).toBeUndefined();
  });

  it("uses a private model once its download is here, also when the owner left the page", async () => {
    const now = withModels(modelsAnswer());
    const downloading = [
      { modelId: "large-embed", progress: { downloadedBytes: 1, totalBytes: 2_000_000_000 } },
    ];
    tests.library
      .on("POST", "/admin/models/install", () => {
        now.models = modelsAnswer({}, { activeDownloads: downloading });
      })
      .on("POST", "/admin/models/activate", {});
    const { ui, app } = await tests.open("ai");
    await ui.act("model-capability-embedder");
    await ui.act("model-choice-embedder-local/large-embed");
    await ui.act("model-reindex", "choose", "confirm");
    expect(ui.get("download-large-embed")).toBeDefined();
    app.nav.back();
    await ui.settle();
    now.models = modelsAnswer({}, { installed: [{ id: "small-embed" }, { id: "large-embed" }] });
    const used = () => tests.library.to("POST", "/admin/models/activate").map(({ body }) => body);
    await vi.waitFor(() => expect(used()).toHaveLength(1), { timeout: 5000 });
    expect(used()[0]).toMatchObject({ id: "large-embed", capability: "embedder" });
    expect(ui.find("model-reindex")).toBeUndefined();
  });

  it("says a model just chosen is starting until the library has loaded it", async () => {
    const now = withModels(
      modelsAnswer({}, { installed: [{ id: "small-embed" }, { id: "large-embed" }] }),
    );
    const chosen = (available: boolean) =>
      modelsAnswer(
        { assignments: { embedder: { kind: "local", catalogId: "large-embed" } } },
        {
          installed: [{ id: "small-embed" }, { id: "large-embed" }],
          assignmentDisplays: {
            embedder: { ...display("local", "Private model", "large-embed"), available },
          },
        },
      );
    tests.library.on("POST", "/admin/models/activate", () => {
      now.models = chosen(false);
    });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-embedder");
    await ui.act("model-choice-embedder-local/large-embed");
    await ui.act("model-reindex", "choose", "confirm");
    const kind = () => ui.get("model-current-embedder").props.kind;
    expect(kind()).toBe("working");
    now.models = chosen(true);
    await vi.waitFor(() => expect(kind()).toBe("ready"), { timeout: 5000 });
  });

  it("asks before preparing the whole library again for another search model", async () => {
    withModels(modelsAnswer({}, { installed: [{ id: "small-embed" }, { id: "large-embed" }] }));
    tests.library.on("POST", "/admin/models/activate", {});
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-embedder");
    await ui.act("model-choice-embedder-local/large-embed");
    await ui.act("model-reindex", "choose", "confirm");
    expect(tests.library.to("POST", "/admin/models/activate")[0]!.body).toEqual({
      id: "large-embed",
      role: "embed",
      capability: "embedder",
    });
  });

  it("shows the green shield on a service that can’t read what it receives", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    const badges = ui.get("ai-provider-preset-sealed").slots.get("trailing") ?? [];
    expect(badges.map(({ props }) => props)).toEqual([
      expect.objectContaining({ tone: "success", icon: { symbol: "shield" } }),
    ]);
    expect(ui.get("ai-provider-chatgpt").slots.get("trailing") ?? []).toEqual([]);
  });
});

describe("models that are part of macOS", () => {
  const speech = { id: "apple-speech", role: "transcriber", name: "Apple Speech" };
  const onMac = (runtime: object, inference = {}, more = {}) =>
    withModels(modelsAnswer({ nativeRuntimes: [{ ...speech, ...runtime }], ...inference }, more));

  it("come first for their own work, and are used without a question", async () => {
    onMac({ available: true });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-transcriber");
    const services = ui.get("model-backend-transcriber").props;
    expect(services.value).toBe("apple-speech");
    expect((services.options as { title: string }[])[0]!.title).toBe("Built into macOS");
    expect(ui.get("model-native-apple-speech").props.text).toContain("where the audio stays");
    await ui.act("model-choice-transcriber-apple-speech");
    expect(patches()).toEqual([{ inference: { assignments: { transcriber: "apple-speech" } } }]);
  });

  it("are not offered for other work", async () => {
    onMac({ available: true });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-agent");
    expect(serviceKeys(ui, "agent")).not.toContain("apple-speech");
    expect(ui.find("model-native-apple-speech")).toBeUndefined();
  });

  it("say what to install when they can’t run", async () => {
    onMac({ available: false, issue: "tools-missing" });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-transcriber");
    expect(serviceKeys(ui, "transcriber")).not.toContain("apple-speech");
    expect(ui.get("model-native-setup-apple-speech").props.text).toContain("run this in Terminal");
    const command = ui.get("model-native-command-apple-speech").props;
    expect(command.text).toBe("xcode-select --install");
    expect(command.copyTitle).toBe("Copy Command");
  });

  it("repeat the library’s reason when it is one this version doesn’t know", async () => {
    onMac({ available: false, issue: "new-issue", reason: "Restart the Mac first." });
    const { ui } = await tests.open("ai");
    await ui.act("model-capability-transcriber");
    expect(ui.get("model-native-setup-apple-speech").props.text).toBe("Restart the Mac first.");
    expect(ui.find("model-native-command-apple-speech")).toBeUndefined();
  });

  it("are named as part of macOS when in use, also once they can’t run", async () => {
    const used = { kind: "local", nativeRuntime: "apple-speech", catalogId: "apple-speech" };
    onMac(
      { available: false, issue: "macos-too-old" },
      { assignments: { transcriber: used } },
      {
        assignmentDisplays: {
          transcriber: { ...display("local", "Local", "Apple Speech"), available: false },
        },
      },
    );
    const { ui } = await tests.open("ai");
    expect(ui.get("model-capability-transcriber").props).toMatchObject({
      value: "Apple Speech · Built into macOS",
      status: { label: "Can’t run yet" },
    });
    await ui.act("model-capability-transcriber");
    expect(ui.get("model-current-transcriber").props).toMatchObject({
      kind: "attention",
      title: "Apple Speech can’t run yet",
    });
  });
});

describe("connecting a service", () => {
  /** Everything the application was told to draw, call or send, apart from one request. */
  const traces = (ui: Awaited<ReturnType<typeof tests.open>>["ui"]) =>
    ui.text() + JSON.stringify(ui.calls);

  it("types a key in a secret field, sends it once and forgets it", async () => {
    const now = withModels(modelsAnswer());
    let shownWhileSending = "";
    const { ui, app } = await tests.open("ai");
    tests.library.on("POST", "/admin/model-credentials/claude-key", async () => {
      await new Promise((resolve) => setImmediate(resolve));
      shownWhileSending = JSON.stringify(app.render());
      now.credentials = credentialsAnswer(true);
    });
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-credential-claude-key");
    const field = ui.get("model-credential-claude-key-apiKey");
    expect(field.props.input).toBe("secret");
    await ui.act("model-credential-claude-key-apiKey", "change", SECRET);
    expect(JSON.stringify(app.render())).toContain(SECRET);
    await ui.act("model-credential-save-claude-key");
    const sent = tests.library.to("POST", "/admin/model-credentials/claude-key");
    expect(sent.map(({ body }) => body)).toEqual([{ fields: { apiKey: SECRET } }]);
    expect(shownWhileSending).not.toBe("");
    expect(shownWhileSending).not.toContain(SECRET);
    expect(traces(ui)).not.toContain(SECRET);
  });

  it("empties the field and repeats nothing of the key when the library refuses it", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/model-credentials/claude-key", () => {
      throw Object.assign(refusal(400), { message: `The key ${SECRET} is not valid.` });
    });
    const { ui, app } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-credential-claude-key");
    await ui.act("model-credential-claude-key-apiKey", "change", SECRET);
    await ui.act("model-credential-save-claude-key");
    expect(ui.get("settings-problem").props.title).toBe(
      "Omnesis couldn’t connect Claude. Try again.",
    );
    expect(ui.get("model-credential-claude-key-apiKey").props.value).toBe("");
    expect(ui.get("model-credential-save-claude-key").props.disabled).toBe(true);
    expect(traces(ui) + JSON.stringify(app.render())).not.toContain(SECRET);
  });

  it("notices a key that isn’t one before sending it", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-credential-claude-key");
    await ui.act("model-credential-claude-key-apiKey", "change", "wrong");
    await ui.act("model-credential-save-claude-key");
    expect(ui.get("model-credential-claude-key-apiKey").props.error).toContain("Claude key");
    expect(tests.library.to("POST", "/admin/model-credentials/claude-key")).toEqual([]);
  });

  it("starts answering with the first service connected, and leaves a chosen model alone", async () => {
    const connected = {
      type: "http",
      url: "https://sealed.example.com/v1",
      status: "ready",
      hasApiKey: true,
      preset: "sealed",
      models: ["sealed-a", "sealed-b"],
      modelRoles: { "sealed-a": [], "sealed-b": ["agent"] },
    };
    const assigned = () =>
      patches().flatMap((patch) => {
        const { inference } = patch as { inference: { assignments?: unknown } };
        return inference.assignments ? [inference.assignments] : [];
      });
    for (const [chosen, expected] of [
      [undefined, [{ agent: "sealed/sealed-b" }]],
      ["acme-large", []],
    ] as const) {
      const before = chosen ? answeringModels() : modelsAnswer({ allowRemoteInference: true });
      const now = withModels(before);
      tests.library.on("POST", "/admin/inference/backends/sealed/probe", () => {
        const inference = before.inference as { backends: object };
        now.models = {
          ...before,
          inference: { ...inference, backends: { ...inference.backends, sealed: connected } },
        };
        return { ok: true };
      });
      const earlier = assigned().length;
      const { ui, app } = await tests.open("ai");
      await ui.act("ai-provider-more");
      await ui.act("ai-provider-preset-sealed");
      await ui.act("model-credential-sealed-apiKey", "change", SECRET);
      await ui.act("model-credential-save-sealed");
      expect(ui.find("ai-provider-preset-sealed")).toBeDefined();
      expect(assigned().slice(earlier)).toEqual(expected);
      await app.close();
    }
  });

  it("takes a service away again when it refused the key", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/inference/backends/sealed/probe", {
      ok: false,
      reason: "401 Unauthorized",
    });
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-preset-sealed");
    expect(ui.get("service-private")).toBeDefined();
    await ui.act("model-credential-sealed-apiKey", "change", SECRET);
    await ui.act("model-credential-save-sealed");
    expect(patches()).toEqual([]);
    await ui.act("ai-connect-confirm", "choose", "confirm");
    expect(ui.get("model-credential-sealed-apiKey").props.error).toContain(
      "didn’t accept that key",
    );
    expect(patches()[0]).toMatchObject({ inference: { allowRemoteInference: true } });
    expect(patches().at(-1)).toEqual({
      inference: { allowRemoteInference: false, backends: { sealed: null } },
    });
    expect(traces(ui)).not.toContain(SECRET);
  });

  it("leaves no service behind when trying it fails", async () => {
    withModels(modelsAnswer({ allowRemoteInference: true }));
    tests.library.on("POST", "/admin/inference/backends/sealed/probe", () => {
      throw refusal(502);
    });
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-preset-sealed");
    await ui.act("model-credential-sealed-apiKey", "change", SECRET);
    await ui.act("model-credential-save-sealed");
    expect(ui.get("settings-problem").props.title).toContain("couldn’t connect");
    expect(patches().at(-1)).toEqual({ inference: { backends: { sealed: null } } });
  });

  it("keeps what was typed when the owner declines to reach the service", async () => {
    withModels(modelsAnswer());
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-preset-sealed");
    await ui.act("model-credential-sealed-apiKey", "change", SECRET);
    await ui.act("model-credential-save-sealed");
    await ui.act("ai-connect-confirm", "choose", "cancel");
    expect(patches()).toEqual([]);
    expect(ui.get("model-credential-sealed-apiKey").props.value).toBe(SECRET);
  });

  it("replaces the key of a connected service, or keeps the old one", async () => {
    withModels(answeringModels());
    tests.library.on("POST", "/admin/inference/backends/acme/probe", { ok: true });
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-preset-acme");
    await ui.act("ai-provider-actions-acme", "choose", "replace");
    await ui.act("model-credential-acme-apiKey", "change", SECRET);
    await ui.act("model-credential-cancel-acme");
    expect(ui.get("ai-connected-acme")).toBeDefined();
    expect(patches()).toEqual([]);
    await ui.act("ai-provider-actions-acme", "choose", "replace");
    expect(ui.get("model-credential-acme-apiKey").props.value).toBe("");
    await ui.act("model-credential-acme-apiKey", "change", SECRET);
    await ui.act("model-credential-save-acme");
    expect(patches()).toHaveLength(1);
    expect(ui.get("ai-connected-acme").props.title).toBe("Acme AI is connected");
  });

  it("removes a connected service after asking, and sends no change to what used it", async () => {
    withModels(answeringModels());
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-preset-acme");
    await ui.act("ai-provider-actions-acme", "choose", "remove");
    expect(ui.get("ai-remove-confirm-acme").props.message).toContain(
      "Anything that used Acme AI stops until you choose another model.",
    );
    await ui.act("ai-remove-confirm-acme", "choose", "confirm");
    // Clearing a choice would hand that work to the model for answers.
    expect(patches()).toEqual([{ inference: { backends: { acme: null } } }]);
  });

  it("says that work is unavailable once its service is gone, with a way to choose", async () => {
    const gone = { kind: "unresolved", available: false, reason: "Unknown service: acme" };
    withModels({
      ...modelsAnswer({ assignments: { agent: gone } }),
      assignmentDisplays: {},
    });
    const { ui } = await tests.open("ai");
    expect(ui.get("ai-hero").props.kind).toBe("attention");
    expect(ui.get("model-capability-agent").props).toMatchObject({
      status: { kind: "attention", label: "Unavailable" },
    });
    expect(ui.get("model-capability-agent").props.value).toBeUndefined();
    await ui.act("model-capability-agent");
    expect(ui.get("model-current-agent").props).toMatchObject({
      title: "The chosen model can’t do this work",
      message: "Unknown service: acme. Choose another model below.",
    });
    expect(ui.get("model-choice-agent-none").props.title).toBe("Don’t use a model for this");
  });

  it("says a reason the library names plainly, and what to do", async () => {
    const gone = {
      kind: "unresolved",
      reason: 'Unknown backend "acme" in assignment "acme/acme-large"',
      reasonCode: "service_removed",
    };
    const noKey = {
      kind: "http",
      backendKey: "acme",
      model: "acme-large",
      available: false,
      reason: 'Acme needs an API key. Add it to the "acme" backend.',
      reasonCode: "api_key_missing",
    };
    withModels({
      ...modelsAnswer({ assignments: { agent: gone, embedder: noKey } }),
      assignmentDisplays: {
        embedder: { ...display("acme", "Acme AI", "acme-large"), available: false },
      },
    });
    const { app, ui } = await tests.open("ai");
    expect(ui.get("model-capability-embedder").props.status).toEqual({
      kind: "attention",
      label: "Unavailable",
    });
    await ui.act("model-capability-embedder");
    expect(ui.get("model-current-embedder").props).toMatchObject({
      title: "acme-large · Acme AI can’t be used right now",
      message: "The key for this service is missing. Add it again, or choose another model.",
    });
    app.nav.back();
    await ui.act("model-capability-agent");
    expect(ui.get("model-current-agent").props.message).toBe(
      "The service this used was removed. Choose another model.",
    );
  });

  it("connects a server of the owner’s own, and says which part is wrong", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/inference/backends/den/probe", {
      ok: false,
      reason: "connect timeout",
    });
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-server");
    await ui.act("server-name", "change", "acme");
    await ui.act("server-address", "change", "den.example.com");
    await ui.act("server-save");
    expect(ui.get("server-name").props.error).toContain("already has this name");
    expect(ui.get("server-address").props.error).toContain("http://");
    await ui.act("server-name", "change", "den");
    await ui.act("server-address", "change", "http://den.example.com:11434");
    await ui.act("server-key", "change", SECRET);
    await ui.act("server-save");
    await ui.act("ai-connect-confirm", "choose", "confirm");
    expect(patches()[0]).toEqual({
      inference: {
        allowRemoteInference: true,
        backends: { den: { type: "http", url: "http://den.example.com:11434", apiKey: SECRET } },
      },
    });
    expect(ui.get("server-address").props.error).toContain("couldn’t use this address");
    expect(traces(ui)).not.toContain(SECRET);
  });
});

describe("signing in to a plan", () => {
  it("shows the code, opens the page, and chooses a model when none was", async () => {
    const now = withModels(modelsAnswer());
    let finished = false;
    let finishing: boolean[] | undefined;
    tests.library
      .on("POST", "/admin/inference/codex/login", {
        status: "pending",
        verificationUri: "https://login.example.com/device",
        userCode: "ABCD-1234",
      })
      .on("GET", "/admin/inference/codex/login", () => ({
        flow: { status: finished ? "complete" : "pending" },
      }))
      .on("POST", "/admin/inference/codex/refresh", async () => {
        await ui.settle();
        // Nothing offers to sign in again while the library starts using the plan.
        finishing = [ui.find("chatgpt-finishing"), ui.find("chatgpt-sign-in")].map(Boolean);
        now.models = modelsAnswer({
          codex: { loggedIn: true, models: ["chat-1"], modelRoles: { "chat-1": ["agent"] } },
        });
      })
      .on("POST", "/admin/inference/codex/agent", {});
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-chatgpt");
    await ui.act("chatgpt-sign-in");
    expect(ui.get("chatgpt-waiting").props.kind).toBe("working");
    expect(ui.get("chatgpt-code").props.text).toBe("ABCD-1234");
    expect(ui.calls).toContainEqual({
      method: "openUrl",
      params: { url: "https://login.example.com/device" },
    });
    finished = true;
    await expect
      .poll(() => tests.library.to("POST", "/admin/inference/codex/agent").length, {
        timeout: 10_000,
      })
      .toBe(1);
    expect(finishing).toEqual([true, false]);
    expect(tests.library.to("POST", "/admin/inference/codex/agent")[0]!.body).toEqual({
      model: "chat-1",
    });
  }, 15_000);

  it("says when another device started a sign-in instead, and leaves that one alone", async () => {
    withModels(modelsAnswer());
    const flow = (id: string) => ({
      id,
      status: "pending",
      verificationUri: "https://login.example.com/device",
      userCode: "ABCD-1234",
    });
    tests.library
      .on("POST", "/admin/inference/codex/login", flow("here"))
      .on("GET", "/admin/inference/codex/login", { flow: flow("elsewhere") })
      .on("DELETE", "/admin/inference/codex/login", {});
    const { ui, app } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-chatgpt");
    await ui.act("chatgpt-sign-in");
    expect(ui.find("chatgpt-code")).toBeDefined();
    await vi.waitFor(() => expect(ui.find("chatgpt-ended")).toBeDefined(), { timeout: 10_000 });
    expect(ui.get("chatgpt-ended").props.message).toBe(
      "Another sign-in started. Start again to connect this computer.",
    );
    expect(ui.find("chatgpt-code")).toBeUndefined();
    expect(ui.find("chatgpt-sign-in")).toBeDefined();
    app.nav.back();
    await ui.settle();
    expect(tests.library.to("DELETE", "/admin/inference/codex/login")).toEqual([]);
  }, 15_000);

  it("ends the sign-in when the owner leaves the page", async () => {
    withModels(modelsAnswer());
    tests.library
      .on("POST", "/admin/inference/codex/login", {
        status: "pending",
        verificationUri: "https://login.example.com/device",
        userCode: "ABCD-1234",
      })
      .on("DELETE", "/admin/inference/codex/login", {});
    const { ui, app } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-chatgpt");
    await ui.act("chatgpt-sign-in");
    app.nav.back();
    await ui.settle();
    expect(tests.library.to("DELETE", "/admin/inference/codex/login")).toHaveLength(1);
  });

  it("never opens a sign-in page that isn’t secure", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/inference/codex/login", {
      status: "pending",
      verificationUri: "http://login.example.com/device",
      userCode: "ABCD-1234",
    });
    const { ui } = await tests.open("ai");
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-chatgpt");
    await ui.act("chatgpt-sign-in");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toEqual([]);
    expect(ui.get("settings-problem")).toBeDefined();
  });

  it("shows the command that signs in to the other plan, and says when it isn’t done", async () => {
    withModels(modelsAnswer());
    tests.library.on("POST", "/admin/inference/claude-code/refresh", {});
    const { ui } = await tests.open("ai", joined);
    await ui.act("ai-provider-more");
    await ui.act("ai-provider-claude-code");
    expect(ui.get("claude-code-sign-in").props.text).toBe("claude auth login");
    await ui.act("claude-code-check");
    expect(ui.get("claude-code-not-yet")).toBeDefined();
  });
});

describe("standing instructions", () => {
  const saved = { content: "Keep answers short.", updatedAt: 5, problem: null, maxBytes: 40 };

  it("saves what the owner wrote, and refuses text that is too long", async () => {
    withModels(modelsAnswer());
    tests.library
      .on("GET", "/admin/instructions", saved)
      .on("PUT", "/admin/instructions", ({ body }: { body: unknown }) => ({
        ...saved,
        ...(body as object),
        updatedAt: 6,
      }));
    const { ui } = await tests.open("ai");
    await ui.act("ai-instructions");
    await ui.act("instructions-editor", "change", "x".repeat(41));
    expect(ui.get("instructions-save").props.disabled).toBe(true);
    await ui.act("instructions-editor", "change", "I live in Lisbon.");
    await ui.act("instructions-save");
    expect(tests.library.to("PUT", "/admin/instructions")[0]!.body).toEqual({
      content: "I live in Lisbon.",
      expectedUpdatedAt: 5,
    });
    expect(ui.get("instructions-saved")).toBeDefined();
  });

  it("keeps the owner’s text when another device changed them first", async () => {
    withModels(modelsAnswer());
    tests.library.on("GET", "/admin/instructions", saved).on("PUT", "/admin/instructions", () => {
      throw refusal(409);
    });
    const { ui } = await tests.open("ai");
    await ui.act("ai-instructions");
    await ui.act("instructions-editor", "change", "Mine.");
    await ui.act("instructions-save");
    expect(ui.get("instructions-conflict")).toBeDefined();
    expect(ui.get("instructions-save").props.disabled).toBe(false);
  });
});

describe("privacy", () => {
  const reports = {
    enabled: true,
    acknowledged: true,
    forcedDisabled: false,
    runtimeAllowed: true,
  };

  it("lists what leaves the library, and stops it at once", async () => {
    withModels(answeringModels());
    tests.library.on("GET", "/admin/telemetry", reports);
    const { ui } = await tests.open("privacy");
    expect(ui.get("privacy-service-agent").props).toMatchObject({
      title: "May send information to Acme AI",
      subtitle: "Answers questions",
    });
    const names = ui.all().map(({ name }) => name);
    expect(names.indexOf("reports-toggle")).toBeLessThan(names.indexOf("privacy-summary"));
    await ui.act("privacy-remote", "change", false);
    expect(patches()).toEqual([{ inference: { allowRemoteInference: false } }]);
  });

  it("names each service once, with everything it is used for", async () => {
    const models = answeringModels();
    const inference = models.inference as { assignments: Record<string, object> };
    const displays = models.assignmentDisplays as Record<string, object>;
    const { agent } = inference.assignments;
    withModels({
      ...models,
      inference: {
        ...inference,
        assignments: { agent, transcriber: agent, embedder: { ...agent, available: false } },
      },
      assignmentDisplays: {
        agent: displays.agent,
        transcriber: displays.agent,
        embedder: displays.agent,
      },
    });
    const { ui } = await tests.open("privacy");
    const rows = ui
      .all()
      .filter(({ name }) => name?.startsWith("privacy-service-"))
      .map(({ props }) => props);
    expect(rows).toHaveLength(2);
    const [used, idle] = rows.toSorted((a, b) => (String(a.title) < String(b.title) ? 1 : -1));
    expect(used!.title).toBe("May send information to Acme AI");
    expect(String(used!.subtitle).split(" · ")).toHaveLength(2);
    expect(idle!.title).toBe("Acme AI · Unavailable");
  });

  it("asks before sending starts again", async () => {
    withModels(answeringModels({ allowRemoteInference: false }));
    const { ui } = await tests.open("privacy");
    expect(ui.find("privacy-service-agent")).toBeUndefined();
    await ui.act("privacy-remote", "change", true);
    expect(ui.get("privacy-remote-confirm").props.message).toContain("Acme AI");
    await ui.act("privacy-remote-confirm", "choose", "cancel");
    expect(patches()).toEqual([]);
  });

  it("turns installation reports off, and never shows a switch it had to guess", async () => {
    withModels(modelsAnswer());
    let now = reports;
    tests.library
      .on("GET", "/admin/telemetry", () => now)
      .on("PATCH", "/admin/config", () => {
        now = { ...reports, enabled: false };
      });
    const first = await tests.open("privacy");
    await first.ui.act("reports-toggle", "change", false);
    expect(patches()).toEqual([{ telemetry: { acknowledged: true, enabled: false } }]);
    tests.library.on("GET", "/admin/telemetry", () => {
      throw refusal(404);
    });
    const second = await tests.open("privacy");
    expect(second.ui.find("reports-toggle")).toBeUndefined();
  });

  it("lets the owner keep reports on without sending a choice that could undo another", async () => {
    withModels(modelsAnswer());
    tests.library.on("GET", "/admin/telemetry", { ...reports, acknowledged: false });
    const { ui } = await tests.open("privacy");
    await ui.act("reports-allow");
    expect(patches()).toEqual([{ telemetry: { acknowledged: true } }]);
  });
});
