// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension AppStore {
    /// Whether the gateway offers recorded conversations now.
    var recordingsEnabled: Bool {
        statusSnapshot?.recordingsEnabled == true
    }

    /// Recorded conversations, and the check after a restore. `nil` until pairing completes.
    var recordings: RecordingsClient? {
        adminCoord.recordingsClient
    }
}

@available(iOS 17.0, *)
enum RecordingsRoute: Hashable {
    case recording(String)
    case voices
}

/// The Recordings section: every recorded conversation, and the voices the
/// gateway names on its own. This phone does not record one itself.
@available(iOS 17.0, *)
struct RecordingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    @State private var recordings: [RecordingSummary] = []
    @State private var loading = true
    @State private var loadError: Error?
    /// The gateway has Recordings switched off, or does not have them.
    @State private var off = false
    @State private var voices = RecordingVoicesController()
    @State private var path: [RecordingsRoute] = []
    @Binding var menuOpen: Bool

    init(menuOpen: Binding<Bool>) {
        self._menuOpen = menuOpen
    }

    /// Something is still arriving or being transcribed.
    private var moving: Bool {
        recordings.contains { $0.state == "recording" || $0.state == "transcribing" }
    }

    var body: some View {
        NavigationStack(path: $path) {
            RecordingsListContent(
                recordings: recordings,
                loading: loading,
                loadError: loadError,
                off: off,
                voicesOffered: voices.isOffered,
                onOpen: { path.append(.recording($0)) },
                onOpenVoices: { path.append(.voices) },
                onRetry: { Task { await load() } }
            )
            .navigationTitle("Recordings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    MenuToolbarButton(isOpen: $menuOpen)
                }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .refreshable { await load() }
            .navigationDestination(for: RecordingsRoute.self) { route in
                switch route {
                case .recording(let id):
                    RecordingDetailView(recordingId: id) {
                        recordings.removeAll { $0.id == id }
                        path.removeAll()
                    }
                case .voices: RecordingVoicesView(controller: voices)
                }
            }
            .task { await load() }
            .task(id: moving && scenePhase == .active) { await follow() }
            .onChange(of: path) { old, new in
                // Back from a recording whose speakers or title may have changed.
                if new.count < old.count { Task { await load() } }
            }
        }
    }

    private func load() async {
        guard let client = store.recordings else {
            loading = false
            loadError = URLError(.cannotConnectToHost)
            return
        }
        loading = true
        defer { loading = false }
        await read(client)
        if !off, loadError == nil { await voices.load(client: client) }
    }

    private func read(_ client: RecordingsClient) async {
        do {
            recordings = try await client.list()
            off = false
            loadError = nil
        } catch GatewayClient.Error.notFound {
            recordings = []
            off = true
            loadError = nil
        } catch is CancellationError {
            return
        } catch {
            loadError = error
        }
    }

    /// Re-reads the list every few seconds while a recording is under way.
    private func follow() async {
        guard moving, scenePhase == .active, let client = store.recordings else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            if let latest = try? await client.list() { recordings = latest }
        }
    }
}

/// The list, separated from the fetch so a preview can render every state.
@available(iOS 17.0, *)
struct RecordingsListContent: View {
    let recordings: [RecordingSummary]
    var loading = false
    var loadError: Error?
    var off = false
    var voicesOffered = false
    var onOpen: (String) -> Void = { _ in }
    var onOpenVoices: () -> Void = {}
    var onRetry: () -> Void = {}

    var body: some View {
        Group {
            if off {
                RecordingsEmptyState(
                    title: "Recordings are off",
                    detail: "Turn on Recordings in Settings → Omnesis Lab to record conversations."
                )
            } else if let loadError, recordings.isEmpty {
                GatewayErrorView(context: "load recordings", error: loadError, onRetry: onRetry)
            } else if loading, recordings.isEmpty {
                LoadingSkeleton(style: .list).page
            } else if recordings.isEmpty, !voicesOffered {
                empty
            } else {
                list
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private var empty: some View {
        RecordingsEmptyState(
            title: "No recorded conversations yet",
            detail: """
            Record one with the Omnesis app on Android: Recordings in its menu, or the Record conversation tile in Quick Settings.
            """
        )
    }

    private var list: some View {
        List {
            if voicesOffered {
                Section {
                    row("recordings-voices", action: onOpenVoices) {
                        Label("Voices", systemImage: "person.wave.2")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(Theme.textPrimary)
                            .frame(minHeight: 32)
                    }
                }
            }
            Section {
                if recordings.isEmpty {
                    empty.padding(.vertical, 40).listRowBackground(Theme.bgPrimary).listRowSeparator(.hidden)
                }
                ForEach(recordings) { recording in
                    row("recording-\(recording.id)", action: { onOpen(recording.id) }, label: { RecordingRow(recording: recording) })
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }

    private func row(_ id: String, action: @escaping () -> Void, @ViewBuilder label: () -> some View) -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.sm) {
                label().frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(Theme.bgPrimary)
        .accessibilityIdentifier(id)
    }
}

@available(iOS 17.0, *)
struct RecordingsEmptyState: View {
    let title: LocalizedStringKey
    let detail: LocalizedStringKey

    var body: some View {
        VStack(spacing: Theme.Spacing.sm) {
            Text(title)
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
            Text(detail)
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 32)
        .frame(maxWidth: .infinity)
    }
}

@available(iOS 17.0, *)
struct RecordingRow: View {
    let recording: RecordingSummary

    private var facts: String {
        [
            recording.startedAt.map { $0.formatted(date: .abbreviated, time: .shortened) },
            recordingLength(recording.durationMs),
            recordingConversationCount(recording),
        ]
        .compactMap(\.self)
        .joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text(recording.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                Spacer(minLength: 0)
                if recording.state != "done" { RecordingStateChip(state: recording.state) }
            }
            Text(facts)
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
            if let speakers = recordingSpeakerSummary(recording) {
                Text(speakers)
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            if recording.reviewRequired {
                Text(String(localized: "Automatic work paused after restore"))
                    .font(.caption)
                    .foregroundStyle(Theme.warning)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

@available(iOS 17.0, *)
struct RecordingStateChip: View {
    let state: String

    private var tint: Color {
        switch state {
        case "recording": Theme.danger
        case "transcribing": Theme.warning
        case "done": Theme.success
        default: Theme.textSecondary
        }
    }

    var body: some View {
        Text(recordingStateLabel(state))
            .font(.caption2.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(tint.opacity(0.14), in: Capsule())
            .fixedSize()
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Recordings") {
    NavigationStack {
        RecordingsListContent(recordings: PreviewMocks.recordings, voicesOffered: true)
            .navigationTitle("Recordings")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
