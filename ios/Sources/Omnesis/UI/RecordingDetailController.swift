// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// One recording as its page holds it.
struct RecordingPage: Equatable {
    var recording: RecordingSummary
    var chunks: [RecordingChunk] = []
    var speakers: [RecordingSpeaker] = []
    var participants: [RecordingParticipant] = []
    /// What the calendar suggests, by conversation number; 0 for a recording that was not split.
    var suggestions: [Int: [RecordingSuggestion]] = [:]

    func speakers(in conversation: Int?) -> [RecordingSpeaker] {
        conversation == nil ? speakers : speakers.filter { $0.conversation == conversation }
    }

    func people(in conversation: Int?) -> [RecordingSuggestion] {
        (suggestions[conversation ?? 0] ?? []).filter { $0.kind == "person" && $0.personId != nil && $0.name != nil }
    }

    /// The calendar's title, for something the owner has not titled.
    func title(for conversation: RecordingConversation?) -> RecordingSuggestion? {
        if conversation?.titled == true { return nil }
        return (suggestions[conversation?.number ?? 0] ?? []).first { $0.kind == "title" && $0.title != nil }
    }

    /// Everyone suggested anywhere in the recording, once.
    var everyoneSuggested: [RecordingSuggestion] {
        var seen = Set<String>()
        return suggestions.keys.sorted().flatMap { people(in: $0) }.filter { seen.insert($0.personId ?? $0.key).inserted }
    }
}

/// Reads one recording and runs what the owner does with it, one action at a time.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class RecordingDetailController {
    let recordingId: String
    private(set) var page: RecordingPage?
    /// The gateway has no such recording, or none at all.
    private(set) var missing = false
    private(set) var loadError: Error?
    private(set) var busy = false
    /// Why the last action did not go through, and what it was about.
    private(set) var failure: String?
    private(set) var failedTarget: RecordingTarget?

    init(recordingId: String) {
        self.recordingId = recordingId
    }

    #if DEBUG
    init(preview page: RecordingPage, failure: String? = nil, target: RecordingTarget? = nil) {
        recordingId = page.recording.id
        self.page = page
        self.failure = failure
        failedTarget = target
    }
    #endif

    func load(client: RecordingsClient) async {
        do {
            async let detail = client.detail(id: recordingId)
            async let voices = client.voices(id: recordingId)
            let (read, report) = try await (detail, voices)
            let suggestions = await suggestions(for: read.recording, client: client)
            page = RecordingPage(
                recording: read.recording,
                chunks: read.chunks,
                speakers: report.speakers ?? [],
                participants: report.participants ?? [],
                suggestions: suggestions
            )
            missing = false
            loadError = nil
        } catch GatewayClient.Error.notFound {
            missing = true
        } catch is CancellationError {
            return
        } catch {
            loadError = error
        }
    }

    func setSpeaker(_ speaker: Int, to who: RecordingWho?, client: RecordingsClient) async {
        await run(.speaker(speaker), fallback: String(localized: "The speaker could not be named.")) {
            let report = try await client.setSpeaker(speaker, to: who, id: recordingId)
            if let speakers = report.speakers { page?.speakers = speakers }
            await refresh(client: client)
        }
    }

    func add(_ who: RecordingWho, client: RecordingsClient) async {
        await run(.participants, fallback: String(localized: "They could not be added.")) {
            let report = try await client.addParticipant(who, id: recordingId)
            if let participants = report.participants { page?.participants = participants }
            await refreshSuggestions(client: client)
        }
    }

    func remove(_ participant: RecordingParticipant, client: RecordingsClient) async {
        await run(.participants, fallback: String(localized: "They could not be removed.")) {
            let report = try await client.removeParticipant(key: participant.key, id: recordingId)
            if let participants = report.participants { page?.participants = participants }
            await refreshSuggestions(client: client)
        }
    }

    func useTitle(_ suggestion: RecordingSuggestion, conversation: Int?, client: RecordingsClient) async {
        guard let title = suggestion.title else { return }
        await run(.title(conversation), fallback: String(localized: "The title could not be changed.")) {
            page?.recording = try await client.setTitle(title, id: recordingId, conversation: conversation)
            await refreshSuggestions(client: client)
        }
    }

    func dismiss(_ suggestion: RecordingSuggestion, on target: RecordingTarget, client: RecordingsClient) async {
        await run(target, fallback: String(localized: "The suggestion could not be dismissed.")) {
            try await client.dismissSuggestion(key: suggestion.key, id: recordingId)
            await refreshSuggestions(client: client)
        }
    }

    /// Delete the recording. True once it is gone, which one already deleted is.
    func delete(client: RecordingsClient) async -> Bool {
        await run(.recording, fallback: String(localized: "The recording could not be deleted.")) {
            do {
                try await client.delete(id: recordingId)
            } catch GatewayClient.Error.notFound {
                return
            }
        }
    }

    @discardableResult
    private func run(_ target: RecordingTarget, fallback: String, _ work: () async throws -> Void) async -> Bool {
        guard !busy else { return false }
        busy = true
        failure = nil
        failedTarget = nil
        defer { busy = false }
        do {
            try await work()
            return true
        } catch {
            failure = recordingFailure(error, fallback: fallback)
            failedTarget = failure == nil ? nil : target
            return false
        }
    }

    /// The counts and transcript a naming moved. The names themselves are already shown.
    private func refresh(client: RecordingsClient) async {
        if let detail = try? await client.detail(id: recordingId) {
            page?.recording = detail.recording
            page?.chunks = detail.chunks
        }
        await refreshSuggestions(client: client)
    }

    private func refreshSuggestions(client: RecordingsClient) async {
        guard let recording = page?.recording else { return }
        page?.suggestions = await suggestions(for: recording, client: client)
    }

    /// Suggestions are an extra: none when they cannot be read, or on a
    /// gateway that has none to give.
    private func suggestions(for recording: RecordingSummary, client: RecordingsClient) async -> [Int: [RecordingSuggestion]] {
        guard !recording.conversations.isEmpty else {
            return await [0: (try? client.suggestions(id: recordingId)) ?? []]
        }
        var found: [Int: [RecordingSuggestion]] = [:]
        for conversation in recording.conversations {
            found[conversation.number] = await (try? client.suggestions(id: recordingId, conversation: conversation.number)) ?? []
        }
        return found
    }
}

/// What on a recording's page an action was about, so its failure shows there.
enum RecordingTarget: Hashable {
    case recording, participants
    case speaker(Int)
    case title(Int?)
}
