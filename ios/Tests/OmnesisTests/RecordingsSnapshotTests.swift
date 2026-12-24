// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Recorded conversations: the list, one recording, the voices, and the check after a restore.
extension PreviewSnapshotTests {
    private func recordingsFrame(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            content()
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
        }
        .environment(AppStore.preview())
    }

    func testRecordingsList() {
        snapshot(recordingsFrame("Recordings") {
            RecordingsListContent(recordings: PreviewMocks.recordings, voicesOffered: true)
        }, name: "recordings-list")
        snapshot(recordingsFrame("Recordings") { RecordingsListContent(recordings: []) }, name: "recordings-empty")
        snapshot(recordingsFrame("Recordings") { RecordingsListContent(recordings: [], off: true) }, name: "recordings-off")
    }

    func testRecordingDetail() {
        let page = PreviewMocks.recordingPage
        let tall = CGSize(width: 402, height: 1500)
        let spoken = recordingsFrame("Recorded conversation") {
            RecordingDetailContent(
                page: page,
                player: PreviewMocks.recordingPlayer(for: page),
                failure: "No person has this id.",
                failedTarget: .speaker(3)
            )
        }
        snapshot(spoken, name: "recording-detail", size: tall)
        let day = recordingsFrame("Recorded conversation") { RecordingDetailContent(page: PreviewMocks.recordingDayPage) }
        snapshot(day, name: "recording-conversations", size: tall)
    }

    func testRecordingPeople() {
        snapshot(recordingsFrame("Speaker 3") {
            RecordingPersonChoices(typed: "Theo", people: [], searched: true, onPick: { _ in })
        }, name: "recording-person")
    }

    func testRecordingVoices() {
        snapshot(recordingsFrame("Voices") {
            RecordingVoicesContent(controller: PreviewMocks.recordingVoices(enrolled: true), thisDevice: "phone")
        }, name: "recording-voices")
        snapshot(recordingsFrame("Voices") {
            RecordingVoicesContent(controller: PreviewMocks.recordingVoices(enrolled: false, ready: false))
        }, name: "recording-voices-not-ready")
        snapshot(recordingsFrame("Your voice") {
            VoiceEnrolmentContent(enrolment: .mine, minSeconds: 20)
        }, name: "recording-voice-enrol")
        snapshot(recordingsFrame("Add a voice") {
            VoiceEnrolmentContent(
                enrolment: .other(.name("Uncle Theo"), voiceId: nil),
                minSeconds: 20,
                recordingSince: Date().addingTimeInterval(60)
            )
        }, name: "recording-voice-recording")
        snapshot(recordingsFrame("Add a voice") {
            VoiceEnrolmentContent(enrolment: .mine, minSeconds: 20, problem: .denied)
        }, name: "recording-voice-denied")
    }

    func testRecordingRestoreReview() {
        let review = PreviewMocks.recordingRestoreReview
        snapshot(recordingsFrame("Restored recordings") {
            RecordingRestoreReviewContent(model: RecordingRestoreReviewModel(preview: review, acknowledged: true))
        }, name: "recording-restore-ready")
        snapshot(recordingsFrame("Restored recordings") {
            RecordingRestoreReviewContent(model: RecordingRestoreReviewModel(
                preview: RecordingRestoreReview(reviewRequired: true, hasPendingChunks: true, version: "example"),
                failure: "Recording choices changed. Review the current choices and confirm again."
            ))
        }, name: "recording-restore-needs-model")
    }
}
