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
    /// The library no longer accepts what this Mac collects, until it signs in again.
    private(set) var disconnected = false

    init(impact: DeviceForgetImpact? = nil, reviewing: Bool = false, data: DeviceForgetData = .keep, failure: String? = nil, disconnected: Bool = false) {
        self.impact = impact
        self.reviewing = reviewing
        self.data = data
        self.failure = failure
        self.disconnected = disconnected
    }

    /// Asks the library whether it still accepts this Mac. A check that fails changes nothing.
    func checkConnection(collector: String?, context: DesktopAPIContext) async {
        guard let collector,
              let page: DesktopAPI.Rows<DesktopDeviceRow> = try? await context.request("GET", "admin/devices") else { return }
        disconnected = page.items.first { $0.id == collector }.map { $0.needsPairing == true || $0.revokedAt != nil } ?? true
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
            impact = try await DesktopDeviceLeaving.impact(of: collector, context: context)
            reviewing = true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "Omnesis couldn’t check what this Mac collects. Try again.")
        }
    }

    /// Settles the library's record of this Mac's collector, then tells the runtime to stop collecting.
    func stop(collector: String?, context: DesktopAPIContext?, store: DesktopStore) async {
        failure = nil
        working = true
        defer { working = false }
        do {
            if let collector, let context {
                try await DesktopDeviceLeaving.forget(collector, impact: impact, data: data, context: context)
            }
            try await store.setCollecting(false)
            reviewing = false
            impact = nil
        } catch let error where DesktopDeviceLeaving.impactChanged(error) {
            await review(collector: collector, context: context)
            failure = "The sources on this Mac changed. Review them and choose again."
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if let reason = error as? DesktopBridgeReplyWaiter.Failure, reason.explained {
                failure = reason.message
                return
            }
            failure = DesktopDevicesModel.failure(error, fallback: "This Mac couldn’t stop collecting. Try again.")
        }
    }

    /// Starts collecting, or signs this Mac in again after its library stopped accepting it. Reconnecting
    /// keeps its sources and what they collected.
    func start(store: DesktopStore, reconnect: Bool = false) async {
        failure = nil
        working = true
        defer { working = false }
        do {
            try await store.setCollecting(true, reconnect: reconnect)
            disconnected = false
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            desktopLibraryLog.error("Collecting could not start: \(String(describing: error), privacy: .private)")
            if let reason = error as? DesktopBridgeReplyWaiter.Failure, reason.explained {
                failure = reason.message
                return
            }
            failure = "This Mac couldn’t \(reconnect ? "reconnect" : "start collecting"). Try again."
        }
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
            } else if model.disconnected, store.state.canOpenLibrary {
                reconnecting
            } else {
                collecting
            }
        }
        .task(id: store.apiContext?.id) {
            guard let context = store.apiContext, !store.state.usesLibraryOnly else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.checkConnection(collector: collector, context: context)
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
            }
        }
        .confirmationDialog("Stop collecting and delete what this Mac collected?", isPresented: $confirmingDelete) {
            Button("Stop and Delete", role: .destructive) { stop() }
        } message: {
            Text("What only this Mac collected is removed from your library. Your original mail, messages and files are not touched.")
        }
    }

    // MARK: States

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

    private var collecting: some View {
        DesktopStatusCard(
            kind: .ready,
            title: "This Mac collects for your library",
            message: "What you add here goes to your library on \(store.state.homeName ?? "your other computer")."
                + (store.state.canOpenLibrary ? "" : " You can stop collecting once that computer is on and online again.")
        ) {
            // The library settles what happens to this Mac's sources, so it has to answer first.
            if store.state.canOpenLibrary {
                stopButton
            }
        }
        .accessibilityIdentifier("collecting-on")
    }

    private var stopButton: some View {
        Button(model.working && store.accountProgress == nil ? "Checking…" : "Stop Collecting…") {
            guard !model.working else { return }
            Task { await model.review(collector: collector, context: store.apiContext) }
        }
        .buttonStyle(DesktopButtonStyle()).disabled(model.working || store.busy)
        .accessibilityIdentifier("collecting-stop")
    }

    @ViewBuilder private var reconnecting: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "This Mac needs to reconnect",
            message: "Your library no longer accepts what it collects. Sign in again to go on collecting, or stop to only use your library here."
        ) {
            if store.accountProgress == nil {
                stopButton.fixedSize()
                Button("Reconnect This Mac") {
                    guard !model.working else { return }
                    Task { await model.start(store: store, reconnect: true) }
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).disabled(model.working || store.busy)
                .fixedSize()
                .accessibilityIdentifier("collecting-reconnect")
            }
        }
        .accessibilityIdentifier("collecting-disconnected")
        if let progress = store.accountProgress { DesktopAccountProgressView(progress: progress) }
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
            DesktopDeviceHistoryChoice(
                device: "this Mac",
                impact: impact,
                data: Binding(get: { model.data }, set: { model.data = $0 }),
                identifier: "collecting-data",
                disabled: model.working
            )
        } else {
            DesktopStatusCard(
                kind: .ready,
                title: "Nothing to move",
                message: "This Mac doesn’t collect any sources right now."
            )
        }
        Text("You can collect from this Mac again later. You then approve it once more and set its sources up again.")
            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("collecting-return")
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
        model.data == .delete && model.impact?.offersDeletion == true
    }

    private func stop() {
        Task { await model.stop(collector: collector, context: store.apiContext, store: store) }
    }
}
