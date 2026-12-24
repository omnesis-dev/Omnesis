// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A source's one-time history import: its form, its feed, and the model that
/// follows it.
@MainActor
final class SourceAdminImportTests: XCTestCase {
    private let spec: HistoryImportSpec = {
        let json = """
        {"label":"Import","fields":[
          {"key":"kind","label":"Type","type":"select","required":true,"options":[{"value":"folder","label":"Folder"}]},
          {"key":"path","label":"Folder","type":"directory","required":true,"when":{"field":"kind","equals":"folder"}},
          {"key":"note","label":"Note","type":"hologram"}]}
        """
        // swiftlint:disable:next force_try
        return try! JSONDecoder().decode(HistoryImportSpec.self, from: Data(json.utf8))
    }()

    func testFormSendsOnlyWhatShows() {
        XCTAssertEqual(spec.visibleFields([:]).map(\.key), ["kind", "note"])
        XCTAssertFalse(spec.isComplete([:]))
        XCTAssertFalse(spec.isComplete(["kind": "folder", "path": "  "]))
        let values = ["kind": "folder", "path": " /backups/maya ", "note": ""]
        XCTAssertTrue(spec.isComplete(values))
        XCTAssertEqual(spec.submission(values), ["kind": "folder", "path": "/backups/maya"])
    }

    func testBrokenFeedIsReopenedUntilTheImportEnds() async throws {
        var openings = 0
        var events: [HistoryImportEvent] = []
        func open(onLine: (String) -> Bool) throws {
            openings += 1
            if openings == 1 {
                for line in ["event: snapshot", #"data: {"state":"running","phase":"Reading","processed":5,"total":20}"#, ""] {
                    _ = onLine(line)
                }
                throw URLError(.networkConnectionLost)
            }
            for line in ["event: import", #"data: {"type":"complete","ok":true,"imported":12,"merged":7,"skipped":1}"#, ""] {
                _ = onLine(line)
            }
        }
        try await followHistoryImportEvents(retryDelay: .zero, open: open, onEvent: { events.append($0) })
        XCTAssertEqual(openings, 2)
        XCTAssertEqual(events, [
            .progress(HistoryImportProgress(phase: "Reading", processed: 5, total: 20)),
            .finished(HistoryImportSummary(imported: 12, merged: 7, skipped: 1)),
        ])
    }

    func testFeedThatNeverOpensGivesUp() async {
        do {
            try await followHistoryImportEvents(retryDelay: .zero, open: { _ in throw URLError(.timedOut) }, onEvent: { _ in })
            XCTFail("Nothing was ever read")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .timedOut)
        }
    }

    private func settle(_ model: HistoryImportModel, until done: (HistoryImportPhase) -> Bool) async {
        for _ in 0 ..< 200 where !done(model.phase) {
            await Task.yield()
        }
    }

    func testModelRunsToItsCountsAndBackToTheForm() async {
        let model = HistoryImportModel()
        let summary = HistoryImportSummary(imported: 3, merged: 0, skipped: 0)
        model.start([:], gateway: .init(start: { _ in "flow" }, follow: { $1(.finished(summary)) }, cancel: { _ in }))
        await settle(model) { !$0.isRunning }
        XCTAssertEqual(model.phase, .done(summary))
        model.reset()
        XCTAssertEqual(model.phase, .form)
    }

    func testImportTheGatewayForgotIsNotCalledAFailedImport() async {
        let model = HistoryImportModel()
        model.start([:], gateway: .init(
            start: { _ in "flow" }, follow: { _, _ in throw GatewayClient.Error.notFound }, cancel: { _ in }
        ))
        await settle(model) { !$0.isRunning }
        XCTAssertEqual(model.phase, .failed(SourceAdminCopy.importUnknown))
    }

    func testImportThatDoesNotStartSaysWhy() async {
        let model = HistoryImportModel()
        let refused = GatewayClient.Error.serverError(status: 409, body: #"{"error":"The folder does not exist","code":"X"}"#)
        model.start([:], gateway: .init(start: { _ in throw refused }, follow: { _, _ in }, cancel: { _ in }))
        await settle(model) { !$0.isRunning }
        XCTAssertEqual(model.phase, .failed("The folder does not exist"))
    }

    /// Leaving a source's page and coming back finds the import that was started there.
    func testAnImportOutlivesThePageThatStartedIt() async {
        let imports = HistoryImports()
        let step = HistoryImportProgress(phase: "Reading", processed: 1, total: 2)
        imports.model(for: "notes:local").start([:], gateway: .init(
            start: { _ in "flow" },
            follow: { _, onEvent in
                onEvent(.progress(step))
                try await Task.sleep(for: .seconds(60))
            },
            cancel: { _ in }
        ))
        await settle(imports.model(for: "notes:local")) { $0 == .running(step, cancelling: false) }
        XCTAssertEqual(imports.model(for: "notes:local").phase, .running(step, cancelling: false))
        XCTAssertEqual(imports.model(for: "notes:other").phase, .form)
        imports.forgetAll()
        XCTAssertEqual(imports.model(for: "notes:local").phase, .form)
    }

    func testRefusedCancelLeavesItRunning() async {
        let model = HistoryImportModel()
        let step = HistoryImportProgress(phase: "Reading", processed: 1, total: 2)
        var refuse = true
        let gateway = HistoryImportModel.Gateway(
            start: { _ in "flow" },
            follow: { _, onEvent in
                onEvent(.progress(step))
                try await Task.sleep(for: .seconds(60))
            },
            cancel: { _ in if refuse { throw URLError(.timedOut) } }
        )
        model.start([:], gateway: gateway)
        await settle(model) { $0 == .running(step, cancelling: false) }
        await model.cancel(gateway: gateway)
        XCTAssertEqual(model.phase, .running(step, cancelling: false))
        refuse = false
        await model.cancel(gateway: gateway)
        XCTAssertEqual(model.phase, .cancelled)
    }
}
