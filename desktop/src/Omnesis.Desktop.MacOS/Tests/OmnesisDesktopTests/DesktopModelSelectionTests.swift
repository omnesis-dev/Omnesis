// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
@testable import OmnesisDesktop
import XCTest

final class DesktopModelSelectionTests: XCTestCase {
    func testOnlyAdvertisedRoleCapableModelsAppearAndUnsupportedSubscriptionsStayHidden() throws {
        let overview = ModelsOverview(assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(
            backends: [
                "saved-api": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: "https://model.example.com",
                    models: ["chat", "embed"],
                    modelRoles: ["chat": ["agent"], "embed": ["embedder"]]
                ),
                "unprobed": BackendStatus(type: "http", status: "probing", models: ["chat"], modelRoles: ["chat": ["agent"]]),
                "unsupported-subscription": BackendStatus(
                    type: "claude-code",
                    status: "unavailable",
                    models: ["do-not-offer"],
                    modelRoles: ["do-not-offer": ["agent"]]
                ),
            ],
            codex: CodexBackendStatus(
                configured: true,
                status: "unavailable",
                loggedIn: true,
                runtime: CodexRuntimeStatus(supported: false),
                models: ["do-not-offer"],
                modelRoles: ["do-not-offer": ["agent"]]
            ),
            assignments: [:]
        ), catalog: [], installed: [])
        let chat = DesktopModelSelection.choices(for: "agent", overview: overview)
        XCTAssertEqual(chat.map(\.id), ["saved-api/chat"])
        XCTAssertFalse(try XCTUnwrap(chat.first).onHost)
        XCTAssertEqual(DesktopModelSelection.choices(for: "embedder", overview: overview).map(\.id), ["saved-api/embed"])
    }

    /// A page lists what can be used, what can be downloaded, and what is connected without answering.
    func testEverythingAPageOffers() throws {
        func server(_ status: String, _ models: [String: [String]], preset: String? = nil) -> BackendStatus {
            BackendStatus(
                type: "http", status: status, url: "https://model.example.com", models: models.keys.sorted(), modelRoles: models, preset: preset
            )
        }
        let overview = ModelsOverview(
            assignmentDisplays: [:], capabilities: [],
            inference: InferenceOverview(backends: [
                "away": server("unreachable", [:]), "listed": server("ok", ["chat": ["agent"]]), "unlisted": server("ok", [:]),
            ], assignments: [:]),
            catalog: [
                CatalogEntry(kind: "gguf", id: "here", name: "Here", roles: ["agent"]),
                CatalogEntry(kind: "gguf", id: "there", name: "There", roles: ["agent"]),
            ],
            installed: [ManifestEntry(id: "here")]
        )
        let groups = DesktopModelSelection.offered(for: "agent", overview: overview)
        XCTAssertEqual(Set(groups.map(\.id)), ["local", "listed", "unlisted", "away"])
        let local = try XCTUnwrap(groups.first { $0.id == "local" })
        XCTAssertEqual(local.choices.map { $0.download == nil }, [true, false])
        XCTAssertEqual(local.recommended?.id, "local/here", "What is here comes before what must be downloaded")
        XCTAssertEqual(groups.filter { !$0.available }.map(\.id), ["away"])
        let unlisted = try XCTUnwrap(groups.first { $0.id == "unlisted" })
        XCTAssertFalse(unlisted.onHost)
        XCTAssertNil(unlisted.named("  "))
        let named = try XCTUnwrap(unlisted.named(" org/seven "))
        XCTAssertEqual(named.apply, .assign("unlisted/org/seven"))
        XCTAssertEqual(named.backend, "unlisted")
        XCTAssertFalse(named.onHost, "The person is asked before anything is sent there")
        XCTAssertNil(groups.first { $0.id == "listed" }?.unnamed)
        XCTAssertFalse(DesktopModelSelection.offered(for: "speech-to-speech", overview: overview).contains { $0.id == "unlisted" })
        XCTAssertTrue(DesktopAIProviderCatalog.isSilent("away", overview))
        XCTAssertEqual(
            DesktopAIProviderCatalog.connectedElsewhere(overview, roleProviders: []).map(\.name), ["away", "listed", "unlisted"]
        )
    }

    func testWatchJudgeCanOverrideAnIncompatibleAgentWithAnInstalledModel() {
        let judge = CapabilityMeta(role: "watch-judge", title: "Watch judge", description: "", icon: "bot", fallbackRole: "agent")
        let overview = ModelsOverview(
            assignmentDisplays: [:], capabilities: [judge],
            inference: InferenceOverview(
                backends: ["remote": BackendStatus(
                    type: "http", status: "ok", protocol: "responses", models: ["chat", "other"],
                    modelRoles: ["chat": ["agent", "watch-judge"], "other": ["agent"]]
                )],
                assignments: ["watch-judge": ResolvedAssignment(kind: "unresolved", reason: "Responses only")]
            ),
            catalog: [CatalogEntry(kind: "gguf", id: "example", name: "Example", roles: ["agent"])],
            installed: [ManifestEntry(id: "example")],
            modelSettings: ["watch-judge": ModelSettings(assignment: nil, values: ModelBehaviorValues())]
        )
        XCTAssertEqual(judge.modelChoiceLabel(in: overview), "The Agent model is unavailable for this capability.")
        XCTAssertEqual(judge.unresolvedModelReason(in: overview), "Responses only")
        XCTAssertEqual(DesktopModelSelection.allChoices(for: "watch-judge", overview: overview).map(\.id), ["local/example"])
        for role in ["privacy-reviewer", "background-agent", "watch-compiler", "entailment-verifier"] {
            XCTAssertEqual(Set(DesktopModelSelection.allChoices(for: role, overview: overview).map(\.id)),
                           ["local/example", "remote/chat", "remote/other"])
        }
    }

    func testModelsBuiltIntoMacOSAreOfferedFirstForTheirRoleOnlyWhileTheyCanRun() throws {
        func overview(available: Bool) -> ModelsOverview {
            ModelsOverview(assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(
                backends: ["saved-api": BackendStatus(
                    type: "http", status: "ok", url: "https://model.example.com",
                    models: ["speech"], modelRoles: ["speech": ["transcriber"]]
                )],
                assignments: [:],
                nativeRuntimes: [NativeRuntimeStatus(
                    id: "apple-speech", role: "transcriber", name: "Apple Speech", available: available,
                    issue: available ? nil : "macos-too-old"
                )]
            ), catalog: [], installed: [])
        }
        let choices = DesktopModelSelection.choices(for: "transcriber", overview: overview(available: true))
        XCTAssertEqual(choices.map(\.id), ["apple-speech", "saved-api/speech"])
        let speech = try XCTUnwrap(choices.first)
        XCTAssertTrue(speech.onHost)
        XCTAssertEqual(speech.apply, .assign("apple-speech"))
        let groups = DesktopModelSelection.groups(choices)
        let assigned = ResolvedAssignment(kind: "local", available: true, nativeRuntime: "apple-speech")
        XCTAssertEqual(DesktopModelSelection.selectedGroup(groups, selected: nil, assignment: assigned)?.id, "apple-speech")
        XCTAssertEqual(
            DesktopModelSelection.choices(for: "transcriber", overview: overview(available: false)).map(\.id), ["saved-api/speech"]
        )
        XCTAssertTrue(DesktopModelSelection.choices(for: "ocr", overview: overview(available: true)).isEmpty)
    }

    func testSavedSubscriptionCatalogDoesNotOverrideAdvertisedUnavailability() {
        for status in ["unreachable", "probing", "ok"] {
            let overview = ModelsOverview(assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(
                backends: [:],
                codex: CodexBackendStatus(
                    configured: true, status: status, loggedIn: true,
                    runtime: CodexRuntimeStatus(supported: true), models: ["fictional-chat"],
                    modelRoles: ["fictional-chat": ["agent"]]
                ), assignments: [:]
            ), catalog: [], installed: [])
            XCTAssertEqual(
                DesktopModelSelection.choices(for: "agent", overview: overview).map(\.id),
                status == "ok" ? ["codex/fictional-chat"] : []
            )
        }
    }

    func testOnlyActuallyInstalledLocalCatalogModelsCanBeReenabledWithoutDownloadingAnything() throws {
        let overview = ModelsOverview(
            assignmentDisplays: [:],
            capabilities: [],
            inference: InferenceOverview(backends: [:], assignments: [:]),
            catalog: [
                CatalogEntry(kind: "gguf", id: "installed-search", name: "Installed search model", roles: ["embed"]),
                CatalogEntry(kind: "gguf", id: "not-installed", name: "Not downloaded", roles: ["embed"]),
            ],
            installed: [ManifestEntry(id: "installed-search")]
        )
        let choices = DesktopModelSelection.choices(for: "embedder", overview: overview)
        XCTAssertEqual(choices.map(\.id), ["local/installed-search"])
        let choice = try XCTUnwrap(choices.first)
        XCTAssertTrue(choice.onHost)
        XCTAssertEqual(choice.apply, .activate("installed-search", "embed"))
    }

    // MARK: Services on a capability page

    private static func overview(chatGPTSignedIn: Bool) throws -> ModelsOverview {
        try JSONDecoder().decode(ModelsOverview.self, from: Data("""
        {
          "assignmentDisplays": {}, "capabilities": [], "installed": [],
          "catalog": [
            {"kind":"anthropic-api","id":"fictional-claude","name":"Fictional Claude","roles":["agent"],"recommended":true}
          ],
          "presets": [
            {"id":"openai","name":"OpenAI","defaultUrl":"https://api.example.com/v1","capabilities":["agent","embed"]},
            {"id":"google","name":"Google AI (Gemini)","defaultUrl":"https://ai.example.com/v1","capabilities":["agent"]},
            {"id":"voice","name":"Example Voice","defaultUrl":"https://voice.example.com/v1","capabilities":["transcribe"]},
            {"id":"saved","name":"Example Cloud","defaultUrl":"https://cloud.example.com/v1","capabilities":["agent","embed"],
             "knownModels":["cloud-large","cloud-small"]}
          ],
          "inference": {
            "allowRemoteInference": true, "assignments": {},
            "backends": {
              "saved": {"type":"http","status":"ok","url":"https://cloud.example.com/v1","preset":"saved",
                        "models":["cloud-small","cloud-large","cloud-embed"],
                        "modelRoles":{"cloud-small":["agent"],"cloud-large":["agent"],"cloud-embed":["embedder"]}}
            },
            "codex": {"type":"codex","configured":\(chatGPTSignedIn),"status":"ok","loggedIn":\(chatGPTSignedIn),
                      "runtime":{"source":"bundled","command":"codex","supported":true},
                      "models":["chat-5","chat-5-mini"],
                      "modelDetails":[{"id":"chat-5","name":"Chat 5"},{"id":"chat-5-mini","name":"Chat 5 mini","recommended":true}],
                      "modelRoles":{"chat-5":["agent"],"chat-5-mini":["agent"]}}
          }
        }
        """.utf8))
    }

    private static let claudeKey = """
    [{"fileKey":"anthropic","providerType":"anthropic","providerName":"Anthropic","configured":false,
      "spec":{"fields":[{"name":"apiKey","label":"API key","secret":true}]}}]
    """

    func testModelsAreGroupedOnePerServiceWithEachServicesRecommendation() throws {
        let groups = DesktopModelSelection.groups(DesktopModelSelection.choices(for: "agent", overview: try Self.overview(chatGPTSignedIn: true)))
        XCTAssertEqual(groups.map(\.provider), ["Example Cloud", "ChatGPT"])
        XCTAssertEqual(groups.map { $0.choices.map(\.model) }, [["cloud-small", "cloud-large"], ["Chat 5", "Chat 5 mini"]])
        XCTAssertEqual(groups.map { $0.recommended?.model }, ["cloud-large", "Chat 5 mini"], "The preset's first known model, the plan's pick")
        XCTAssertTrue(try XCTUnwrap(groups[1].recommended).recommended)
    }

    func testBackendSelectionDefaultsToTheAssignmentAndSeparatesConnectionsWithTheSameName() throws {
        let rows = ["first", "second"].map { backend in
            DesktopModelChoice(
                id: backend + "/family/chat", title: "Chat", onHost: false,
                apply: .assign(backend + "/family/chat"), provider: "Cloud", model: "Chat"
            )
        }
        let groups = DesktopModelSelection.groups(rows)
        let assignment = ResolvedAssignment(kind: "http", model: "family/chat", backendKey: "second")
        XCTAssertEqual(groups.map(\.provider), ["Cloud · first", "Cloud · second"])
        let active = try XCTUnwrap(DesktopModelSelection.selectedGroup(groups, selected: nil, assignment: assignment))
        XCTAssertEqual(active.id, "second")
        XCTAssertEqual(active.matching("FAMILY/").choices.map(\.id), ["second/family/chat"])
        XCTAssertEqual(DesktopModelSelection.selectedGroup(groups, selected: "first", assignment: assignment)?.id, "first")
        XCTAssertEqual(DesktopModelSelection.selectedGroup(groups, selected: "gone", assignment: assignment)?.id, "second")
    }

    func testRecentShortcutsUseCurrentBackendConsentAndSkipRemovedMismatchedOrDuplicateEntries() throws {
        let overview = try Self.overview(chatGPTSignedIn: true)
        let choices = DesktopModelSelection.allChoices(for: "agent", overview: overview)
        let local = DesktopModelChoice(id: "local/demo", title: "Demo", onHost: true, apply: .activate("demo", "agent"))
        let groups = DesktopModelSelection.groups(choices + [local])
        let entries = try JSONDecoder().decode([RecentModelEntry].self, from: Data("""
        [
          {"assignment":"gone/model","providerId":"old","providerLabel":"Old","modelName":"Old","apply":{"type":"assign","value":"gone/model"}},
          {"assignment":"codex/chat-5","providerId":"local","providerLabel":"Old","modelName":"Old","apply":{"type":"assign","value":"codex/chat-5"}},
          {"assignment":"saved/cloud-large","providerId":"saved","providerLabel":"Cloud","modelName":"Large","apply":{"type":"assign","value":"other/id"}},
          {"assignment":"local/demo","providerId":"local","providerLabel":"Local","modelName":"Demo",
           "apply":{"type":"activate","catalogId":"demo","catalogRole":"agent"}}
        ]
        """.utf8))
        let recent = DesktopModelSelection.recent(entries + entries, groups: groups)
        XCTAssertEqual(recent.map(\.id), ["codex/chat-5", "local/demo"])
        XCTAssertEqual(recent.first?.provider, "ChatGPT")
        XCTAssertEqual(recent.map(\.onHost), [false, true])
        XCTAssertEqual(recent.last?.apply, .activate("demo", "agent"))
        XCTAssertEqual(DesktopModelSelection.recent(entries, groups: []), [])
    }

    func testAnotherServiceListsOnlyUnconnectedServicesThatCanDoTheWork() throws {
        let credentials = try JSONDecoder().decode([ModelCredentialEntry].self, from: Data(Self.claudeKey.utf8))
        let signedOut = try Self.overview(chatGPTSignedIn: false)
        func names(_ role: String, _ overview: ModelsOverview) -> [String] {
            DesktopAIProviderCatalog.connectable(for: role, overview: overview, credentials: credentials, libraryOnThisMac: true).map(\.name)
        }
        // Connected services are listed with their models instead; each listed service can do the work.
        XCTAssertEqual(names("agent", signedOut), ["ChatGPT", "Claude", "OpenAI", "Gemini"])
        XCTAssertEqual(names("agent", try Self.overview(chatGPTSignedIn: true)), ["Claude", "OpenAI", "Gemini"])
        XCTAssertEqual(names("embedder", signedOut), ["OpenAI"])
        XCTAssertEqual(names("transcriber", signedOut), ["Example Voice"])
        XCTAssertEqual(names("ocr", signedOut), ["ChatGPT"])
    }

    func testAConnectedServiceIsFoundUnderTheHeadingItsModelsUse() throws {
        let overview = try Self.overview(chatGPTSignedIn: true)
        let groups = Set(DesktopModelSelection.groups(DesktopModelSelection.choices(for: "agent", overview: overview)).map(\.provider))
        let chatGPT = DesktopAIProvider(kind: .chatGPT, name: "ChatGPT", detail: "", brandId: "openai", symbol: "")
        let saved = DesktopAIProvider(kind: .preset(id: "saved"), name: "Example Cloud", detail: "", brandId: "", symbol: "")
        XCTAssertTrue(groups.contains(DesktopAIProviderCatalog.groupName(for: chatGPT, overview: overview)))
        XCTAssertTrue(groups.contains(DesktopAIProviderCatalog.groupName(for: saved, overview: overview)))
        let gemini = DesktopAIProvider(kind: .preset(id: "google"), name: "Gemini", detail: "", brandId: "", symbol: "")
        XCTAssertEqual(DesktopAIProviderCatalog.groupName(for: gemini, overview: overview), "Google AI")
    }

    func testModelsTheServiceDoesNotSuggestAreKeptAsOthersToUseAnyway() throws {
        let overview = ModelsOverview(assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(
            backends: [
                "saved-api": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: "https://model.example.com",
                    models: ["chat", "embed", "Vision"],
                    modelRoles: ["chat": ["agent"], "embed": ["embedder"], "Vision": ["ocr"]]
                ),
                "offline": BackendStatus(
                    type: "http", status: "unreachable", url: "https://other.example.com",
                    models: ["far"], modelRoles: ["far": ["embedder"]]
                ),
            ],
            codex: nil,
            assignments: [:]
        ), catalog: [], installed: [])
        let all = DesktopModelSelection.allChoices(for: "agent", overview: overview)
        XCTAssertEqual(all.map(\.id), ["saved-api/chat", "saved-api/embed", "saved-api/Vision"])
        XCTAssertEqual(all.map(\.typical), [true, false, false])
        let groups = DesktopModelSelection.groups(all)
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups[0].choices.map(\.model), ["chat"])
        XCTAssertEqual(groups[0].others.map(\.model), ["embed", "Vision"])
        XCTAssertEqual(groups[0].recommended?.model, "chat", "Only a suggested model is recommended")
        XCTAssertEqual(groups[0].matching(" visiON ").others.map(\.model), ["Vision"])
        XCTAssertTrue(groups[0].matching("embed").choices.isEmpty)
        XCTAssertEqual(DesktopModelOtherChoices.showTitle(1), "Show 1 Other Model")
        XCTAssertEqual(DesktopModelOtherChoices.showTitle(2), "Show 2 Other Models")
        XCTAssertEqual(DesktopModelSelection.allChoices(for: "speech-to-speech", overview: overview), [], "No other model can hold a call")
    }
}
