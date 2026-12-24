// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The screens under Settings → Gateway settings.
@available(iOS 17.0, *)
enum GatewaySettingsPage: String, Hashable {
    case hub, instructions, storage, connectivity, sweeps, searchIndex, update, configuration, statistics
}

/// The frame every gateway settings screen shares: what was read, a notice while it could not be
/// read again, the change that failed, and the reads while the screen is in front.
@available(iOS 17.0, *)
struct GatewaySettingsScaffold<Value: Sendable, Content: View>: View {
    let title: LocalizedStringKey
    /// Completes "trying to …" in a full-screen error.
    let context: String
    let resource: GatewaySettingsResource<Value>
    /// Why the gateway may not have this screen's route.
    var missing: LocalizedStringKey = "This gateway doesn't have this setting. Update Omnesis on the computer running it."
    /// How soon to read again while the screen is in front.
    var interval: (Value?) -> Duration? = { _ in nil }
    let read: @Sendable (AdminClient) async throws -> Value
    @ViewBuilder let content: (Value) -> Content

    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if let value = resource.value {
                Form {
                    if let error = resource.loadError {
                        GatewaySettingsStaleNotice(error: error) { Task { await load() } }
                    }
                    if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
                    content(value)
                }
                .scrollContentBackground(.hidden)
                .refreshable { await load() }
            } else if let error = resource.loadError {
                if case .notFound? = error as? GatewayClient.Error {
                    ContentUnavailableView(title, systemImage: "gearshape", description: Text(missing))
                } else {
                    GatewayErrorView(context: context, error: error) { Task { await load() } }
                }
            } else {
                LoadingSkeleton(style: .cards, label: String(localized: "Loading…")).page
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: scenePhase) {
            guard scenePhase == .active, !resource.frozen else { return }
            await load()
            while !Task.isCancelled, let pause = interval(resource.value) {
                try? await Task.sleep(for: pause)
                if !Task.isCancelled { await load() }
            }
        }
    }

    private func load() async {
        guard let admin = store.admin else { return }
        await resource.load { try await read(admin) }
    }
}

/// What is on screen was read earlier; the gateway cannot be reached now.
@available(iOS 17.0, *)
struct GatewaySettingsStaleNotice: View {
    let error: Error
    let retry: () -> Void

    var body: some View {
        Section {
            HStack {
                Label(GatewayErrorView.classify(error).title, systemImage: GatewayErrorView.classify(error).symbol)
                    .foregroundStyle(Theme.warning)
                Spacer()
                Button("Retry", action: retry).buttonStyle(.borderless)
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }
}

/// Why the last change was not made. A passkey page the owner closed needs no explanation.
@available(iOS 17.0, *)
struct GatewaySettingsFailureRow: View {
    let error: Error

    var body: some View {
        if (error as? GatewayStepUpError) != .cancelled {
            Section {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(String(localized: "That change was not made"))
                            .font(.body.weight(.semibold))
                        Text(GatewayErrorView.classify(error).detail(for: "make that change"))
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.danger)
                }
                .accessibilityElement(children: .combine)
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }
}

/// An explanation that is part of a form rather than under one section.
@available(iOS 17.0, *)
struct GatewaySettingsNote: View {
    let text: String
    var symbol: String?
    var tint = Theme.textSecondary

    var body: some View {
        if let symbol {
            Label {
                Text(text).font(.footnote).foregroundStyle(Theme.textPrimary)
            } icon: {
                Image(systemName: symbol).foregroundStyle(tint)
            }
        } else {
            Text(text).font(.footnote).foregroundStyle(tint)
        }
    }
}

/// A value to copy: an address, or a command for the gateway's computer.
@available(iOS 17.0, *)
struct GatewaySettingsCopyRow: View {
    let text: String
    @State private var copied = false

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(text)
                .font(Theme.monospace(size: 13))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
            Spacer(minLength: 8)
            Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
                UIPasteboard.general.string = text
                copied = true
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
        }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

func gatewayBytes(_ bytes: Int64?) -> String {
    bytes.map { $0.formatted(.byteCount(style: .file, spellsOutZero: false)) } ?? "–"
}

/// A gateway time, in the reader's own format.
func gatewayTime(_ iso: String?) -> String? {
    guard let iso else { return nil }
    let date = (try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        ?? (try? Date(iso, strategy: .iso8601))
    return date?.formatted(date: .abbreviated, time: .shortened)
}
#endif
