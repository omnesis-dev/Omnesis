// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// Settings › Performance: how much memory the library uses now, and the limits it starts with.
struct DesktopMemoryView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var automatic = true
    @State private var budget = "2048"
    @State private var analyticsAutomatic = true
    @State private var analyticsBudget = "512"
    @State private var residentBytes: Int64?
    @State private var usageUnavailable = false
    @State private var usageRequest = UUID()
    @State private var working = false
    @State private var loaded = false
    /// The limits the library has, to tell whether there is anything to save.
    @State private var current = Limits()
    @State private var restartConfirmation = false
    @State private var awaitingRestart = false
    @State private var saved = false
    @State private var restarted = false
    @State private var problem: String?
    /// `initialUsage` shows a reading before the first measurement; previews and renders use it.
    init(context: DesktopAPIContext? = nil, initialUsage: Int64? = nil) {
        self.context = context
        _residentBytes = State(initialValue: initialUsage)
        _loaded = State(initialValue: initialUsage != nil)
    }

    /// Each limit as typed; nil lets Omnesis decide.
    private struct Limits: Equatable {
        var library: String?
        var charts: String?
    }

    private var chosen: Limits {
        Limits(library: automatic ? nil : budget, charts: analyticsAutomatic ? nil : analyticsBudget)
    }

    private var home: Bool {
        store.state.mode == "home"
    }

    var body: some View {
        DesktopSettingsPane {
            usageCard
            DesktopSection(
                title: "Memory limits",
                footnote: "Choose Automatic to let Omnesis set each limit. Lower limits can slow searches and charts. " +
                    "These limits apply when Omnesis restarts on \(home ? "this Mac" : store.state.homeName ?? "your library computer"). " +
                    "Local AI models and other apps use memory separately."
            ) {
                if !loaded, problem == nil {
                    DesktopLoadingRows(count: 2).accessibilityLabel("Loading memory limits")
                } else {
                    DesktopRowGroup {
                        limitRow(
                            title: "Library",
                            detail: "Searching, answering and keeping your information.",
                            automatic: $automatic,
                            value: $budget,
                            label: "Library limit (MiB)",
                            identifier: "memory-library-size"
                        )
                        DesktopRowSeparator()
                        limitRow(
                            title: "Charts and numbers",
                            detail: "Health, activity and other measurements.",
                            automatic: $analyticsAutomatic,
                            value: $analyticsBudget,
                            label: "Charts limit (MiB)",
                            identifier: "memory-charts-size"
                        )
                    }
                    .disabled(!loaded || working || store.busy)
                    if !valid { DesktopInlineNotice(tone: .error, text: "Enter at least 256 MiB, or choose Automatic.") }
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Button(working ? "Saving…" : "Save Limits") { context?.run { _ in await save() } }
                            .buttonStyle(DesktopButtonStyle(primary: chosen != current))
                            .disabled(working || store.busy || !loaded || !valid || chosen == current)
                            .accessibilityIdentifier("memory-save")
                        if working { DesktopActivityIndicator().controlSize(.small) }
                    }
                }
            }
            if saved { restartCard }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .task(id: context?.id) { await load() }
        .desktopSettingsKeepsCurrent(every: { .seconds(10) }, id: context?.id) { await readUsage() }
        .onChange(of: chosen) { _, _ in
            // Saved limits still wait for a restart while the next ones are being typed.
            if restarted {
                saved = false
                restarted = false
            }
        }
        .onChange(of: store.restartGeneration) { _, _ in
            guard awaitingRestart else { return }
            awaitingRestart = false
            restarted = true
            context?.run { _ in await load(preserveSaved: true) }
        }
        .confirmationDialog("Restart your library now?", isPresented: $restartConfirmation) {
            Button("Restart Library") {
                guard context?.isCurrent == true else { return }
                awaitingRestart = true
                restarted = false
                store.command("restart")
            }
        } message: {
            Text("Search, answers and collection pause for a moment. Your other devices reconnect by themselves.")
        }
    }

    @ViewBuilder
    private var usageCard: some View {
        if usageUnavailable {
            DesktopStatusCard(kind: .attention, title: "Memory use is unavailable", message: "Omnesis will try again automatically.")
                .accessibilityIdentifier("memory-usage")
        } else if let residentBytes {
            DesktopStatusCard(
                kind: .ready,
                title: "Your library is using \(ByteCountFormatter.string(fromByteCount: residentBytes, countStyle: .memory))",
                message: home ? "Measured on this Mac." : "Measured on \(store.state.homeName ?? "your library computer")."
            )
            .accessibilityIdentifier("memory-usage")
        } else {
            DesktopStatusCard(kind: .working, title: "Measuring memory use…").accessibilityIdentifier("memory-usage")
        }
    }

    @ViewBuilder
    private var restartCard: some View {
        if restarted {
            DesktopStatusCard(kind: .ready, title: "Your library restarted with the new limits")
        } else if awaitingRestart, store.busy {
            DesktopStatusCard(kind: .working, title: "Restarting your library…")
        } else if home {
            DesktopStatusCard(kind: .attention, title: "Restart to use the new limits", message: "They take effect when your library starts again.") {
                Button("Restart…") { restartConfirmation = true }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(store.busy || working)
                    .accessibilityIdentifier("memory-restart")
            }
        } else {
            DesktopStatusCard(
                kind: .attention,
                title: "Restart Omnesis on \(store.state.homeName ?? "your library computer")",
                message: "The new limits take effect when the library starts again there."
            )
        }
    }

    private func limitRow(
        title: String,
        detail: String,
        automatic: Binding<Bool>,
        value: Binding<String>,
        label: String,
        identifier: String
    ) -> some View {
        DesktopSettingsRow(title: title, detail: detail) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                if !automatic.wrappedValue {
                    TextField(label, text: value)
                        .desktopField().frame(width: 80).multilineTextAlignment(.trailing)
                        // Outside a form the title is only a placeholder; name the field for VoiceOver.
                        .accessibilityLabel(label)
                        .accessibilityIdentifier(identifier)
                    Text("MiB").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                Picker(title, selection: automatic) {
                    Text("Automatic").tag(true)
                    Text("Custom").tag(false)
                }
                .pickerStyle(.segmented).labelsHidden().frame(width: 170)
            }
        }
    }

    private var valid: Bool {
        (automatic || DesktopMemorySettings.mebibytes(budget) != nil) &&
            (analyticsAutomatic || DesktopMemorySettings.mebibytes(analyticsBudget) != nil)
    }

    private func load(preserveSaved: Bool = false) async {
        guard let context, context.isCurrent else { return }
        working = true
        defer { working = false }
        do {
            let reply: ConfigReply = try await context.request("GET", "admin/config")
            automatic = reply.config.gateway?.memoryLimitMb == nil
            analyticsAutomatic = reply.config.gateway?.analyticsMemoryLimitMb == nil
            budget = String(reply.config.gateway?.memoryLimitMb ?? 2048)
            analyticsBudget = String(reply.config.gateway?.analyticsMemoryLimitMb ?? 512)
            current = chosen
            if !preserveSaved {
                saved = false
                restarted = false
            }
            loaded = true
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read the memory limits. It will try again shortly.")
        }
    }

    private func readUsage() async {
        guard let context, context.isCurrent else { return }
        // Returning to the app can trigger another reading while a poll is still running.
        let request = UUID()
        usageRequest = request
        do {
            let reading: Vitals = try await context.request("GET", "admin/process-vitals?window=10")
            guard usageRequest == request, context.isCurrent, !Task.isCancelled else { return }
            residentBytes = reading.memory.current?.rssBytes
            usageUnavailable = residentBytes == nil
        } catch is CancellationError {} catch {
            guard usageRequest == request, context.isCurrent, !Task.isCancelled else { return }
            residentBytes = nil
            usageUnavailable = true
            DesktopSettingsError.record(error, "Reading memory use failed")
        }
        if !loaded, !working { await load() }
    }

    private func save() async {
        guard let context, context.isCurrent, valid else { return }
        working = true
        defer { working = false }
        let memory: Any
        let analytics: Any
        if automatic { memory = NSNull() }
        else if let value = DesktopMemorySettings.mebibytes(budget) { memory = value }
        else { return }
        if analyticsAutomatic { analytics = NSNull() }
        else if let value = DesktopMemorySettings.mebibytes(analyticsBudget) { analytics = value }
        else { return }
        do {
            let limits = chosen
            let _: ConfigReply = try await context.request(
                "PATCH",
                "admin/config",
                body: ["gateway": ["memoryLimitMb": memory, "analyticsMemoryLimitMb": analytics]]
            )
            current = limits
            saved = true
            restarted = false
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t save the limits. Try again.")
        }
    }

    private struct ConfigReply: Decodable {
        let config: Config
        struct Config: Decodable { let gateway: Gateway? }
        struct Gateway: Decodable { let memoryLimitMb: Int?
            let analyticsMemoryLimitMb: Int?
        }
    }

    private struct Vitals: Decodable {
        let memory: Memory
        struct Memory: Decodable { let current: Current? }
        struct Current: Decodable { let rssBytes: Int64 }
    }
}
