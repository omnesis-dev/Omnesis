// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A live compile's transcript as the compiling page holds it: entries put in
/// place from the feed, and a fresh read taken in without losing them.
final class WatchCompileTranscriptTests: XCTestCase {
    func testTranscriptUpsertReplacesSortsAndBounds() {
        var transcript = WatchCompileTranscript()
        transcript.upsert(WatchCompileEntry(seq: 1, kind: "request", text: "asked"))
        transcript.upsert(WatchCompileEntry(seq: 3, kind: "reply", text: "dra"))
        transcript.upsert(WatchCompileEntry(seq: 2, kind: "thinking", text: "hmm"))
        transcript.upsert(WatchCompileEntry(seq: 3, kind: "reply", text: "drafted"))
        XCTAssertEqual(transcript.entries.map(\.seq), [1, 2, 3])
        XCTAssertEqual(transcript.entries.last?.text, "drafted")
        XCTAssertFalse(transcript.truncated)

        for seq in 4 ... (WatchCompileTranscript.maxEntries + 2) {
            transcript.upsert(WatchCompileEntry(seq: seq, kind: "reply", text: "step"))
        }
        XCTAssertEqual(transcript.entries.count, WatchCompileTranscript.maxEntries)
        XCTAssertEqual(transcript.entries.first?.seq, 1)
        XCTAssertEqual(transcript.entries[1].seq, 4)
        XCTAssertTrue(transcript.truncated)
    }

    func testMergeTakesTheReadsModelAndKeepsWhatTheFeedBrought() {
        var live = WatchCompileTranscript(queuedAhead: 0)
        live.upsert(WatchCompileEntry(seq: 1, kind: "request", text: "asked"))
        live.upsert(WatchCompileEntry(seq: 3, kind: "reply", text: "drafted so far"))
        let read = WatchCompileTranscript(
            entries: [
                WatchCompileEntry(seq: 1, kind: "request", text: "asked"),
                WatchCompileEntry(seq: 2, kind: "thinking", text: "hmm"),
                WatchCompileEntry(seq: 3, kind: "reply", text: "dra"),
            ],
            model: "example-backend/example-model"
        )

        live.merge(read)

        XCTAssertEqual(live.model, "example-backend/example-model")
        XCTAssertNil(live.queuedAhead)
        XCTAssertNil(live.done)
        XCTAssertEqual(live.entries.map(\.seq), [1, 2, 3])
        // The feed's reply has grown past what the read saw.
        XCTAssertEqual(live.entries.last?.text, "drafted so far")
    }
}
