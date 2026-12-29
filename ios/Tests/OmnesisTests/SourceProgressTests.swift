// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The progress contract in isolation: the value a source reports, the gate
/// that bounds how often it is published, the wire object it becomes, the
/// line every surface shows, and the statuses a reconnect sends again.
final class SourceProgressTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_780_000_000)

    // MARK: - SourceProgress

    func testACountPastItsTotalWidensTheTotal() {
        let progress = SourceProgress(phase: "Checking your library", processed: 12, total: 10)
        XCTAssertEqual(progress.total, 12)
        XCTAssertEqual(progress.fraction, 1)
        XCTAssertEqual(SourceProgress(phase: nil, processed: -3).processed, 0)
        XCTAssertNil(SourceProgress(phase: nil, processed: 0, total: 0).fraction, "an empty list is no share")
    }

    // MARK: - Gate

    func testGatePublishesPhaseStartsCompletionsAndThenAtMostOncePerInterval() {
        var gate = SourceProgressGate(interval: 1)
        let phase = "Checking your library"
        XCTAssertTrue(gate.admit(SourceProgress(phase: phase, processed: 0, total: 100), at: start))
        XCTAssertFalse(gate.admit(SourceProgress(phase: phase, processed: 1, total: 100), at: start.addingTimeInterval(0.5)))
        XCTAssertTrue(gate.admit(SourceProgress(phase: phase, processed: 2, total: 100), at: start.addingTimeInterval(1.1)))
        XCTAssertTrue(
            gate.admit(SourceProgress(phase: phase, processed: 100, total: 100), at: start.addingTimeInterval(1.2)),
            "a finished phase is published at once"
        )
        XCTAssertTrue(
            gate.admit(SourceProgress(phase: "Analysing new photos", processed: 0, total: 4), at: start.addingTimeInterval(1.3)),
            "so is a new phase"
        )
        XCTAssertFalse(
            gate.admit(SourceProgress(phase: "Analysing new photos", processed: 0, total: 4), at: start.addingTimeInterval(9)),
            "a repeat is never published"
        )
    }

    func testGateFlushesOnlyAHeldReport() {
        var gate = SourceProgressGate(interval: 60)
        XCTAssertNil(gate.flush(at: start), "nothing reported")
        _ = gate.admit(SourceProgress(phase: "Reading", processed: 0, total: 9), at: start)
        XCTAssertNil(gate.flush(at: start), "everything reported was published")
        _ = gate.admit(SourceProgress(phase: "Reading", processed: 4, total: 9), at: start.addingTimeInterval(1))
        XCTAssertEqual(gate.flush(at: start.addingTimeInterval(2)), SourceProgress(phase: "Reading", processed: 4, total: 9))
        XCTAssertNil(gate.flush(at: start.addingTimeInterval(3)))
    }

    // MARK: - Wire

    func testProgressEventCarriesPhaseProcessedAndTotal() throws {
        let event = CollectorCore.Lifecycle.progress(
            sourceId: "photos:local",
            displayName: "Photos",
            progress: SourceProgress(phase: "Checking your library", processed: 2340, total: 5787)
        )
        let payload = try XCTUnwrap(syncStatusProgressPayload(for: event, progress: syncStatusProgress(of: event)))
        XCTAssertEqual(payload["phase"], .string("Checking your library"))
        XCTAssertEqual(payload["processed"], .int(2340))
        XCTAssertEqual(payload["total"], .int(5787))
    }

    func testRunningCountSendsNoTotalAndNoPhaseWhenNoneIsKnown() throws {
        let event = CollectorCore.Lifecycle.progress(
            sourceId: "mock:a",
            displayName: "Mock",
            progress: SourceProgress(phase: nil, processed: 7)
        )
        let payload = try XCTUnwrap(syncStatusProgressPayload(for: event, progress: syncStatusProgress(of: event)))
        XCTAssertEqual(payload, ["processed": .int(7)], "the shape an older gateway or portal already reads")
    }

    func testOnlyRunningAndCompletedEventsReportProgress() {
        XCTAssertEqual(
            syncStatusProgress(of: .completed(sourceId: "a", displayName: "A", records: 5, completedAt: start, coverage: nil)),
            SourceProgress(phase: nil, processed: 5)
        )
        XCTAssertNil(syncStatusProgress(of: .started(sourceId: "a", displayName: "A", startedAt: start)))
        XCTAssertNil(syncStatusProgress(of: .error(sourceId: "a", displayName: "A", message: "x")))
        XCTAssertNil(syncStatusProgress(of: .idle(sourceId: "a", displayName: "A")))
    }

    // MARK: - What every surface shows

    private func progress(
        phase: String?,
        processed: Int?,
        total: Int? = nil,
        message: String? = nil
    )
        -> SourceSyncStatus.Progress {
        SourceSyncStatus.Progress(phase: phase, total: total, processed: processed, percentComplete: nil, message: message)
    }

    func testLineNamesThePhaseAndCountsAgainstTheTotal() {
        let determinate = progress(phase: "Checking your library", processed: 2340, total: 5787)
        XCTAssertEqual(determinate.line(), "Checking your library · \(2340.formatted()) of \(5787.formatted())")
        XCTAssertEqual(determinate.fraction ?? 0, 2340.0 / 5787.0, accuracy: 0.0001)

        let running = progress(phase: "Reading motion activity", processed: 1284)
        XCTAssertEqual(running.line(), "Reading motion activity · \(1284.formatted())")
        XCTAssertNil(running.fraction, "no bar without a total")

        XCTAssertEqual(progress(phase: "Analysing new photos", processed: 0).line(), "Analysing new photos")
    }

    func testLineFromASourceThatNamesNoStep() {
        XCTAssertEqual(progress(phase: nil, processed: 40).line(unitName: "emails"), "40 emails processed")
        XCTAssertEqual(progress(phase: "incremental", processed: 40).line(), "40 processed", "a cycle kind is not a step")
        XCTAssertEqual(progress(phase: "bootstrap", processed: 240, total: 500).line(), "240 of 500")
        XCTAssertEqual(progress(phase: "bootstrap", processed: 1, message: "Page 6 of 12").line(), "Page 6 of 12")
        XCTAssertEqual(
            progress(phase: "bootstrap", processed: 900, total: 10000).line(), "900 of \(10000.formatted())"
        )
        for code in ["edit-sweep", "detail-backfill"] {
            XCTAssertNil(progress(phase: code, processed: nil).line(), "a desktop source's code is not a step")
        }
        XCTAssertNil(progress(phase: nil, processed: 0).line())
    }

    func testOnlyARunningSyncShowsProgress() {
        func status(_ state: String) -> SourceSyncStatus {
            SourceSyncStatus(
                sourceId: "photos:local",
                deviceId: "dev_phone",
                state: state,
                unitName: nil,
                progress: progress(phase: "Checking your library", processed: 3, total: 9),
                startedAt: nil,
                lastSyncAt: nil,
                errorMessage: nil,
                erroredAt: nil,
                lastUpdated: nil
            )
        }
        XCTAssertNotNil(status("syncing").runningProgress)
        XCTAssertNil(status("synced").runningProgress)
        XCTAssertEqual(LocalSyncStatusText.progress(status("syncing")), "Checking your library · 3 of 9")
        XCTAssertNil(LocalSyncStatusText.progress(status("error")))
        XCTAssertEqual(PhoneSetupLiveStatus(status("syncing")).line, "Checking your library · 3 of 9")
        XCTAssertEqual(PhoneSetupLiveStatus(status("syncing")).fraction ?? 0, 1.0 / 3.0, accuracy: 0.0001)
        XCTAssertNil(PhoneSetupLiveStatus(status("synced")).fraction)
    }

    // MARK: - Reconnect

    func testLedgerKeepsTheLastStatusOfEachSource() {
        var ledger = LocalSyncStatusLedger()
        XCTAssertTrue(ledger.replay.isEmpty)
        ledger.record(["sourceId": .string("photos:local"), "state": .string("syncing")], sourceId: "photos:local")
        ledger.record(["sourceId": .string("apple-health:local"), "state": .string("completed")], sourceId: "apple-health:local")
        ledger.record(["sourceId": .string("photos:local"), "state": .string("completed")], sourceId: "photos:local")
        XCTAssertEqual(ledger.replay, [
            ["sourceId": .string("apple-health:local"), "state": .string("completed")],
            ["sourceId": .string("photos:local"), "state": .string("completed")],
        ])
    }

    // MARK: - Bounded callbacks

    func testBoundedCallbackReturnsTheAnswerAndNeverCancels() async {
        let cancelled = Flag()
        let value = await BoundedCallback.value(timeout: 5, fallback: -1) { answer in
            answer(42)
            return { cancelled.set() }
        }
        XCTAssertEqual(value, 42)
        XCTAssertFalse(cancelled.isSet)
    }

    func testBoundedCallbackGivesUpAtItsDeadlineAndCancelsTheRequest() async {
        let cancelled = Flag()
        let value = await BoundedCallback.value(timeout: 0.05, fallback: -1) { _ in
            { cancelled.set() }
        }
        XCTAssertEqual(value, -1)
        XCTAssertTrue(cancelled.isSet)
    }

    func testBoundedCallbackStopsWithItsTaskAndIgnoresALateAnswer() async {
        let cancelled = Flag()
        let late = LateAnswer()
        let task = Task {
            await BoundedCallback.value(timeout: 60, fallback: -1) { answer in
                late.store(answer)
                return { cancelled.set() }
            }
        }
        try? await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        let value = await task.value
        late.fire(7)
        XCTAssertEqual(value, -1)
        XCTAssertTrue(cancelled.isSet)
    }

    private final class Flag: @unchecked Sendable {
        private let lock = NSLock()
        private var value = false
        func set() {
            lock.lock()
            value = true
            lock.unlock()
        }

        var isSet: Bool {
            lock.lock()
            defer { lock.unlock() }
            return value
        }
    }

    private final class LateAnswer: @unchecked Sendable {
        private let lock = NSLock()
        private var answer: (@Sendable (Int) -> Void)?
        func store(_ answer: @escaping @Sendable (Int) -> Void) {
            lock.lock()
            self.answer = answer
            lock.unlock()
        }

        func fire(_ value: Int) {
            lock.lock()
            let answer = answer
            lock.unlock()
            answer?(value)
        }
    }
}
