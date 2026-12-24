// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A recorded conversation, its voices and its people, against a live gateway.
final class GatewayLiveE2ERecordingsTests: GatewayLiveE2ECase {
    private var recordings: RecordingsClient {
        RecordingsClient(baseURL: baseURL, token: token, session: session)
    }

    func testARecordingIsReadPlayedAndRenamed() async throws {
        let id = fixture.recordingId
        let detail = try await recordings.detail(id: id)
        XCTAssertEqual(detail.recording.id, id)
        XCTAssertEqual(detail.recording.state, "done")
        XCTAssertNotNil(detail.recording.startedAt)
        XCTAssertEqual(detail.recording.chunks.failed, 0)
        let chunk = try XCTUnwrap(detail.chunks.first)
        XCTAssertTrue(chunk.isPlayable)
        XCTAssertEqual(chunk.durationMs, 60000)
        let audio = try await recordings.chunkAudio(id: id, seq: chunk.seq)
        XCTAssertTrue(audio.range(of: Data("mockups".utf8)) != nil)

        let renamed = try await recordings.setTitle("Workshop sync", id: id)
        XCTAssertEqual(renamed.title, "Workshop sync")
        let listed = try await recordings.list(limit: 20)
        XCTAssertTrue(listed.contains { $0.id == id && $0.title == "Workshop sync" })
        _ = try await recordings.setTitle(detail.recording.title, id: id)
        // One conversation is the recording itself, so there is no list of them.
        XCTAssertTrue(detail.recording.conversations.isEmpty)
    }

    func testWhoSpokeAndWhoWasThereAreNamed() async throws {
        let id = fixture.recordingId
        let speakers = try await required(recordings.voices(id: id).speakers)
        XCTAssertEqual(speakers.count, 2)
        XCTAssertTrue(speakers.allSatisfy { $0.talkMs > 0 && !$0.samples.isEmpty })
        let guest = try XCTUnwrap(speakers.first).speaker
        let named = try await recordings.setSpeaker(guest, to: .name("Jamie Lopez"), id: id)
        XCTAssertEqual(named.speakers?.first { $0.speaker == guest }?.name, "Jamie Lopez")
        let cleared = try await recordings.setSpeaker(guest, to: nil, id: id)
        XCTAssertEqual(cleared.speakers?.first { $0.speaker == guest }?.isNamed, false)

        let present = try await recordings.addParticipant(.name("David Lin"), id: id)
        let participant = try XCTUnwrap(present.participants?.first { $0.name == "David Lin" })
        let suggestions = try await recordings.suggestions(id: id)
        XCTAssertTrue(suggestions.allSatisfy { !$0.key.isEmpty && !$0.kind.isEmpty })
        try await recordings.dismissSuggestion(key: "name:nobody", id: id)
        let after = try await recordings.removeParticipant(key: participant.key, id: id)
        XCTAssertEqual(after.participants?.contains { $0.key == participant.key }, false)
    }

    func testVoicesAreEnrolledAndForgotten() async throws {
        let spoken = #"{"segments":[{"startMs":0,"endMs":30000,"voice":"owner","text":"A fictional reading."}]}"#
        let clip = RecordingsClient.VoiceClip(data: Data(spoken.utf8), filename: "voice.aac", contentType: "audio/aac")
        let empty = try await recordings.selfVoice()
        XCTAssertEqual(empty.setting, "match")
        XCTAssertTrue(empty.ready)
        XCTAssertGreaterThan(empty.minSpeechMs, 0)
        let enrolled = try await recordings.enrolSelfVoice(clip)
        let profile = try XCTUnwrap(enrolled.profiles.first)
        XCTAssertEqual(profile.deviceId, deviceId)
        XCTAssertGreaterThan(profile.speechMs, 0)
        XCTAssertNotNil(profile.enrolledAt)
        try await recordings.deleteSelfVoice()
        let forgotten = try await recordings.selfVoice()
        XCTAssertTrue(forgotten.profiles.isEmpty)

        let voice = try await recordings.enrolKnownVoice(clip, who: .name("Sarah Mendez"))
        let known = try await recordings.knownVoices()
        XCTAssertEqual(known.voices.first { $0.id == voice.id }?.name, "Sarah Mendez")
        try await recordings.deleteKnownVoice(id: voice.id)
        let after = try await recordings.knownVoices()
        XCTAssertFalse(after.voices.contains { $0.id == voice.id })
    }

    func testRestoredAudioAsksForNothingHere() async throws {
        let review = try await recordings.restoreReview()
        XCTAssertFalse(review.reviewRequired)
        XCTAssertEqual(review.keepAudioDays, 1)
        XCTAssertEqual(review.transcriberAssignment, "replay")
        XCTAssertFalse(review.version.isEmpty)
        let stale = try await refusal { try await recordings.resumeRestored(version: String(repeating: "0", count: 64), stepUp: noPasskey) }
        XCTAssertEqual(stale.status, 409)
    }

    func testARecordingIsDeleted() async throws {
        let spare = fixture.spareRecordingId
        try await recordings.delete(id: spare)
        let gone = try await refusal { try await recordings.detail(id: spare) }
        XCTAssertEqual(gone.status, 404)
        let listed = try await recordings.list(limit: 20)
        XCTAssertFalse(listed.contains { $0.id == spare })
    }
}
