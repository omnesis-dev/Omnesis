// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What paired browsers may capture: a pause, the excluded sites, and page
/// screenshots.
@available(iOS 17.0, *)
struct WebCaptureSettingsScreen: View {
    @Environment(AppStore.self) private var store

    /// The source paired browsers write to; nil looks it up by what its type
    /// declares.
    let sourceId: String?
    @State private var browserType: String?
    @State private var editor: WebCaptureEditor
    @State private var input = ""
    @State private var purge = false
    @State private var invalid: String?
    @State private var purging: String?
    /// Where the last change was made, so what it did shows beside it.
    @State private var acted: Place

    enum Place { case pause, add, excluded, screenshots }

    private let now: Date?

    /// `editor` fills the screen without a request, and `now` fixes the time a
    /// pause is read against; previews and snapshots pass both.
    /// `acted` is where the editor's own note or error belongs.
    init(sourceId: String? = nil, editor: WebCaptureEditor? = nil, acted: Place = .add, now: Date? = nil) {
        self.sourceId = sourceId
        _editor = State(initialValue: editor ?? WebCaptureEditor())
        _acted = State(initialValue: acted)
        self.now = now
    }

    /// The whole source is paused, so no browser captures whatever the policy
    /// says.
    private var sourcePaused: Bool {
        store.sources.first { source in
            if let sourceId { source.id == sourceId } else { source.type == browserType }
        }?.enabled == false
    }

    var body: some View {
        Group {
            if let policy = editor.policy {
                Form {
                    pauseSection(policy)
                    addSection
                    excludedSection(policy)
                    if let screenshots = policy.screenshots { screenshotsSection(screenshots) }
                }
                .textCase(nil)
                .groupedPage()
                .scrollDismissesKeyboard(.interactively)
            } else if let error = editor.loadError {
                GatewayErrorView(context: SourceAdminCopy.captureMenu, error: error) { Task { await load() } }
            } else {
                LoadingSkeleton(style: .cards).padding(Theme.Spacing.lg)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(SourceAdminCopy.captureMenu)
        .navigationBarTitleDisplayMode(.inline)
        .task { if editor.policy == nil { await load() } }
        .alert(
            purging.map(SourceAdminCopy.captureExcludeTitle) ?? "",
            isPresented: Binding(get: { purging != nil }, set: { if !$0 { purging = nil } }),
            presenting: purging
        ) { domain in
            Button(SourceAdminCopy.captureExclude, role: .destructive) { exclude(domain, purge: true) }
            Button(SourceAdminCopy.cancel, role: .cancel) {}
        } message: { domain in
            Text(SourceAdminCopy.capturePurgeWarning(domain))
        }
        .omnesisColorScheme()
    }

    @ViewBuilder
    private func pauseSection(_ policy: WebCapturePolicy) -> some View {
        if sourcePaused {
            Section { paused(SourceAdminCopy.captureSourcePaused) }.groupedRows()
        } else if let pause = policy.pause, pause.inForce(at: now ?? Date()) {
            Section {
                paused(pause.end.map {
                    SourceAdminCopy.capturePausedUntil($0.formatted(date: .abbreviated, time: .shortened))
                } ?? SourceAdminCopy.capturePausedOpen)
                GroupedActionRow(title: SourceAdminCopy.captureResume, symbol: "play.circle", running: running(.pause)) {
                    act(.pause) { await $0.resume(client: $1) }
                }
            } footer: {
                outcome(.pause)
            }
            .groupedRows()
        } else {
            Section {
                pauseRow(SourceAdminCopy.capturePauseHour, 3600)
                pauseRow(SourceAdminCopy.capturePauseDay, 86400)
                pauseRow(SourceAdminCopy.capturePauseOpen, nil)
            } header: {
                Text(SourceAdminCopy.capturePauseTitle)
            } footer: {
                outcome(.pause)
            }
            .groupedRows()
        }
    }

    private func paused(_ text: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(SourceAdminCopy.capturePaused).font(.headline).foregroundStyle(Theme.textPrimary)
                Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "pause.circle.fill").foregroundStyle(Theme.warning)
        }
        .accessibilityElement(children: .combine)
    }

    private func pauseRow(_ label: String, _ length: TimeInterval?) -> some View {
        GroupedActionRow(title: label) { act(.pause) { await $0.pause(for: length, client: $1) } }.disabled(editor.busy)
    }

    private var addSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                TextField(SourceAdminCopy.captureAddDomain, text: $input)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .onChange(of: input) { invalid = nil }
                if let invalid { AddSourceProblem(text: SourceAdminCopy.captureInvalidDomain(invalid)) }
            }
            .hairlineFromEdge()
            Toggle(SourceAdminCopy.capturePurge, isOn: $purge).tint(Theme.accent)
            GroupedActionRow(title: SourceAdminCopy.captureExclude, running: running(.add), action: submit)
                .disabled(editor.busy || input.trimmingCharacters(in: .whitespaces).isEmpty)
        } header: {
            Text(SourceAdminCopy.captureAddTitle)
        } footer: {
            if hasOutcome(.add) {
                outcome(.add)
            } else {
                Text(SourceAdminCopy.captureExcludedHint)
            }
        }
        .groupedRows()
    }

    private func excludedSection(_ policy: WebCapturePolicy) -> some View {
        Section {
            if policy.excludedDomains.isEmpty {
                Text(SourceAdminCopy.captureExcludedEmpty).foregroundStyle(Theme.textSecondary)
            }
            ForEach(policy.excludedDomains, id: \.self) { domain in
                HStack {
                    Text(domain).foregroundStyle(Theme.textPrimary).frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        act(.excluded) { await $0.include(domain, client: $1) }
                    } label: {
                        Image(systemName: "xmark.circle")
                            .foregroundStyle(Theme.textSecondary)
                            .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.borderless)
                    .padding(.vertical, -8)
                    .accessibilityLabel(SourceAdminCopy.captureRemoveDomain(domain))
                    .disabled(editor.busy)
                }
            }
        } header: {
            Text(SourceAdminCopy.captureExcludedTitle)
        } footer: {
            outcome(.excluded)
        }
        .groupedRows()
    }

    private func screenshotsSection(_ screenshots: WebCapturePolicy.Screenshots) -> some View {
        Section {
            Toggle(SourceAdminCopy.captureScreenshots, isOn: Binding(
                get: { screenshots.enabled && screenshots.available },
                set: { on in act(.screenshots) { await $0.setScreenshots(on, client: $1) } }
            ))
            .tint(Theme.accent)
            .disabled(editor.busy || !screenshots.available)
        } footer: {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                outcome(.screenshots)
                Text(screenshots.available
                    ? SourceAdminCopy.captureScreenshotsHint
                    : SourceAdminCopy.captureScreenshotsUnavailable)
            }
        }
        .groupedRows()
    }

    private func running(_ place: Place) -> Bool {
        editor.busy && acted == place
    }

    private func hasOutcome(_ place: Place) -> Bool {
        acted == place && (editor.error != nil || editor.note != nil)
    }

    @ViewBuilder
    private func outcome(_ place: Place) -> some View {
        if acted == place {
            if let error = editor.error {
                ActionOutcomeLine(outcome: ActionOutcome(text: error, failed: true))
            } else if let note = editor.note {
                ActionOutcomeLine(outcome: ActionOutcome(text: note))
            }
        }
    }

    private func submit() {
        guard let domain = captureDomain(input) else {
            invalid = input.trimmingCharacters(in: .whitespacesAndNewlines)
            return
        }
        if purge {
            purging = domain
        } else {
            exclude(domain, purge: false)
        }
    }

    private func exclude(_ domain: String, purge deleting: Bool) {
        act(.add) { editor, client in
            // The field empties only once the gateway took the domain, so a
            // refused one can be corrected.
            if await editor.exclude(domain, purge: deleting, client: client) {
                input = ""
                purge = false
            }
        }
    }

    private func act(_ place: Place, _ change: @escaping @MainActor (WebCaptureEditor, AdminClient) async -> Void) {
        guard let client = store.admin else { return }
        acted = place
        Task { await change(editor, client) }
    }

    private func load() async {
        guard let client = store.admin else { return }
        if sourceId == nil {
            browserType = try? await client.listDescriptors().first(where: \.collectedByBrowsers)?.typeId
        }
        await editor.load(client)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Page capture") {
    NavigationStack {
        WebCaptureSettingsScreen(sourceId: "web:local", editor: WebCaptureEditor(policy: WebCapturePolicy(
            excludedDomains: ["bank.example.com", "health.example.org"],
            screenshots: .init(enabled: false, available: true)
        )))
    }
    .environment(AppStore.preview())
}
#endif
#endif
