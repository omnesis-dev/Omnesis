// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// The work waiting for each model, in Settings › AI and on each model's page. The library is a fixture on this Mac.
@MainActor
final class DesktopModelPendingTests: XCTestCase {
    private enum Scenario {
        case working, idle
        /// Work waits for models that cannot run.
        case paused
    }

    private struct Entry {
        let role: String
        let model: String
        let unit: String
        let waiting: Int
        var total: Int?
    }

    private struct Library {
        let fixture: PortalFixture
        let store: DesktopStore
        let context: DesktopAPIContext

        var askedForPending: Bool {
            fixture.requests.contains { $0.url?.path == "/admin/models/pending" }
        }
    }

    private static let entries = [
        Entry(role: "embedder", model: "Qwen3-Embedding-0.6B", unit: "document", waiting: 1240, total: 98000),
        Entry(role: "image-embedder", model: "Qwen3-VL-Embedding-2B", unit: "picture", waiting: 5600, total: 9000),
        Entry(role: "image-captioner", model: "Qwen3-VL-8B-Instruct", unit: "picture", waiting: 7150, total: 9000),
        Entry(role: "transcriber", model: "whisper-large-v3-turbo", unit: "recording", waiting: 12),
        Entry(role: "ocr", model: "dots.ocr", unit: "file", waiting: 3),
    ]
    private static let note = "Work continues when the model is available again."

    // MARK: The list

    func testTheListSaysWhatWaitsForEachModel() async throws {
        let waiting = [
            "\(1240.formatted()) documents waiting", "\(5600.formatted()) pictures waiting", "\(7150.formatted()) pictures waiting",
        ]
        try await list("list-working", library(.working), says: waiting + ["12 recordings waiting", "3 files waiting"])
        try await list("list-idle", library(.idle), says: [
            "\(9000.formatted()) pictures searchable", "\(9000.formatted()) pictures described",
            "Turns voice notes and recordings into text.",
        ], not: ["waiting", "Nothing"])
        try await list(
            "list-attention", library(.paused, without: "transcriber"),
            says: waiting + ["12 recordings waiting for a model", "3 files waiting"]
        )
    }

    func testALibraryThatDoesNotReportItIsNotAskedAndReadsAsBefore() async throws {
        let listed = try self.library(.working, reports: false)
        let library = try self.library(.working, reports: false)
        defer { library.fixture.cleanup() }
        let before = [
            "\(3400.formatted()) of \(9000.formatted()) pictures searchable",
            "\(1850.formatted()) of \(9000.formatted()) pictures described",
        ]
        try await list("older-gateway", listed, says: before + ["Turns voice notes and recordings into text."], not: ["waiting"])
        let model = DesktopAISettingsModel(context: library.context)
        await model.load()
        try await DrawnPage.draw(
            DesktopModelCapabilityPage(role: "image-embedder", model: model), library.store, "model-pending-older-gateway-page"
        ) { view in
            try (try? DesktopAccessibilityDriver.element("image-search-state", in: view)) != nil
                && !DesktopAccessibilityDriver.contains("waiting", in: view)
        }
        XCTAssertFalse(listed.askedForPending || library.askedForPending)
    }

    // MARK: The pages

    func testAPageSaysWhatWaitsAndHowFarItIs() async throws {
        try await page("embedder", "embedder-working", library(.working), says: [
            "\(1240.formatted()) documents waiting", "\(96760.formatted()) of \(98000.formatted()) done",
        ], not: [Self.note])
        try await page("embedder", "embedder-paused", library(.paused), says: [
            "\(1240.formatted()) documents waiting", "\(96760.formatted()) of \(98000.formatted()) done", Self.note,
        ])
        try await page("embedder", "embedder-idle", library(.idle), says: ["Nothing waiting"], not: ["done"])
        try await page("embedder", "embedder-one", library(.working, documents: 1), says: [
            "1 document waiting", "\(97999.formatted()) of \(98000.formatted()) done",
        ])
    }

    func testPicturePagesKeepEverythingElseTheySay() async throws {
        try await page("image-embedder", "image-search-working", library(.working), says: [
            "\(5600.formatted()) pictures waiting", "\(3400.formatted()) of \(9000.formatted()) done", "Read All Pictures Again",
        ], not: ["searchable"])
        try await page("image-embedder", "image-search-paused", library(.paused), says: [
            "vLLM could not be reached.", "\(5600.formatted()) pictures waiting",
            "\(3400.formatted()) of \(9000.formatted()) done", Self.note,
        ])
        try await page("image-embedder", "image-search-idle", library(.idle), says: [
            "\(9000.formatted()) pictures searchable", "Read All Pictures Again",
        ], not: ["waiting"])
        try await page("image-captioner", "descriptions-working", library(.working), says: [
            "\(7150.formatted()) pictures waiting", "\(1850.formatted()) of \(9000.formatted()) done", PictureCopy.writtenByAI,
        ], not: ["pictures described"])
        try await page("image-captioner", "descriptions-paused", library(.paused), says: [
            "Your library will try again by itself.", "vLLM could not be reached.", "\(7150.formatted()) pictures waiting",
            "\(1850.formatted()) of \(9000.formatted()) done",
        ], not: [Self.note, "pictures described"])
        try await page("image-captioner", "descriptions-idle", library(.idle), says: [
            "\(9000.formatted()) pictures described", PictureCopy.describeAgain.asButtonTitle,
        ], not: ["waiting"])
    }

    func testRecordingsWaitForAModelToBeChosen() async throws {
        try await page("transcriber", "transcriber-working", library(.working), says: ["12 recordings waiting"], not: ["done"])
        try await page("transcriber", "transcriber-paused", library(.paused), says: ["12 recordings waiting", Self.note])
        try await page("transcriber", "transcriber-idle", library(.idle), says: ["Nothing waiting"])
        try await page(
            "transcriber", "transcriber-no-model", library(.working, without: "transcriber"),
            says: ["Not set up", "12 recordings waiting for a model"]
        )
        try await page(
            "transcriber", "transcriber-off", library(.idle, without: "transcriber"), says: ["Not set up"], not: ["waiting", "Nothing"]
        )
    }

    func testFilesSayWhatIsNotCounted() async throws {
        let note = "Files in items a source has not reached yet are not counted."
        try await page("ocr", "ocr-working", library(.working), says: ["3 files waiting", note])
        try await page("ocr", "ocr-paused", library(.paused), says: ["3 files waiting", Self.note, note])
        try await page("ocr", "ocr-idle", library(.idle), says: ["Nothing waiting", note])
    }

    // MARK: Fixture

    private func list(_ name: String, _ library: Library, says: [String], not: [String] = []) async throws {
        defer { library.fixture.cleanup() }
        try await DrawnPage.draw(DesktopModelsView(context: library.context), library.store, "model-pending-" + name, height: 720) { view in
            try Self.reads(view, says, not)
        }
    }

    private func page(_ role: String, _ name: String, _ library: Library, says: [String], not: [String] = []) async throws {
        defer { library.fixture.cleanup() }
        let model = DesktopAISettingsModel(context: library.context)
        await model.load()
        try await DrawnPage.draw(DesktopModelCapabilityPage(role: role, model: model), library.store, "model-pending-" + name) { view in
            // A page says nothing of the work before its first answer.
            try library.askedForPending && !model.pending.roles.isEmpty && Self.reads(view, says, not)
        }
    }

    private static func reads(_ view: NSView, _ says: [String], _ not: [String]) throws -> Bool {
        try says.allSatisfy { try DesktopAccessibilityDriver.contains($0, in: view) }
            && not.allSatisfy { try !DesktopAccessibilityDriver.contains($0, in: view) }
    }

    /// `without` is a role no model is chosen for. A library that does not report the work answers for it all the same,
    /// so that asking would show.
    private func library(_ scenario: Scenario, without: String? = nil, documents: Int? = nil, reports: Bool = true) throws -> Library {
        let models = Self.models(scenario, without: without)
        let pending = Self.pending(scenario, without: without, documents: documents)
        let reason = scenario == .paused ? #","reason":"vLLM could not be reached.""# : ""
        let states = switch scenario {
        case .working: (search: "indexing", captions: "describing")
        case .idle: (search: "ready", captions: "ready")
        case .paused: (search: "unavailable", captions: "unavailable")
        }
        let idle = scenario == .idle
        let search = """
        {"state":"\(states.search)","model":"Qwen3-VL-Embedding-2B","images":9000,"embedded":\(idle ? 9000 : 3400),"bytes":585000000,
         "sources":[]\(reason)}
        """
        let captions = """
        {"state":"\(states.captions)","model":"vllm/Qwen3-VL-8B-Instruct","images":9000,"described":\(idle ? 9000 : 1850),
         "waiting":\(idle ? 0 : 7150),"describeExisting":true\(reason)}
        """
        let fixture = try PortalFixture { request in
            switch request.url?.path {
            case "/admin/models": .json(models)
            case "/admin/models/pending": .json(pending)
            case "/admin/model-credentials": .json(#"{"items":[],"pageInfo":{"hasMore":false,"limit":50}}"#)
            case "/admin/image-search": .json(search)
            case "/admin/image-captions": .json(captions)
            default: .status(404)
            }
        }
        let store = DesktopStore.preview()
        store.api = fixture.api
        store.approvals.features.imageUnderstanding = true
        store.approvals.features.capabilities = GatewayCapabilities(
            modelPending: reports ? GatewayCapabilityRange(min: 1, max: 1) : nil
        )
        return try Library(fixture: fixture, store: store, context: XCTUnwrap(store.apiContext))
    }

    private static func pending(_ scenario: Scenario, without: String?, documents: Int?) -> String {
        let roles = entries.map { entry in
            let state = entry.role == without ? "off" : scenario == .working ? "working" : scenario == .idle ? "idle" : "paused"
            let waiting = scenario == .idle ? 0 : entry.role == "embedder" ? documents ?? entry.waiting : entry.waiting
            let total = entry.total.map { #","total":\#($0)"# } ?? ""
            return #"{"role":"\#(entry.role)","state":"\#(state)","pending":\#(waiting),"unit":"\#(entry.unit)"\#(total)}"#
        }
        return #"{"roles":[\#(roles.joined(separator: ","))]}"#
    }

    private static func models(_ scenario: Scenario, without: String?) -> String {
        let runs = scenario != .paused
        let answers = Entry(role: "agent", model: "Qwen3-VL-8B-Instruct", unit: "", waiting: 0)
        let used = ([answers] + entries).filter { $0.role != without }
        let displays = used.map { entry in
            """
            "\(entry.role)":{"providerId":"vllm","providerLabel":"vLLM","modelName":"\(entry.model)",
             "available":\(runs || entry.role == "agent"),"configured":true}
            """
        }
        let assignments = used.map { entry in
            #""\#(entry.role)":{"kind":"http","available":\#(runs || entry.role == "agent"),"backendKey":"vllm","model":"\#(entry.model)"}"#
        }
        let capabilities = ([answers] + entries).map { #"{"role":"\#($0.role)","title":"\#($0.role)","description":"","icon":"cpu"}"# }
        let roles = Dictionary(grouping: [answers] + entries, by: \.model).mapValues { $0.map(\.role) }
        let modelRoles = roles.map { model, roles in #""\#(model)":[\#(roles.map { "\"\($0)\"" }.joined(separator: ","))]"# }
        return """
        {"assignmentDisplays":{\(displays.joined(separator: ","))},"capabilities":[\(capabilities.joined(separator: ","))],
         "inference":{"backends":{"vllm":{"type":"http","status":"ok","url":"http://127.0.0.1:8004/v1",
           "models":[\(entries.map { "\"\($0.model)\"" }.joined(separator: ","))],"modelRoles":{\(modelRoles.joined(separator: ","))}}},
          "assignments":{\(assignments.joined(separator: ","))}},"catalog":[],"installed":[]}
        """
    }
}
