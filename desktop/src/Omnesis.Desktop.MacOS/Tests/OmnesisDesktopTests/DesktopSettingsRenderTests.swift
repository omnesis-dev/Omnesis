// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders every Settings tab and AI page in light and dark with invented data, and checks that each
/// one says plainly where things stand. The PNGs are written for review.
@MainActor
final class DesktopSettingsRenderTests: XCTestCase {
    private let size = CGSize(width: 860, height: 900)

    /// Invented logo shapes, one per catalog id, standing in for what `/model-logos/<id>.svg` serves.
    private static let logos: [String: String] = [
        "openai": #"<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="3"/>"#,
        "anthropic": #"<path d="M12 3 L21 21 H3 Z" fill="currentColor"/>"#,
        "google": #"<rect x="4" y="4" width="16" height="16" rx="4" fill="currentColor"/>"#,
        "groq": #"<path d="M4 12 H20 M12 4 V20" stroke="currentColor" stroke-width="4"/>"#,
        "mistral": #"<path d="M3 5 H21 V9 H3 Z M3 15 H21 V19 H3 Z" fill="currentColor"/>"#,
    ]

    override func setUp() async throws {
        try await super.setUp()
        for (id, shape) in Self.logos {
            let svg = #"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">"# + shape + "</svg>"
            XCTAssertNotNil(DesktopProviderMarkCache.store(id, svg: Data(svg.utf8)), "The \(id) logo must decode as SVG")
        }
    }

    func testLogoIdsFollowTheCatalogAndBuiltInRuntimesKeepTheirSymbol() {
        XCTAssertEqual(DesktopProviderMark.logoId("codex"), "openai", "A ChatGPT plan carries OpenAI's logo")
        XCTAssertEqual(DesktopProviderMark.logoId("claude-code"), "anthropic")
        XCTAssertEqual(DesktopProviderMark.logoId("google"), "google")
        for runtime in ["", "local", "replay", "typesafe", "http", "none"] {
            XCTAssertNil(DesktopProviderMark.logoId(runtime), runtime)
        }
        XCTAssertTrue(DesktopProviderMarkCache.cached("openai")?.isTemplate == true, "Logos are drawn in the page's ink colour")
    }

    func testLibraryLocationDistinguishesRemoteStorageFromThisMac() {
        XCTAssertNil(DesktopState(phase: .ready, mode: "home").remoteLibraryLabel)
        XCTAssertNil(DesktopState(phase: .waiting).remoteLibraryLabel)
        XCTAssertEqual(DesktopState(phase: .ready, mode: "joined").remoteLibraryLabel, "Library on another computer")
        let remote = DesktopState(phase: .ready, mode: "joined", homeName: "Studio", collecting: true)
        XCTAssertEqual(remote.remoteLibraryLabel, "Remote library · Studio")
    }

    // MARK: Fixtures

    private static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private static let capabilities = """
    [
      {"role":"agent","title":"Answers","description":"Answers questions.","icon":"chat"},
      {"role":"embedder","title":"Search","description":"Finds related information.","icon":"search"},
      {"role":"ocr","title":"Images","description":"Reads images.","icon":"image"},
      {"role":"transcriber","title":"Voice","description":"Transcribes voice.","icon":"mic"}
    ]
    """

    private static let presets = """
    [
      {"id":"openai","name":"OpenAI","modelsDevId":"openai","defaultUrl":"https://api.example.com/v1","knownModels":["fictional-large","fictional-small"],
       "capabilities":["agent","embed"]},
      {"id":"google","name":"Google AI","modelsDevId":"google","defaultUrl":"https://ai.example.com/v1","knownModels":["fictional-gemini"],
       "capabilities":["agent"]},
      {"id":"groq","name":"Groq","defaultUrl":"https://groq.example.com/v1"},
      {"id":"mistral","name":"Mistral","defaultUrl":"https://mistral.example.com/v1"},
      {"id":"ollama","name":"Ollama","kind":"local","defaultUrl":"http://127.0.0.1:11434/v1"}
    ]
    """

    private static let catalog = """
    [
      {"kind":"gguf","id":"fictional-local-4b","name":"Fictional Local 4B","roles":["agent"],"sizeBytes":2600000000,"recommended":true},
      {"kind":"anthropic-api","id":"fictional-claude-large","name":"Fictional Claude Large","roles":["agent"]},
      {"kind":"anthropic-api","id":"fictional-claude-small","name":"Fictional Claude Small","roles":["agent"]}
    ]
    """

    private static func overview(chatGPTSignedIn: Bool, answering: Bool) throws -> ModelsOverview {
        let displays = answering ? """
        {"agent":{"providerId":"codex","providerLabel":"Codex","modelName":"fictional-chat-5","available":true,"configured":true},
         "embedder":{"providerId":"local","providerLabel":"On this Mac","modelName":"fictional-embed","available":true,"configured":true}}
        """ : "{}"
        let assignments = answering ? """
        {"agent":{"kind":"codex","available":true,"model":"fictional-chat-5"},
         "embedder":{"kind":"local","available":true,"model":"fictional-embed"}}
        """ : "{}"
        let installed = answering ? #"[{"id":"fictional-local-4b"}]"# : "[]"
        return try decode(ModelsOverview.self, """
        {
          "assignmentDisplays": \(displays),
          "capabilities": \(capabilities),
          "inference": {
            "backends": {},
            "assignments": \(assignments),
            "allowRemoteInference": \(answering),
            "codex": {
              "type":"codex","configured":\(chatGPTSignedIn),"status":"ok","loggedIn":\(chatGPTSignedIn),
              "runtime":{"source":"bundled","command":"codex","supported":true},
              "models":["fictional-chat-5","fictional-chat-5-mini"],
              "modelRoles":{"fictional-chat-5":["agent","privacy-reviewer"],"fictional-chat-5-mini":["agent"]}
            }
          },
          "catalog": \(catalog),
          "installed": \(installed),
          "presets": \(presets)
        }
        """)
    }

    private static func credentials() throws -> [ModelCredentialEntry] {
        try decode([ModelCredentialEntry].self, """
        [{"fileKey":"anthropic","providerType":"anthropic","providerName":"Anthropic","configured":false,
          "spec":{"fields":[{"name":"apiKey","label":"API key","secret":true}]}}]
        """)
    }

    private func store(mode: String = "home") throws -> DesktopStore {
        let store = DesktopStore.preview()
        store.state = try Self.decode(DesktopState.self, """
        {"phase":"ready","mode":"\(mode)","encrypted":true,"homeName":"Maya’s Mac mini",
         "connection":{"url":"https://gateway.example.com","token":"fixture-only"}}
        """)
        return store
    }

    private func render(_ view: some View, store: DesktopStore, name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(store),
            name: "settings-render-" + name, size: size, validate: validate
        )
    }

    private func text(_ value: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.contains(value, in: view)
    }

    // MARK: AI

    func testSetupShowsChatGPTAndOtherOptionsTogether() async throws {
        let store = try store()
        let overview = try Self.overview(chatGPTSignedIn: false, answering: false)
        try await render(DesktopSetupChecklist(loadStatus: false, initialOverview: overview), store: store, name: "setup-chatgpt") { view in
            XCTAssertTrue(try self.text("Sign In with ChatGPT", in: view))
            XCTAssertTrue(try self.text("Other Options", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("setup-models", in: view))
            XCTAssertFalse(try self.text("Codex", in: view))
        }
    }

    private func exercise<Content: View>(
        _ page: (DesktopStore) throws -> Content, check: (NSView) async throws -> Void
    ) async throws {
        let store = try store()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StoreRefreshFixtureProtocol.self]
        let connection = try Self.decode(DesktopConnection.self, #"{"url":"http://localhost","token":"fixture-token"}"#)
        let session = URLSession(configuration: config)
        defer {
            session.invalidateAndCancel()
            _ = StoreRefreshFixtureProtocol.take()
        }
        store.api = try DesktopAPI(connection: connection, sessionOverride: session)
        let content = try page(store)
        let hosting = NSHostingView(rootView: NavigationStack { content }.environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 900)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await check(hosting)
    }

    private func waitFor(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while !condition() {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(25))
        }
    }

    private func next(_ method: String, _ path: String) async throws -> StoreRefreshFixtureProtocol {
        try await waitFor { StoreRefreshFixtureProtocol.paths.contains(path) }
        let requests = StoreRefreshFixtureProtocol.take()
        XCTAssertEqual(requests.count, 1, "Only the expected operation may run")
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.request.url?.path, path)
        XCTAssertEqual(request.request.httpMethod, method)
        return request
    }

    func testSetupSignsInAndAssignsTheRecommendedAnswerModel() async throws {
        try await signIn(competingChoice: false)
    }

    func testSetupRespectsAChoiceMadeElsewhereDuringSignIn() async throws {
        try await signIn(competingChoice: true)
    }

    func testSetupDoesNotCompleteAnotherDevicesSignIn() async throws {
        try await signIn(competingChoice: false, replaced: true)
    }

    private func signIn(competingChoice: Bool, replaced: Bool = false) async throws {
        let overview = try Self.overview(chatGPTSignedIn: false, answering: false)
        try await exercise { _ in
            DesktopSetupChecklist(loadStatus: false, initialOverview: overview)
        } check: { hosting in
            try await waitFor { (try? DesktopAccessibilityDriver.element("ai-hero-sign-in", in: hosting)) != nil }
            let path = "/admin/inference/codex/login"
            XCTAssertFalse(StoreRefreshFixtureProtocol.paths.contains(path))
            try DesktopAccessibilityDriver.press("ai-hero-sign-in", in: hosting)
            try await next("POST", path).reply(#"{"id":"example","status":"pending","userCode":"ABCD-1234"}"#)
            try await waitFor { (try? self.text("ABCD-1234", in: hosting)) == true }
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-cancel", in: hosting))
            if replaced {
                try await next("GET", path).reply(#"{"flow":{"id":"elsewhere","status":"complete"}}"#)
                try await waitFor { (try? self.text("Another sign-in started", in: hosting)) == true }
                XCTAssertTrue(StoreRefreshFixtureProtocol.paths.isEmpty)
                return
            }
            try await next("GET", path).reply(#"{"flow":{"id":"example","status":"complete"}}"#)
            try await next("POST", "/admin/inference/codex/refresh").reply(DesktopConnectionsTests.chatGPTStatus)
            let choice = try await next("POST", "/admin/inference/codex/agent")
            let body = try DesktopConnectionsTests.body(choice.request)
            XCTAssertEqual(body["model"] as? String, "fictional-chat")
            choice.reply("{}", status: competingChoice ? 409 : 200)
            try await next("GET", "/admin/models").reply(DesktopConnectionsTests.answerOverview(competingChoice ? "local" : "codex"))
            try await next("GET", "/admin/model-credentials").reply(#"{"items":[]}"#)
            let expected = competingChoice ? "still fictional-local" : "Answering with fictional-chat"
            try await waitFor { (try? self.text(expected, in: hosting)) == true }
            XCTAssertFalse(StoreRefreshFixtureProtocol.paths.contains("/admin/config"))
        }
    }

    func testReportingNoticeAndPrivacySwitch() async throws {
        let store = try store()
        for enabled in [false, true] {
            let status = DesktopInstallationReporting.Status(enabled: enabled, acknowledged: false, forcedDisabled: false, runtimeAllowed: true)
            try await render(DesktopInstallationReporting(context: nil, initial: status), store: store, name: "reporting-\(enabled)") { view in
                let action = enabled ? "reports-disable" : "reports-toggle"
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(action, in: view))
            }
        }
    }

    func testReportingNoticeNeverReenablesReportsDisabledElsewhere() async throws {
        for disable in [true, false] {
            try await exercise { store in
                DesktopInstallationReporting(context: store.apiContext)
            } check: { hosting in
                let path = "/admin/telemetry"
                try await next("GET", path).reply(#"{"enabled":true,"acknowledged":false,"forcedDisabled":false,"runtimeAllowed":true}"#)
                let action = disable ? "reports-disable" : "reports-allow"
                try await waitFor { (try? DesktopAccessibilityDriver.element(action, in: hosting)) != nil }
                try DesktopAccessibilityDriver.press(action, in: hosting)
                let change = try await next("PATCH", "/admin/config")
                let body = try DesktopConnectionsTests.body(change.request)
                let patch = try XCTUnwrap(body["telemetry"] as? [String: Bool])
                XCTAssertEqual(patch, disable ? ["enabled": false, "acknowledged": true] : ["acknowledged": true])
                change.reply(#"{"ok":true}"#)
                try await next("GET", path).reply(#"{"enabled":false,"acknowledged":true,"forcedDisabled":false,"runtimeAllowed":true}"#)
                try await waitFor { (try? DesktopAccessibilityDriver.element("reports-toggle", in: hosting)) != nil }
            }
        }
    }

    func testAIWithNoModelSaysWhatToDoAndOffersTheServicesPeopleHave() async throws {
        let store = try store()
        try await render(
            DesktopModelsView(
                initialOverview: Self.overview(chatGPTSignedIn: false, answering: false),
                initialCredentials: Self.credentials(), loadModels: false
            ),
            store: store, name: "ai-no-model"
        ) { view in
            XCTAssertTrue(try self.text("Sign In with ChatGPT", in: view))
            XCTAssertTrue(try self.text("No API key needed", in: view))
            XCTAssertTrue(try self.text("relevant information from your library", in: view))
            for action in ["ai-hero-sign-in", "ai-provider-preset-openai", "ai-provider-credential-anthropic",
                           "ai-provider-preset-google", "ai-provider-more"] {
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(action, in: view), action)
            }
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-provider-chatgpt", in: view))
            XCTAssertTrue(try self.text("OpenAI API key", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-provider-local", in: view))
            XCTAssertTrue(try self.text("Not set up", in: view))
            XCTAssertFalse(try self.text("Other model choices", in: view))
        }
    }

    func testRestoredServicesKeepTheirChoicesInsteadOfStartingChatGPT() async throws {
        let store = try store()
        store.reviewModelsAfterRestore = true
        try await render(
            DesktopModelsView(initialOverview: Self.overview(chatGPTSignedIn: false, answering: false), loadModels: false),
            store: store, name: "ai-restored-options"
        ) { view in
            XCTAssertTrue(try self.text("kept after restoring", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-hero-sign-in", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-provider-chatgpt", in: view))
        }
    }

    func testAIWithNoProvidersSkipsTheEmptyGrid() async throws {
        let overview = try Self.decode(ModelsOverview.self, """
        {"assignmentDisplays":{},"capabilities":\(Self.capabilities),"inference":{"backends":{},"assignments":{}},
         "catalog":[],"installed":[],"presets":[]}
        """)
        try await render(DesktopModelsView(initialOverview: overview, loadModels: false), store: store(), name: "ai-no-services") { view in
            XCTAssertTrue(try self.text("What AI does in Omnesis", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-hero-sign-in", in: view))
            XCTAssertFalse(try self.text("Connect a service you already use", in: view))
        }
    }

    func testAIReadyWithChatGPTShowsItsModelInTheAnswersRowAndNoNotice() async throws {
        let store = try store()
        try await render(
            DesktopModelsView(
                initialOverview: Self.overview(chatGPTSignedIn: true, answering: true),
                initialCredentials: Self.credentials(), loadModels: false
            ),
            store: store, name: "ai-ready-chatgpt"
        ) { view in
            let answers = try DesktopAccessibilityDriver.element("model-capability-agent", in: view)
            XCTAssertTrue(try XCTUnwrap(answers.accessibilityTextValue()).contains("fictional-chat-5 · ChatGPT"))
            let chatGPT = try DesktopAccessibilityDriver.element("ai-provider-chatgpt", in: view)
            XCTAssertEqual(chatGPT.accessibilityTextValue(), "Connected")
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-hero", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-hero-change", in: view))
        }
    }

    func testProviderGridListsEveryServiceWithSearch() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(
            context: nil, overview: Self.overview(chatGPTSignedIn: false, answering: false), credentials: Self.credentials()
        )
        let others = try DesktopAIProviderCatalog.more(Self.overview(chatGPTSignedIn: false, answering: false),
                                                   credentials: Self.credentials(), libraryOnThisMac: false)
        XCTAssertEqual(others.last?.kind, .local)
        XCTAssertEqual(others.last?.detail, "Run a model on your library computer")
        try await render(DesktopAIMoreServicesPage(model: model), store: store, name: "ai-other-services") { view in
            XCTAssertTrue(try self.text("Local inference", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-provider-local", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("ai-provider-preset-openai", in: view))
        }
        try await render(DesktopAIMoreServicesPage(model: model, includeFeatured: true), store: store, name: "ai-provider-grid") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-services-search", in: view))
            for tile in ["ai-provider-preset-groq", "ai-provider-preset-mistral", "ai-provider-chatgpt",
                         "ai-provider-credential-anthropic", "ai-provider-preset-openai", "ai-provider-preset-google"] {
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element(tile, in: view), tile)
            }
        }
    }

    func testAPIKeyPageShowsOneFieldTheRecommendedModelAndAPlainError() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: false, answering: false))
        let provider = DesktopAIProvider(kind: .preset(id: "openai"), name: "OpenAI", detail: "OpenAI API key", brandId: "openai", symbol: "key.fill")
        try await render(
            DesktopAIKeyPage(
                provider: provider, target: .preset("openai"), model: model,
                initialKey: "invented-key-0000", initialProblem: "OpenAI didn’t accept that key. Check it and try again."
            ),
            store: store, name: "ai-key-error"
        ) { view in
            XCTAssertTrue(try self.text("Connect OpenAI", in: view))
            XCTAssertTrue(try self.text("didn’t accept that key", in: view))
            let picker = try DesktopAccessibilityDriver.element("ai-key-model-openai", in: view)
            XCTAssertTrue(picker.accessibilityTextValue()?.contains("(recommended)") == true)
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-credential-save-openai", in: view))
        }
    }

    /// OpenAI connected with a key and answering with its smaller model.
    private static func connectedOpenAI() throws -> ModelsOverview {
        try decode(ModelsOverview.self, """
        {
          "assignmentDisplays": {"agent":{"providerId":"openai","providerLabel":"OpenAI","modelName":"fictional-small","available":true,"configured":true}},
          "capabilities": \(capabilities),
          "inference": {
            "backends": {"openai":{"type":"http","status":"ok","url":"https://api.example.com/v1","models":["fictional-large","fictional-small"],
                                   "hasApiKey":true,"preset":"openai"}},
            "assignments": {"agent":{"kind":"http","available":true,"model":"fictional-small","backendKey":"openai"}},
            "allowRemoteInference": true
          },
          "catalog": \(catalog),
          "installed": [],
          "presets": \(presets)
        }
        """)
    }

    func testAConnectedServiceShowsOnlyItsCardAndModelUntilTheKeyIsReplaced() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.connectedOpenAI())
        let provider = DesktopAIProvider(kind: .preset(id: "openai"), name: "OpenAI", detail: "OpenAI API key", brandId: "openai", symbol: "key.fill")
        try await render(
            DesktopAIKeyPage(provider: provider, target: .preset("openai"), model: model),
            store: store, name: "ai-key-connected"
        ) { view in
            XCTAssertTrue(try self.text("OpenAI is connected", in: view))
            XCTAssertTrue(try self.text("Answering with fictional-small", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-credential-openai-apiKey", in: view), "No key field until Replace Key…")
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-credential-save-openai", in: view))
            XCTAssertFalse(try self.text("Replace the key", in: view))
            XCTAssertFalse(try self.text("Connected.", in: view), "The card is the only confirmation")
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-provider-actions-openai", in: view))
            let picker = try DesktopAccessibilityDriver.element("ai-key-model-openai", in: view)
            XCTAssertTrue(picker.accessibilityTextValue()?.contains("fictional-small") == true, "The model in use stays reachable")
        }
        try await render(
            DesktopAIKeyPage(provider: provider, target: .preset("openai"), model: model, replacing: true),
            store: store, name: "ai-key-replacing"
        ) { view in
            XCTAssertTrue(try self.text("Replace the key", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-credential-openai-apiKey", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-credential-save-openai", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-credential-cancel-openai", in: view))
            XCTAssertFalse(try self.text("OpenAI is connected", in: view))
        }
    }

    func testChatGPTSignInInProgressShowsTheCodeAndWaitsByItself() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: false, answering: false))
        let flow = try Self.decode(CodexLoginFlow.self, """
        {"id":"invented-flow","status":"pending","verificationUri":"https://auth.example.com/device","userCode":"ABCD-1234"}
        """)
        try await render(DesktopChatGPTSignInPage(model: model, initialFlow: flow), store: store, name: "ai-chatgpt-waiting") { view in
            XCTAssertTrue(try self.text("Waiting for you to sign in", in: view))
            XCTAssertTrue(try self.text("ABCD-1234", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-cancel", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-open-page", in: view))
            XCTAssertFalse(try self.text("Check Again", in: view))
        }
    }

    func testSignedInToChatGPTButNotAnsweringOffersToUseIt() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: true, answering: false))
        try await render(DesktopChatGPTSignInPage(model: model), store: store, name: "ai-chatgpt-signed-in") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-signed-in", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-use-for-answers", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chatgpt-actions", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chatgpt-signing-out", in: view))
        }
    }

    func testActiveChatGPTPlanReportsTheActualModelWithoutOfferingToSetItAgain() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: true, answering: true))
        try await render(DesktopChatGPTSignInPage(model: model), store: store, name: "ai-chatgpt-active") { view in
            XCTAssertTrue(try self.text("Answering with fictional-chat-5.", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chatgpt-use-for-answers", in: view))
        }
    }

    func testSignedInPlanWithoutAnAnswerModelDoesNotOfferAnEmptySwitch() async throws {
        let store = try store()
        let status = CodexBackendStatus(
            configured: true, status: "ok", loggedIn: true, runtime: CodexRuntimeStatus(supported: true),
            models: ["fictional-reader"], modelRoles: ["fictional-reader": ["ocr"]]
        )
        let overview = ModelsOverview(
            assignmentDisplays: [:], capabilities: [], inference: InferenceOverview(backends: [:], codex: status, assignments: [:]),
            catalog: [], installed: []
        )
        let model = DesktopAISettingsModel(context: nil, overview: overview)
        XCTAssertNil(model.chatGPTRecommendation)
        XCTAssertEqual(model.readiness?.state, .notSet)
        try await render(DesktopChatGPTSignInPage(model: model), store: store, name: "ai-chatgpt-no-model") { view in
            XCTAssertTrue(try self.text("No ChatGPT model is available for answers right now.", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("chatgpt-use-for-answers", in: view))
        }
    }

    func testCapabilityPageShowsWhatIsInUseAndTheChoices() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: true, answering: true))
        try await render(DesktopModelCapabilityPage(role: "agent", model: model), store: store, name: "ai-capability-answers") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-current-agent", in: view))
            XCTAssertTrue(try self.text("Using fictional-chat-5 · ChatGPT", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-choice-agent-none", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-backend-agent", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-group-agent-Private model", in: view))
            XCTAssertFalse(try self.text("Sends information to", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-group-agent-ChatGPT", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-choice-agent-codex/fictional-chat-5-mini", in: view))
            XCTAssertTrue(try self.text("Use another AI service", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-connect-agent-preset-openai", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-connect-agent-chatgpt", in: view), "ChatGPT is connected")
        }
    }

    func testAgentModelDefaultsAndOverrides() async throws {
        let store = try store()
        let capabilities = [
            ("privacy-reviewer", "Privacy reviewer"), ("background-agent", "Brain agent"), ("watch-compiler", "Watch compiler"),
            ("watch-judge", "Watch judge"), ("entailment-verifier", "Entailment verifier"),
        ].map { CapabilityMeta(role: $0.0, title: $0.1, description: "Fictional background work.", icon: "bot", fallbackRole: "agent") }
        let base = try Self.overview(chatGPTSignedIn: true, answering: true)
        for overridden in [false, true] {
            var displays = base.assignmentDisplays
            var assignments = base.inference.assignments
            var settings: [String: ModelSettings] = [:]
            let name = overridden ? "fictional-chat-5-mini" : "fictional-chat-5"
            for capability in capabilities {
                displays[capability.role] = ModelDisplay(providerId: "codex", providerLabel: "Codex", modelName: name, available: true, configured: true)
                assignments[capability.role] = ResolvedAssignment(kind: "codex", available: true, model: name)
                settings[capability.role] = ModelSettings(assignment: overridden ? "codex/" + name : nil, values: ModelBehaviorValues())
            }
            let overview = ModelsOverview(
                assignmentDisplays: displays, capabilities: [try XCTUnwrap(base.capabilities.first)] + capabilities,
                inference: InferenceOverview(backends: [:], codex: base.inference.codex, assignments: assignments),
                catalog: base.catalog, installed: base.installed, modelSettings: settings
            )
            let page = DesktopModelsView(initialOverview: overview, loadModels: false)
            try await render(page, store: store, name: overridden ? "ai-model-overrides" : "ai-model-defaults") { view in
                for capability in capabilities {
                    let card = try DesktopAccessibilityDriver.element("model-capability-" + capability.role, in: view)
                    let value = try XCTUnwrap(card.accessibilityTextValue())
                    XCTAssertTrue(value.contains(name))
                    XCTAssertEqual(value.contains("Uses the Agent model"), !overridden)
                    XCTAssertFalse(value.contains("Override"))
                }
            }
        }
    }

    func testPrivacyReviewDefaultsToAnswersUntilOverridden() async throws {
        let store = try store()
        for overridden in [false, true] {
            let saved = overridden ? #""codex/fictional-chat-5""# : "null"
            let overview = try Self.decode(ModelsOverview.self, """
            {
              "assignmentDisplays": {"privacy-reviewer":{"providerId":"codex","providerLabel":"Codex","modelName":"fictional-chat-5","available":true,"configured":true}},
              "capabilities": [{"role":"privacy-reviewer","title":"Privacy reviewer","description":"Checks answers.","icon":"shield","fallbackRole":"agent"}],
              "inference": {"backends":{},"assignments":{"privacy-reviewer":{"kind":"codex","available":true,"model":"fictional-chat-5"}}},
              "modelSettings": {"privacy-reviewer":{"assignment":\(saved),"values":{}}},
              "catalog": [], "installed": []
            }
            """)
            let model = DesktopAISettingsModel(context: nil, overview: overview)
            let page = DesktopModelCapabilityPage(role: "privacy-reviewer", model: model)
            try await render(page, store: store, name: overridden ? "ai-reviewer-override" : "ai-reviewer-default") { view in
                XCTAssertTrue(try self.text("Use Agent model", in: view))
                XCTAssertTrue(try self.text("Using fictional-chat-5 · ChatGPT", in: view))
                XCTAssertFalse(try self.text("Override", in: view))
                XCTAssertEqual(overview.capabilities.first?.modelChoiceLabel(in: overview), overridden ? nil : "Uses the Agent model")
                XCTAssertFalse(try self.text("This work is skipped.", in: view))
            }
        }
    }

    func testCapabilityPageWithNoModelOffersOnlyServicesThatCanDoTheWork() async throws {
        let store = try store()
        let model = try DesktopAISettingsModel(context: nil, overview: Self.overview(chatGPTSignedIn: false, answering: false))
        try await render(DesktopModelCapabilityPage(role: "transcriber", model: model), store: store, name: "ai-capability-voice") { view in
            XCTAssertTrue(try self.text("Not set up", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-choices-empty-transcriber", in: view))
            XCTAssertTrue(try self.text("no service Omnesis offers can", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-choice-transcriber-none", in: view), "Nothing to turn off")
            XCTAssertFalse(try self.text("Use another AI service", in: view))
        }
    }

    func testCapabilityPageOffersTheModelBuiltIntoMacOSAndSaysHowToSetItUp() async throws {
        func model(issue: String?) throws -> DesktopAISettingsModel {
            let base = try Self.overview(chatGPTSignedIn: false, answering: false)
            return DesktopAISettingsModel(context: nil, overview: ModelsOverview(
                assignmentDisplays: ["transcriber": ModelDisplay(
                    providerId: "local", providerLabel: "Local", modelName: "Apple Speech", available: issue == nil, configured: true
                )],
                capabilities: base.capabilities,
                inference: InferenceOverview(
                    backends: [:],
                    assignments: ["transcriber": ResolvedAssignment(kind: "local", available: issue == nil, nativeRuntime: "apple-speech")],
                    nativeRuntimes: [NativeRuntimeStatus(
                        id: "apple-speech", role: "transcriber", name: "Apple Speech", available: issue == nil, issue: issue
                    )]
                ),
                catalog: [], installed: []
            ))
        }
        let ready = try DesktopModelCapabilityPage(role: "transcriber", model: model(issue: nil))
        try await render(ready, store: store(), name: "ai-capability-native") { view in
            XCTAssertTrue(try self.text("Using Apple Speech · Built into macOS", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-choice-transcriber-apple-speech", in: view))
            XCTAssertTrue(try self.text("first three preferred languages", in: view))
        }
        let missing = try DesktopModelCapabilityPage(role: "transcriber", model: model(issue: "tools-missing"))
        try await render(missing, store: store(), name: "ai-capability-native-setup") { view in
            XCTAssertTrue(try self.text("Apple Speech can’t run yet", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-native-command-apple-speech", in: view))
            XCTAssertTrue(try self.text("xcode-select --install", in: view))
            XCTAssertTrue(try self.text("Copy Command", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-choice-transcriber-apple-speech", in: view))
        }
    }

    // MARK: Other tabs

    func testConnectedCollectorHidesNearbyDiscovery() async throws {
        let store = try store(mode: "joined")
        store.state = DesktopState(
            phase: .ready, mode: "joined", connection: store.state.connection,
            encrypted: true, nearby: "finding", collecting: true
        )
        XCTAssertTrue(store.state.canOpenLibrary)
        try await render(DesktopGeneralSettingsView(), store: store, name: "joined-collector") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-reset", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-collecting", in: view))
            XCTAssertFalse(try self.text("Nearby connection", in: view))
            XCTAssertFalse(try self.text("Looking for your library", in: view))
        }
    }

    func testSetupAfterErasureOffersFreshOnboardingWithoutAnotherRemoval() async throws {
        let store = try store(mode: "joined")
        store.state = try Self.decode(DesktopState.self, """
        {"phase":"waiting","retired":true,"retirement":{"mode":"erase-data","phase":"complete"}}
        """)
        try await render(DesktopOnboardingView(), store: store, name: "reset-complete") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("reset-setup", in: view))
            XCTAssertFalse(try self.text("Review Removal", in: view))
        }
    }

    func testGeneralLinksToTheAccountOnlyWhenTheLibraryIsConnectedToOne() async throws {
        func status(_ json: String) throws -> CloudRelayStatus {
            try Self.decode(CloudRelayStatus.self, json)
        }
        let relay = #""config":{"relayUrl":"https://relay.example.com"}"#
        XCTAssertNil(DesktopGeneralSettingsView.accountPage(nil))
        XCTAssertNil(try DesktopGeneralSettingsView.accountPage(status(#"{"enabled":true,\#(relay)}"#)))
        XCTAssertNil(try DesktopGeneralSettingsView.accountPage(status(#"{"enabled":true,"account":{"linked":true}}"#)))
        let insecure = #"{"enabled":true,"account":{"linked":true},"config":{"relayUrl":"http://relay.example.com"}}"#
        XCTAssertNil(try DesktopGeneralSettingsView.accountPage(status(insecure)))
        let linked = #"{"enabled":true,"account":{"linked":true},\#(relay)}"#
        XCTAssertEqual(
            try DesktopGeneralSettingsView.accountPage(status(linked))?.absoluteString, "https://relay.example.com/_relay/account"
        )
        try await exercise { _ in
            DesktopGeneralSettingsView()
        } check: { hosting in
            let request = try await next("GET", "/admin/cloud-relay")
            XCTAssertNil(try? DesktopAccessibilityDriver.element("settings-manage-account", in: hosting))
            request.reply(linked)
            try await waitFor { (try? DesktopAccessibilityDriver.element("settings-manage-account", in: hosting)) != nil }
            XCTAssertTrue(try self.text("Manage my account", in: hosting))
        }
        let store = try store()
        try await render(DesktopGeneralSettingsView(relay: status(linked)), store: store, name: "general-account") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-manage-account", in: view))
        }
    }

    func testGeneralTabInsideTheSettingsPage() async throws {
        let store = try store()
        store.settingsTab = DesktopSettingsTab.general.rawValue
        try await render(DesktopSettingsView(), store: store, name: "general") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-reset", in: view))
            XCTAssertTrue(try self.text("Save a backup elsewhere first", in: view))
            XCTAssertTrue(try self.text("Settings", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-tab-general", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-library-status", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("settings-startup", in: view))
            XCTAssertFalse(try self.text("Check Again", in: view))
        }
    }

    func testUpdatesTabShowsTheAvailableVersionAndOneAction() async throws {
        let store = try store()
        store.settingsTab = DesktopSettingsTab.updates.rawValue
        store.update = try Self.decode(DesktopUpdatePresentation.self, """
        {"kind":"desktopUpdate","phase":"available","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"A new version is available.",
         "confirmationId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
        """)
        try await render(DesktopUpdatesView(loadStatus: false), store: store, name: "updates") { view in
            XCTAssertTrue(try self.text("Omnesis 1.1.0 is available", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("update-primary", in: view))
        }
    }

    func testBackupsTabShowsTheLastBackupFirst() async throws {
        let store = try store()
        let formatter = ISO8601DateFormatter()
        let backedUp = formatter.string(from: Date().addingTimeInterval(-2 * 3600))
        let exported = formatter.string(from: Date().addingTimeInterval(-26 * 3600))
        let artifacts = try Self.decode([DesktopArtifact].self, """
        [{"id":"\(String(repeating: "a", count: 64))","kind":"backup","createdAt":"\(backedUp)","bytes":1048576,"encrypted":true,"protection":"encrypted-payloads"},
         {"id":"\(String(repeating: "b", count: 64))","kind":"export","createdAt":"\(exported)","bytes":2097152,"encrypted":true,"protection":"encrypted-payloads","format":"json"}]
        """)
        try await render(DesktopBackupsView(initialArtifacts: artifacts), store: store, name: "backups") { view in
            XCTAssertTrue(try self.text("Backed up", in: view))
            XCTAssertTrue(try self.text("Save Copy of Backup", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("backup-create", in: view))
            XCTAssertTrue(try self.text("Recovery copies", in: view))
            XCTAssertTrue(try self.text("Restore from a backup", in: view))
            XCTAssertTrue(try self.text("Move a library to another Mac", in: view))
        }
    }

    func testMovingALibraryExplainsReplacementAndKeepingTheOriginal() async throws {
        try await render(DesktopLibraryMoveGuide(), store: store(), name: "library-move") { view in
            XCTAssertTrue(try self.text("Save your recovery file and code", in: view))
            XCTAssertTrue(try self.text("keep the original library", in: view))
            XCTAssertTrue(try self.text("replaces the destination library", in: view))
            XCTAssertTrue(try self.text("Reconnect devices and assistants", in: view))
        }
    }

    func testFutureBackupUsesItsRecordedDateAndFlagsUnverifiedProtection() async throws {
        let future = Date().addingTimeInterval(30 * 86_400)
        let stamp = ISO8601DateFormatter().string(from: future)
        let artifacts = try Self.decode([DesktopArtifact].self, """
        [{"id":"\(String(repeating: "a", count: 64))","kind":"backup","createdAt":"\(stamp)","bytes":1024,"encrypted":true}]
        """)
        try await render(DesktopBackupsView(initialArtifacts: artifacts), store: store(), name: "backups-future") { view in
            XCTAssertTrue(try self.text("Backup dated", in: view))
            XCTAssertTrue(try self.text("Encryption unverified", in: view))
            XCTAssertFalse(try self.text("Backed up in", in: view))
        }
        XCTAssertEqual(DesktopBackupsView.backupTitle(nil), "Backup date unavailable")
    }

    func testStorageTabShowsPressureFirst() async throws {
        let store = try store()
        let snapshot = try Self.decode(DesktopStorageSnapshot.self, """
        {"pressure":{"state":"warning","reasons":["disk-reserve"],"usageBytes":42949672960,"measuredAt":1900000000000},"policy":{"maxBytes":53687091200},
         "retention":[],"cleanupJobs":[]}
        """)
        try await render(DesktopStorageView(snapshot: snapshot), store: store, name: "storage") { view in
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("storage-status", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("storage-review-cleanup", in: view))
            XCTAssertTrue(try self.text("Using 40 GiB of your 50 GiB limit", in: view))
            XCTAssertTrue(try self.text("Free up space on the disk", in: view))
            XCTAssertFalse(try self.text("Raise the library limit", in: view))
        }
    }

    func testPerformanceTabShowsCurrentUseAndLimits() async throws {
        let store = try store()
        try await render(DesktopMemoryView(initialUsage: 734_003_200), store: store, name: "performance") { view in
            XCTAssertTrue(try self.text("Your library is using", in: view))
            XCTAssertTrue(try self.text("Choose Automatic", in: view))
            XCTAssertTrue(try self.text("when Omnesis restarts on this Mac", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("memory-save", in: view))
            XCTAssertFalse(try self.text("Refresh", in: view))
        }
    }

    func testPrivacyTabNamesEachServiceThatReceivesInformation() async throws {
        let store = try store()
        let overview = try Self.decode(ModelsOverview.self, """
        {"assignmentDisplays":{
            "agent":{"providerId":"codex","providerLabel":"Codex","modelName":"Example","available":true,"configured":true},
            "transcriber":{"providerId":"example","providerLabel":"Example Speech Service","modelName":"Example","available":true,"configured":true}},
         "capabilities":\(Self.capabilities), "inference":{"backends":{},
         "assignments":{"agent":{"kind":"codex"},"transcriber":{"kind":"http","onHost":false}},"allowRemoteInference":true},
         "catalog":[],"installed":[]}
        """)
        try await render(
            DesktopPrivacySettingsView(context: nil, initialOverview: overview),
            store: store, name: "privacy"
        ) { view in
            XCTAssertTrue(try self.text("External AI services", in: view))
            XCTAssertFalse(try self.text("Other apps", in: view))
            XCTAssertFalse(try self.text("Privacy Policies", in: view))
            let elements = try DesktopAccessibilityDriver.elements(in: view)
            @MainActor func titleFrame(_ provider: String) throws -> NSRect {
                let title = "May send information to \(provider)"
                return try XCTUnwrap(elements.first {
                    $0.accessibilityTextValue() == title || $0.accessibilityLabel() == title
                }).accessibilityFrame()
            }
            let answers = try titleFrame("ChatGPT")
            let speech = try titleFrame("Example Speech Service")
            XCTAssertGreaterThan(answers.width, 0)
            XCTAssertGreaterThan(speech.width, 0)
            XCTAssertEqual(answers.minX, speech.minX, accuracy: 1)
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("privacy-summary", in: view))
        }
    }

    func testPrivacyDistinguishesExternalServicesFromLocalAndDisabledWork() throws {
        // The real model overview omits onHost for both a ChatGPT plan and a local model.
        let plan = try Self.overview(chatGPTSignedIn: true, answering: true)
        XCTAssertEqual(DesktopPrivacySettingsView.services(plan).map { $0.detail }, ["May send information to ChatGPT"])
        let remote = try Self.connectedOpenAI()
        XCTAssertEqual(DesktopPrivacySettingsView.services(remote).map { $0.detail }, ["May send information to OpenAI"])

        let hidden = try Self.decode(ModelsOverview.self, """
        {"assignmentDisplays":{
            "other":{"providerId":"anthropic","providerLabel":"Anthropic","modelName":"Example","available":true,"configured":true},
            "agent":{"providerId":"example","providerLabel":"Local service","modelName":"Example","available":true,"configured":true}},
         "capabilities":[], "inference":{"backends":{"example":{"type":"http","status":"ok","url":"http://127.0.0.1:18080"}},
         "assignments":{"other":{"kind":"anthropic"},"agent":{"kind":"http","backendKey":"example"}},"allowRemoteInference":false},
         "catalog":[],"installed":[]}
        """)
        XCTAssertEqual(DesktopPrivacySettingsView.services(hidden).map { $0.detail }, ["Anthropic · Remote AI is off"])
    }
}
