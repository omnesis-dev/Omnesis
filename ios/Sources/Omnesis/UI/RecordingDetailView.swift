// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One recording: its audio while the gateway keeps it, its transcript, who
/// spoke and who else was there.
@available(iOS 17.0, *)
struct RecordingDetailView: View {
    let onDeleted: () -> Void

    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var controller: RecordingDetailController
    @State private var player: RecordingPlayer?
    @State private var naming: RecordingNaming?
    @State private var document: DocumentRoute?
    @State private var confirmingDelete = false

    init(recordingId: String, onDeleted: @escaping () -> Void) {
        self.onDeleted = onDeleted
        _controller = State(initialValue: RecordingDetailController(recordingId: recordingId))
    }

    private var moving: Bool {
        guard let state = controller.page?.recording.state else { return false }
        return state != "done"
    }

    var body: some View {
        content
            .navigationTitle("Recorded conversation")
            .navigationBarTitleDisplayMode(.inline)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .toolbar {
                if controller.page != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Button("Delete recording", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                        .disabled(controller.busy)
                        .accessibilityLabel("More actions")
                        .accessibilityIdentifier("recording-menu")
                    }
                }
            }
            .alert("Delete this recording?", isPresented: $confirmingDelete) {
                Button("Delete", role: .destructive, action: delete)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(String(localized: "Its transcript, its chunks and any audio kept are deleted. This cannot be undone."))
            }
            .task { await load() }
            .task(id: moving && scenePhase == .active) { await follow() }
            .refreshable { await load() }
            .onDisappear { player?.pause() }
            .navigationDestination(item: $document) { route in
                DocumentDetailView(documentId: route.documentId, presetTitle: route.title, focusItemId: route.itemId)
            }
            .sheet(item: $naming) { target in
                RecordingPersonSheet(title: target.title) { who in
                    run { client in
                        switch target {
                        case .speaker(let speaker): await controller.setSpeaker(speaker, to: who, client: client)
                        case .participant: await controller.add(who, client: client)
                        }
                    }
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        if let page = controller.page {
            RecordingDetailContent(
                page: page,
                player: player,
                busy: controller.busy,
                failure: controller.failure,
                failedTarget: controller.failedTarget,
                actions: actions
            )
        } else if controller.missing {
            RecordingsEmptyState(title: "No recording here", detail: "It was deleted, or this gateway never received it.")
                .frame(maxHeight: .infinity)
        } else if let error = controller.loadError {
            GatewayErrorView(context: "load the recording", error: error) { Task { await load() } }
        } else {
            LoadingSkeleton(style: .list).page
        }
    }

    private var actions: RecordingDetailActions {
        RecordingDetailActions(
            openTranscript: { document = DocumentRoute(documentId: $0, title: $1) },
            setSpeaker: { speaker, who in run { await controller.setSpeaker(speaker, to: who, client: $0) } },
            nameSpeaker: { naming = .speaker($0) },
            addParticipant: { naming = .participant },
            acceptParticipant: { who in run { await controller.add(who, client: $0) } },
            removeParticipant: { participant in run { await controller.remove(participant, client: $0) } },
            useTitle: { suggestion, conversation in
                run { await controller.useTitle(suggestion, conversation: conversation, client: $0) }
            },
            dismissSuggestion: { suggestion, target in run { await controller.dismiss(suggestion, on: target, client: $0) } }
        )
    }

    private func run(_ action: @escaping (RecordingsClient) async -> Void) {
        guard let client = store.recordings else { return }
        Task { await action(client) }
    }

    private func delete() {
        player?.pause()
        run { client in
            if await controller.delete(client: client) { onDeleted() }
        }
    }

    private func load() async {
        guard let client = store.recordings else { return }
        await controller.load(client: client)
        guard let page = controller.page else { return }
        let timeline = RecordingTimeline(recording: page.recording, chunks: page.chunks)
        if let player {
            player.update(timeline)
        } else {
            let output = RecordingSpeakerOutput()
            let id = page.recording.id
            let made = RecordingPlayer(timeline: timeline, output: output) { try await client.chunkAudio(id: id, seq: $0) }
            output.onInterrupted = { [weak made] in made?.pause() }
            player = made
        }
    }

    /// Re-reads a recording still arriving or being transcribed, without
    /// moving it under a scrubber that is playing.
    private func follow() async {
        guard moving, scenePhase == .active else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            if player?.state != .playing, !controller.busy, naming == nil { await load() }
        }
    }
}

/// Who the naming sheet is about.
@available(iOS 17.0, *)
private enum RecordingNaming: Identifiable {
    case speaker(Int)
    case participant

    var id: Int {
        switch self {
        case .speaker(let speaker): speaker
        case .participant: -1
        }
    }

    var title: LocalizedStringKey {
        switch self {
        case .speaker(let speaker): "Speaker \(speaker)"
        case .participant: "Also present"
        }
    }
}

@available(iOS 17.0, *)
struct RecordingDetailActions {
    var openTranscript: (_ documentId: String, _ title: String) -> Void = { _, _ in }
    var setSpeaker: (_ speaker: Int, _ who: RecordingWho?) -> Void = { _, _ in }
    var nameSpeaker: (Int) -> Void = { _ in }
    var addParticipant: () -> Void = {}
    var acceptParticipant: (RecordingWho) -> Void = { _ in }
    var removeParticipant: (RecordingParticipant) -> Void = { _ in }
    var useTitle: (RecordingSuggestion, _ conversation: Int?) -> Void = { _, _ in }
    var dismissSuggestion: (RecordingSuggestion, RecordingTarget) -> Void = { _, _ in }
}

/// Rendering split from the fetch so every state is previewable.
@available(iOS 17.0, *)
struct RecordingDetailContent: View {
    let page: RecordingPage
    var player: RecordingPlayer?
    var busy = false
    var failure: String?
    var failedTarget: RecordingTarget?
    var actions = RecordingDetailActions()

    private var recording: RecordingSummary {
        page.recording
    }

    var body: some View {
        List {
            Section { header }
                .listRowBackground(Theme.bgPrimary)
                .listRowSeparator(.hidden)
            if let player, !player.timeline.segments.isEmpty {
                Section { RecordingPlayerBar(player: player) }
                    .listRowBackground(Theme.bgSecondary)
            }
            if recording.conversations.isEmpty {
                transcriptRow(recording.documentId, title: recording.title)
                speakersSection
            } else {
                ForEach(recording.conversations, content: conversationSection)
                if recording.state == "recording" {
                    Section { note("The conversation going on now is written once it has been quiet for a while.") }
                        .listRowBackground(Theme.bgPrimary)
                }
            }
            presentSection
            chunksSection
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(recording.title)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                Spacer(minLength: Theme.Spacing.sm)
                RecordingStateChip(state: recording.state)
            }
            if let startedAt = recording.startedAt {
                Text(String(localized: "Started \(startedAt.formatted(date: .abbreviated, time: .shortened))"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            Text(String(localized: "\(recordingLength(recording.durationMs)) · \(recordingChunkSummary(recording))"))
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
            if recording.reviewRequired {
                Text(String(localized: "Automatic work paused after restore"))
                    .font(.caption)
                    .foregroundStyle(Theme.warning)
            }
            if recording.conversations.isEmpty { titleSuggestion(nil) }
            outcome(.recording)
        }
        .padding(.vertical, 4)
    }

    // MARK: Transcript and titles

    @ViewBuilder
    private func transcriptRow(_ documentId: String?, title: String) -> some View {
        if let documentId {
            Button { actions.openTranscript(documentId, title) } label: {
                Label("Open the transcript", systemImage: "text.alignleft").frame(minHeight: 32)
            }
            .listRowBackground(Theme.bgPrimary)
            .accessibilityIdentifier("recording-open-transcript")
        }
    }

    @ViewBuilder
    private func titleSuggestion(_ conversation: RecordingConversation?) -> some View {
        if let suggestion = page.title(for: conversation), let title = suggestion.title {
            VStack(alignment: .leading, spacing: 4) {
                Text(String(localized: "Your calendar had “\(title)” at this time."))
                    .font(.footnote)
                    .foregroundStyle(Theme.textPrimary)
                HStack(spacing: Theme.Spacing.lg) {
                    Button("Use this title") { actions.useTitle(suggestion, conversation?.number) }
                    Button("Dismiss") { actions.dismissSuggestion(suggestion, .title(conversation?.number)) }
                        .tint(Theme.textSecondary)
                }
                .font(.footnote.weight(.semibold))
                .buttonStyle(.borderless)
                .disabled(busy)
                .frame(minHeight: 36)
            }
            .padding(.top, 4)
        }
        outcome(.title(conversation?.number))
    }

    private func conversationSection(_ conversation: RecordingConversation) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(conversation.title)
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                if let span = recordingConversationSpan(conversation) {
                    Text(span).font(.caption).foregroundStyle(Theme.textSecondary)
                }
                titleSuggestion(conversation)
            }
            .padding(.vertical, 4)
            .listRowBackground(Theme.bgPrimary)
            transcriptRow(conversation.documentId, title: conversation.title)
            speakerRows(in: conversation.number, empty: "No speakers were told apart in this conversation.")
        }
    }

    // MARK: People

    private var speakersSection: some View {
        Section {
            speakerRows(
                in: nil,
                empty: recording.state == "done"
                    ? "No speakers were told apart in this recording."
                    : "Speakers are told apart once the recording is transcribed."
            )
        } header: {
            WatchSectionTitle("Speakers")
        }
    }

    @ViewBuilder
    private func speakerRows(in conversation: Int?, empty: LocalizedStringKey) -> some View {
        let speakers = page.speakers(in: conversation)
        if speakers.isEmpty { note(empty).listRowBackground(Theme.bgPrimary) }
        ForEach(speakers) { speaker in
            VStack(alignment: .leading, spacing: 6) {
                RecordingSpeakerRow(speaker: speaker, busy: busy, actions: actions)
                if !speaker.isNamed {
                    ForEach(page.people(in: conversation)) { suggestion in
                        RecordingSuggestionRow(
                            suggestion: suggestion,
                            busy: busy,
                            onAccept: { actions.setSpeaker(speaker.speaker, suggestion.who) },
                            onDismiss: { actions.dismissSuggestion(suggestion, .speaker(speaker.speaker)) }
                        )
                    }
                }
                outcome(.speaker(speaker.speaker))
            }
            .padding(.vertical, 4)
            .listRowBackground(Theme.bgPrimary)
        }
    }

    private var presentSection: some View {
        Section {
            if page.participants.isEmpty {
                note("No one added. Add people who were there but did not speak, or were not told apart.")
            }
            ForEach(page.participants) { participant in
                HStack {
                    Text(recordingParticipantName(participant))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Button { actions.removeParticipant(participant) } label: {
                        Image(systemName: "xmark").frame(width: Theme.tapTarget, height: Theme.tapTarget)
                    }
                    .buttonStyle(.borderless)
                    .tint(Theme.textMuted)
                    .disabled(busy)
                    .accessibilityLabel("Remove \(participant.name ?? String(localized: "this person"))")
                }
            }
            ForEach(page.everyoneSuggested) { suggestion in
                RecordingSuggestionRow(
                    suggestion: suggestion,
                    busy: busy,
                    onAccept: { actions.acceptParticipant(suggestion.who) },
                    onDismiss: { actions.dismissSuggestion(suggestion, .participants) }
                )
            }
            Button(action: actions.addParticipant) {
                Label("Add a person…", systemImage: "person.badge.plus").frame(minHeight: 32)
            }
            .disabled(busy)
            .accessibilityIdentifier("recording-add-person")
            outcome(.participants)
        } header: {
            WatchSectionTitle("Also present")
        }
        .listRowBackground(Theme.bgPrimary)
    }

    // MARK: Chunks

    private var chunksSection: some View {
        Section {
            if page.chunks.isEmpty { note("No chunk has arrived yet.") }
            ForEach(page.chunks) { chunk in
                RecordingChunkRow(chunk: chunk, startedAt: recording.startedAt, player: player)
            }
        } header: {
            WatchSectionTitle("Chunks")
        }
        .listRowBackground(Theme.bgPrimary)
    }

    private func note(_ text: LocalizedStringKey) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
            .padding(.vertical, 4)
    }

    @ViewBuilder
    private func outcome(_ target: RecordingTarget) -> some View {
        if failedTarget == target, let failure {
            Label(failure, systemImage: "exclamationmark.triangle")
                .font(.caption)
                .foregroundStyle(Theme.danger)
        }
    }
}
#endif
