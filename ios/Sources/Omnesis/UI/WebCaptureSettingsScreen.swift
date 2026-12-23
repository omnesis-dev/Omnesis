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
    private let now: Date?

    /// `editor` fills the screen without a request, and `now` fixes the time a
    /// pause is read against; previews and snapshots pass both.
    init(sourceId: String? = nil, editor: WebCaptureEditor? = nil, now: Date? = nil) {
        self.sourceId = sourceId
        _editor = State(initialValue: editor ?? WebCaptureEditor())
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
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if let policy = editor.policy {
                    if let error = editor.error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .scaledFont(size: 13)
                            .foregroundStyle(Theme.danger)
                    }
                    if let note = editor.note {
                        Text(note).scaledFont(size: 13).foregroundStyle(Theme.success)
                    }
                    pauseSection(policy)
                    excludedSection(policy)
                    if let screenshots = policy.screenshots {
                        screenshotsSection(screenshots)
                    }
                } else if let error = editor.loadError {
                    GatewayErrorView(context: SourceAdminCopy.captureMenu, error: error) {
                        Task { await load() }
                    }
                } else {
                    LoadingSkeleton(style: .cards)
                }
            }
            .padding(Theme.Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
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
            FlatSection(SourceAdminCopy.capturePaused) {
                SourceSheetNote(text: SourceAdminCopy.captureSourcePaused)
            }
        } else if let pause = policy.pause, pause.inForce(at: now ?? Date()) {
            FlatSection(SourceAdminCopy.capturePaused) {
                Text(pause.end.map {
                    SourceAdminCopy.capturePausedUntil($0.formatted(date: .abbreviated, time: .shortened))
                } ?? SourceAdminCopy.capturePausedOpen)
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textPrimary)
                Button(SourceAdminCopy.captureResume) { act { await $0.resume(client: $1) } }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.accent)
                    .disabled(editor.busy)
            }
        } else {
            FlatSection(SourceAdminCopy.capturePauseTitle) {
                HStack(spacing: Theme.Spacing.sm) {
                    pauseButton(SourceAdminCopy.capturePauseHour, 3600)
                    pauseButton(SourceAdminCopy.capturePauseDay, 86400)
                    pauseButton(SourceAdminCopy.capturePauseOpen, nil)
                }
            }
        }
    }

    private func pauseButton(_ label: String, _ length: TimeInterval?) -> some View {
        Button(label) { act { await $0.pause(for: length, client: $1) } }
            .buttonStyle(.bordered)
            .tint(Theme.accent)
            .disabled(editor.busy)
    }

    private func excludedSection(_ policy: WebCapturePolicy) -> some View {
        FlatSection(SourceAdminCopy.captureExcludedTitle) {
            SourceSheetNote(text: SourceAdminCopy.captureExcludedHint)
            if policy.excludedDomains.isEmpty {
                SourceSheetNote(text: SourceAdminCopy.captureExcludedEmpty)
            }
            ForEach(policy.excludedDomains, id: \.self) { domain in
                HStack {
                    Text(domain).scaledFont(size: 15).foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Button {
                        act { await $0.include(domain, client: $1) }
                    } label: {
                        Image(systemName: "xmark.circle")
                            .foregroundStyle(Theme.textSecondary)
                            .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                    }
                    .accessibilityLabel(SourceAdminCopy.captureRemoveDomain(domain))
                    .disabled(editor.busy)
                }
                Divider().background(Theme.borderLight)
            }
            TextField(SourceAdminCopy.captureAddDomain, text: $input)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .padding(.horizontal, Theme.Spacing.md)
                .frame(minHeight: Theme.tapTarget)
                .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(invalid == nil ? Theme.border : Theme.danger))
                .onChange(of: input) { invalid = nil }
            if let invalid {
                Text(SourceAdminCopy.captureInvalidDomain(invalid)).scaledFont(size: 13).foregroundStyle(Theme.danger)
            }
            Toggle(isOn: $purge) {
                Text(SourceAdminCopy.capturePurge).scaledFont(size: 14).foregroundStyle(Theme.textPrimary)
            }
            .tint(Theme.accent)
            Button(SourceAdminCopy.captureExclude, action: submit)
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .disabled(editor.busy || input.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }

    private func screenshotsSection(_ screenshots: WebCapturePolicy.Screenshots) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Divider().background(Theme.border)
            Toggle(isOn: Binding(
                get: { screenshots.enabled && screenshots.available },
                set: { on in act { await $0.setScreenshots(on, client: $1) } }
            )) {
                Text(SourceAdminCopy.captureScreenshots).scaledFont(size: 15).foregroundStyle(Theme.textPrimary)
            }
            .tint(Theme.accent)
            .disabled(editor.busy || !screenshots.available)
            if screenshots.available {
                SourceSheetNote(text: SourceAdminCopy.captureScreenshotsHint)
            } else {
                Text(SourceAdminCopy.captureScreenshotsUnavailable).scaledFont(size: 13).foregroundStyle(Theme.danger)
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
        act { editor, client in
            // The field empties only once the gateway took the domain, so a
            // refused one can be corrected.
            if await editor.exclude(domain, purge: deleting, client: client) {
                input = ""
                purge = false
            }
        }
    }

    private func act(_ change: @escaping @MainActor (WebCaptureEditor, AdminClient) async -> Void) {
        guard let client = store.admin else { return }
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
