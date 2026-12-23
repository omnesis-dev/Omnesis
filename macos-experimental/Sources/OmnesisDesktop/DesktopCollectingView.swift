// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// Turning collecting on or off for a Mac that uses a library kept on another computer. Turning it off
/// settles the library's record of this Mac with the same choice the Devices page offers when a
/// computer is forgotten: keep what it collected, or delete what only it held.
@MainActor @Observable
final class DesktopCollectingModel {
    /// The sources this Mac collects, reviewed before it stops; nil until a stop is being reviewed.
    var impact: DeviceForgetImpact?
    var data = DeviceForgetData.keep
    var reviewing = false
    var working = false
    var failure: String?

    init(impact: DeviceForgetImpact? = nil, reviewing: Bool = false, data: DeviceForgetData = .keep, failure: String? = nil) {
        self.impact = impact
        self.reviewing = reviewing
        self.data = data
        self.failure = failure
    }

    /// Reads what stopping would affect. A collector the library no longer knows affects nothing.
    func review(collector: String?, context: DesktopAPIContext?) async {
        failure = nil
        data = .keep
        guard let collector, let context else {
            impact = nil
            reviewing = true
            return
        }
        working = true
        defer { working = false }
        do {
            impact = try await context.perform { try await $0.admin.forgetDeviceImpact(id: collector) }
            reviewing = true
        } catch {
            if Self.gone(error) {
                impact = nil
                reviewing = true
            } else if !DesktopPlainFailure.isCancellation(error) {
                failure = DesktopPlainFailure.message(error, fallback: "Omnesis couldn’t check what this Mac collects. Try again.")
            }
        }
    }

    /// Settles the library's record of this Mac's collector, then tells the runtime to stop collecting.
    func stop(collector: String?, context: DesktopAPIContext?, store: DesktopStore) async {
        failure = nil
        working = true
        defer { working = false }
        do {
            if let collector, let context {
                let fingerprint = try await currentFingerprint(collector: collector, context: context)
                if let fingerprint {
                    let choice = impact?.hasSources == true ? data : .keep
                    try await context.perform { try await $0.admin.forgetDevice(id: collector, data: choice, impactFingerprint: fingerprint) }
                }
            }
            try await store.setCollecting(false)
            reviewing = false
            impact = nil
        } catch let refusal as GatewayClient.Error where refusal.gatewayCode == "DEVICE_FORGET_IMPACT_CHANGED" {
            await review(collector: collector, context: context)
            failure = "The sources on this Mac changed. Review them and choose again."
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopDevicesModel.failure(error, fallback: "This Mac couldn’t stop collecting. Try again.")
        }
    }

    func start(store: DesktopStore) async {
        failure = nil
        working = true
        defer { working = false }
        do { try await store.setCollecting(true) } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            desktopLibraryLog.error("Collecting could not start: \(String(describing: error), privacy: .private)")
            failure = "This Mac couldn’t start collecting. Try again."
        }
    }

    /// The reviewed fingerprint, or nil once the library has already forgotten this collector.
    private func currentFingerprint(collector: String, context: DesktopAPIContext) async throws -> String? {
        if let impact { return impact.fingerprint }
        do {
            return try await context.perform { try await $0.admin.forgetDeviceImpact(id: collector) }.fingerprint
        } catch let error where Self.gone(error) { return nil }
    }

    private static func gone(_ error: Error) -> Bool {
        if case .serverError(404, _)? = error as? GatewayClient.Error { return true }
        if case .refusal(404, _, _)? = error as? DesktopAPIError { return true }
        return false
    }
}

/// Settings › General › Collecting on this Mac.
struct DesktopCollectingView: View {
    @Environment(DesktopStore.self) private var store
    @State private var model: DesktopCollectingModel
    @State private var confirmingDelete = false

    @MainActor init(model: DesktopCollectingModel? = nil) {
        _model = State(initialValue: model ?? DesktopCollectingModel())
    }

    private var collector: String? {
        store.api?.connection.collectorDeviceId
    }

    var body: some View {
        DesktopPage(
            title: "Collecting on this Mac",
            subtitle: "Choose whether this Mac adds its own mail, messages and files to your library.",
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if store.state.stopped == true {
                stopped
            } else if store.state.usesLibraryOnly {
                usingOnly
            } else if model.reviewing {
                review
            } else {
                collecting
            }
        }
        .confirmationDialog("Stop collecting and delete what this Mac collected?", isPresented: $confirmingDelete) {
            Button("Stop and Delete", role: .destructive) { stop() }
        } message: {
            Text("What only this Mac collected is removed from your library. Your original mail, messages and files are not touched.")
        }
    }

    // MARK: States

    private var collecting: some View {
    private var stopped: some View {
        DesktopStatusCard(
            kind: .off,
            title: "Omnesis is stopped on this Mac",
            message: "Start Omnesis to change whether this Mac collects."
        ) {
            Button("Start Omnesis") { store.command("connect") }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy)
        }
        .accessibilityIdentifier("collecting-stopped")
    }

        DesktopStatusCard(
            kind: .ready,
            title: "This Mac collects for your library",
            message: "What you add here goes to your library on \(store.state.homeName ?? "your other computer")."
        ) {
            // The library settles what happens to this Mac's sources, so it has to answer first.
            if store.state.canOpenLibrary {
                Button(model.working ? "Checking…" : "Stop Collecting…") {
                    guard !model.working else { return }
                    Task { await model.review(collector: collector, context: store.apiContext) }
                }
                .buttonStyle(DesktopButtonStyle()).disabled(model.working || store.busy)
                .accessibilityIdentifier("collecting-stop")
            }
        }
        .accessibilityIdentifier("collecting-on")
    }

    @ViewBuilder private var usingOnly: some View {
        DesktopStatusCard(
            kind: .off,
            title: "This Mac only uses your library",
            message: "Ask and search work here. Nothing on this Mac is added to your library."
        ) {
            if store.accountProgress == nil {
                Button {
                    Task { await model.start(store: store) }
                } label: {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if model.working { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
                        Text("Collect from This Mac")
                    }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(model.working || store.busy)
                .accessibilityIdentifier("collecting-start")
            }
        }
        .accessibilityIdentifier("collecting-off")
        // Turning collecting on signs this Mac in to your account, step by step, on this page.
        if let progress = store.accountProgress { DesktopAccountProgressView(progress: progress) }
    }

    @ViewBuilder private var review: some View {
        if let impact = model.impact, impact.hasSources {
            DesktopSection(title: "Sources this Mac collects") {
                DesktopRowList(items: impact.sources.map(DesktopCollectingSource.init)) { source in
                    let identity = store.sourceIdentity(source.id, sourceType: source.type)
                    DesktopListRow(
                        title: identity.name,
                        detail: source.shared ? "Your other computers keep collecting it" : nil,
                        art: identity.art
                    )
                }
            }
            DesktopSection(
                title: "What happens to what it collected?",
                footnote: "Your other computers keep collecting. Your original mail, messages and files are not touched."
            ) {
                DesktopRowGroup {
                    option(.keep, detail: "Keep what this Mac already collected searchable.")
                    DesktopRowSeparator()
                    option(.delete, detail: "Remove what only this Mac collected from your library.")
                }
            }
        } else {
            DesktopStatusCard(
                kind: .ready,
                title: "Nothing to move",
                message: "This Mac doesn’t collect any sources right now."
            )
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Spacer()
            if model.working { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
            Button("Cancel") { model.reviewing = false }
                .buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction).disabled(model.working)
            Button(model.working ? "Stopping…" : deleting ? "Stop and Delete…" : "Stop Collecting", role: deleting ? .destructive : nil) {
                guard !model.working else { return }
                if deleting { confirmingDelete = true } else { stop() }
            }
            .buttonStyle(DesktopButtonStyle(primary: true)).disabled(model.working || store.busy)
            .accessibilityIdentifier("collecting-confirm-stop")
        }
    }

    private var deleting: Bool {
        model.data == .delete && model.impact?.hasSources == true
    }

    private func stop() {
        Task { await model.stop(collector: collector, context: store.apiContext, store: store) }
    }

    private func option(_ choice: DeviceForgetData, detail: String) -> some View {
        let selected = model.data == choice
        return Button { model.data = choice } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 16)).foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.decorative)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice == .keep ? "Keep it" : "Delete it").font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .foregroundStyle(choice == .delete && selected ? DesktopTheme.danger : DesktopTheme.ink)
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(model.working)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("collecting-data-\(choice.rawValue)")
    }
}

/// One source in the review, with whether other computers still collect it.
struct DesktopCollectingSource: Identifiable {
    let id: String
    let type: String
    let shared: Bool

    init(_ source: DeviceForgetImpact.Source) {
        id = source.id
        type = source.type
        shared = source.otherDeviceCount > 0
    }
}
