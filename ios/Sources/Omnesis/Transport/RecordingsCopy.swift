// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// The words recordings are shown in, the same ones the web portal uses.

/// "45 s", "12 min" or "1 h 05 min".
func recordingLength(_ ms: Double) -> String {
    let seconds = max(0, Int((ms / 1000).rounded()))
    if seconds < 60 { return String(localized: "\(seconds) s") }
    let minutes = Int((Double(seconds) / 60).rounded())
    if minutes < 60 { return String(localized: "\(minutes) min") }
    let rest = minutes % 60
    return String(localized: "\(minutes / 60) h \(rest < 10 ? "0\(rest)" : "\(rest)") min")
}

/// A place in a recording: "04:05", or "1:04:05" past the first hour.
func recordingClock(_ seconds: Double) -> String {
    let total = max(0, Int(seconds))
    let clock = String(format: "%02d:%02d", (total / 60) % 60, total % 60)
    return total >= 3600 ? "\(total / 3600):\(clock)" : clock
}

func recordingStateLabel(_ state: String) -> String {
    switch state {
    case "recording": String(localized: "Recording")
    case "transcribing": String(localized: "Transcribing")
    case "done": String(localized: "Done")
    default: String(localized: "Unknown")
    }
}

func recordingChunkStatusLabel(_ chunk: RecordingChunk) -> String {
    let status = switch chunk.status {
    case "pending": String(localized: "Waiting for the transcriber")
    case "transcribed": String(localized: "Transcribed")
    case "failed": String(localized: "Not transcribed")
    case "silent": String(localized: "Silent")
    default: String(localized: "Unknown")
    }
    return chunk.interrupted ? String(localized: "\(status) · interrupted") : status
}

/// "3 of 5 chunks · 1 waiting · 1 not transcribed".
func recordingChunkSummary(_ recording: RecordingSummary) -> String {
    let received = recording.chunks.received
    let total = max(recording.chunkCount ?? received, received)
    let all = total == 1 ? String(localized: "1 chunk") : String(localized: "\(total) chunks")
    var parts = [total > received ? String(localized: "\(received) of \(all)") : all]
    if recording.chunks.pending > 0 { parts.append(String(localized: "\(recording.chunks.pending) waiting")) }
    if recording.chunks.failed > 0 { parts.append(String(localized: "\(recording.chunks.failed) not transcribed")) }
    return parts.joined(separator: " · ")
}

/// "2 of 3 speakers named", or nil for a recording without speakers.
func recordingSpeakerSummary(_ recording: RecordingSummary) -> String? {
    guard recording.speakers > 0 else { return nil }
    let total = recording.speakers == 1
        ? String(localized: "1 speaker") : String(localized: "\(recording.speakers) speakers")
    return String(localized: "\(recording.namedSpeakers) of \(total) named")
}

func recordingConversationCount(_ recording: RecordingSummary) -> String? {
    switch recording.conversations.count {
    case 0: nil
    case 1: String(localized: "1 conversation")
    default: String(localized: "\(recording.conversations.count) conversations")
    }
}

/// "10:00 · 12 min": when a conversation started, and how long it went on.
func recordingConversationSpan(_ conversation: RecordingConversation) -> String? {
    guard let start = conversation.startedAt else { return nil }
    let clock = start.formatted(date: .omitted, time: .shortened)
    guard let end = conversation.endedAt else { return clock }
    return "\(clock) · \(recordingLength(end.timeIntervalSince(start) * 1000))"
}

/// Who a speaker is, and how the gateway knew when it was not the owner who said.
func recordingSpeakerName(_ speaker: RecordingSpeaker) -> String {
    if speaker.isSelf {
        return speaker.selfMatched ? String(localized: "You · recognised by your voice") : String(localized: "You")
    }
    let named = if let personId = speaker.personId {
        String(localized: "\(speaker.name ?? personId), from People")
    } else {
        speaker.name ?? String(localized: "Not named yet")
    }
    return speaker.voiceMatched ? String(localized: "\(named) · recognised by voice") : named
}

func recordingParticipantName(_ participant: RecordingParticipant) -> String {
    let name = participant.name ?? String(localized: "Someone from People")
    return participant.personId != nil && participant.name != nil ? String(localized: "\(name), from People") : name
}

func knownVoiceName(_ voice: KnownVoice) -> String {
    guard let name = voice.name else { return String(localized: "Someone no longer in People") }
    return voice.personId == nil ? name : String(localized: "\(name), from People")
}

/// What someone reads aloud to enrol their voice. Any text will do; this is long enough.
var voiceEnrolmentPassage: String {
    String(localized: """
    The morning started grey, but by ten the clouds had thinned and the light came back over the rooftops. \
    I walked to the market with a short list: bread, a few lemons, something green for dinner. The stalls were busy, \
    and people talked over each other about the weather, the trains and the price of coffee. On the way home I \
    stopped by the river, where the water was high and fast after the week's rain, and I counted the bridges I \
    could see from one bank to the other.
    """)
}

/// What a recordings action that did not go through says, or nil when the
/// owner closed the passkey page or left the screen. The gateway's own sentence wins.
func recordingFailure(_ error: Error, fallback: String) -> String? {
    if error is CancellationError || (error as? GatewayStepUpError) == .cancelled { return nil }
    if let guidance = subscriptionStepUpGuidance(error) { return guidance }
    guard case .serverError(_, let body)? = error as? GatewayClient.Error else { return fallback }
    let message = GatewayClient.errorMessage(from: body)
    if message.isEmpty { return fallback }
    if let code = (error as? GatewayClient.Error)?.gatewayCode, ["SELF_VOICE_TOO_SHORT", "VOICE_TOO_SHORT"].contains(code) {
        return String(localized: "\(message) Read the whole passage at an even pace.")
    }
    return message
}

/// What resuming does with audio that is still saved.
func recordingRestoreDeletionText(days: Int) -> String {
    days == 0
        ? String(localized: "Saved audio, including failed/old recordings, may be deleted immediately after resuming.")
        : String(localized: """
        Saved audio older than \(days) days may be deleted after resuming, including failed or old recordings.
        """)
}

func recordingRestoreSpeakersText(_ speakers: String) -> String {
    switch speakers {
    case "local": String(localized: "Local. Voice models may download if missing.")
    case "off": String(localized: "Off")
    case "replay": String(localized: "Replay fixture")
    default: speakers
    }
}
