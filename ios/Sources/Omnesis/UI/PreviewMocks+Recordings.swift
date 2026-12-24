// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Recorded conversations between invented people.
@available(iOS 17.0, *)
extension PreviewMocks {
    private static let recordingDay = Date(timeIntervalSince1970: 1_900_000_000)

    static let recordings: [RecordingSummary] = [
        RecordingSummary(
            id: "recording-day",
            title: "All day, 17 March",
            startedAt: recordingDay,
            durationMs: 4 * 3_600_000 + 300_000,
            state: "recording",
            chunks: RecordingChunkCounts(received: 52, pending: 2),
            speakers: 5,
            namedSpeakers: 2,
            conversations: recordingConversations
        ),
        recordingReview,
        RecordingSummary(
            id: "recording-restored",
            title: "Choir practice",
            startedAt: recordingDay.addingTimeInterval(-86400 * 3),
            durationMs: 48000,
            state: "transcribing",
            chunkCount: 1,
            chunks: RecordingChunkCounts(received: 1, pending: 1),
            reviewRequired: true
        ),
    ]

    static let recordingReview = RecordingSummary(
        id: "recording-review",
        title: "Kitchen plans with David",
        startedAt: recordingDay.addingTimeInterval(-86400),
        durationMs: 42 * 60000,
        chunkCount: 5,
        chunks: RecordingChunkCounts(received: 4, failed: 1),
        speakers: 3,
        namedSpeakers: 2,
        documentId: "document-review"
    )

    static let recordingConversations = [
        RecordingConversation(
            number: 1,
            title: "Breakfast",
            titled: true,
            startedAt: recordingDay.addingTimeInterval(600),
            endedAt: recordingDay.addingTimeInterval(1800),
            documentId: "document-breakfast"
        ),
        RecordingConversation(
            number: 2,
            title: "10:40",
            startedAt: recordingDay.addingTimeInterval(9000),
            endedAt: recordingDay.addingTimeInterval(11400),
            documentId: "document-second"
        ),
    ]

    static var recordingChunks: [RecordingChunk] {
        let start = recordingDay.addingTimeInterval(-86400)
        let until = recordingDay.addingTimeInterval(86400 * 6)
        return [
            RecordingChunk(seq: 0, startedAt: start, durationMs: 600_000, audio: true, audioDeletedAt: until),
            RecordingChunk(
                seq: 1,
                startedAt: start.addingTimeInterval(600),
                durationMs: 600_000,
                interrupted: true,
                audio: true,
                audioDeletedAt: until
            ),
            RecordingChunk(seq: 2, startedAt: start.addingTimeInterval(1200), durationMs: 600_000, status: "failed", audio: true),
            RecordingChunk(seq: 3, startedAt: start.addingTimeInterval(1800), durationMs: 420_000, status: "silent"),
        ]
    }

    static let recordingPage = RecordingPage(
        recording: recordingReview,
        chunks: recordingChunks,
        speakers: [
            RecordingSpeaker(
                speaker: 1,
                isSelf: true,
                selfMatched: true,
                talkMs: 14 * 60000,
                samples: ["If we move the sink we keep the window."]
            ),
            RecordingSpeaker(
                speaker: 2,
                voiceMatched: true,
                personId: "person-david",
                name: "David Lin",
                talkMs: 19 * 60000,
                samples: ["I would rather keep the old tiles.", "The oak shelf can stay where it is."]
            ),
            RecordingSpeaker(speaker: 3, talkMs: 190_000, samples: ["Shall I put the kettle on?"]),
        ],
        participants: [RecordingParticipant(key: "name:ines", name: "Ines")],
        suggestions: [0: [
            RecordingSuggestion(
                key: "person:sarah",
                kind: "person",
                personId: "person-sarah",
                name: "Sarah Mendez",
                evidence: "Kitchen planning"
            ),
            RecordingSuggestion(key: "title:kitchen", kind: "title", title: "Kitchen planning"),
        ]]
    )

    static let recordingDayPage = RecordingPage(
        recording: recordings[0],
        chunks: [],
        speakers: [
            RecordingSpeaker(speaker: 1, isSelf: true, talkMs: 300_000, conversation: 1),
            RecordingSpeaker(speaker: 2, talkMs: 90000, samples: ["Is there any jam left?"], conversation: 1),
        ],
        suggestions: [2: [RecordingSuggestion(key: "title:garden", kind: "title", title: "Garden committee")]]
    )

    @MainActor
    static func recordingPlayer(for page: RecordingPage) -> RecordingPlayer {
        RecordingPlayer(
            timeline: RecordingTimeline(recording: page.recording, chunks: page.chunks),
            output: RecordingSpeakerOutput(),
            load: { _ in Data() }
        )
    }

    @MainActor
    static func recordingVoices(enrolled: Bool, ready: Bool = true) -> RecordingVoicesController {
        let mine = SelfVoiceProfile(deviceId: "phone", deviceName: "This iPhone", enrolledAt: recordingDay, speechMs: 31000)
        let other = SelfVoiceProfile(
            deviceId: "tablet",
            deviceName: "Studio tablet",
            enrolledAt: recordingDay,
            speechMs: 26000,
            current: false
        )
        return RecordingVoicesController(
            mine: SelfVoiceStatus(ready: ready, profile: enrolled ? mine : nil, profiles: enrolled ? [mine, other] : []),
            known: KnownVoicesStatus(ready: ready, voices: enrolled ? [
                KnownVoice(id: "voice-1", personId: "person-sarah", name: "Sarah Mendez", enrolledAt: recordingDay),
                KnownVoice(id: "voice-2", name: "Uncle Theo", enrolledAt: recordingDay, current: false),
            ] : [])
        )
    }

    static let recordingRestoreReview = RecordingRestoreReview(
        reviewRequired: true,
        hasPendingChunks: true,
        keepAudioDays: 7,
        transcriberAssignment: "local/whisper-large",
        speakers: "local",
        version: "example"
    )
}
#endif
