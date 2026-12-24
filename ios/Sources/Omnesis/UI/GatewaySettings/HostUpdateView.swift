// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Updates the computer that runs the gateway, and says it is updated only once the new version answers.
@available(iOS 17.0, *)
struct HostUpdateView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: HostUpdateModel

    init(model: HostUpdateModel? = nil) {
        _model = State(initialValue: model ?? HostUpdateModel())
    }

    /// Only a gateway that takes the owner's decisions from the app lets a phone start its update.
    private var allowed: Bool {
        model.frozen || store.statusSnapshot?.capabilities.supportsOwnerActions == true
    }

    var body: some View {
        Group {
            if !allowed {
                unavailable
            } else if model.loaded || model.phase != .idle {
                Form {
                    if let error = model.loadError, !model.following {
                        GatewaySettingsStaleNotice(error: error) { Task { await model.load(store.admin) } }
                    }
                    if let failure = model.failure { GatewaySettingsFailureRow(error: failure) }
                    status
                    devices
                }
                .scrollContentBackground(.hidden)
                .refreshable { await model.load(store.admin) }
            } else if let error = model.loadError {
                GatewayErrorView(context: "check for an update", error: error) { Task { await model.load(store.admin) } }
            } else {
                LoadingSkeleton(style: .cards, label: String(localized: "Checking…")).page
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary)
        .navigationTitle("Gateway update")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(scenePhase == .active)\(allowed)\(model.following)") {
            guard scenePhase == .active, allowed else { return }
            if model.following {
                await model.run(store.admin)
            } else if !model.loaded {
                await model.load(store.admin)
            }
        }
        .onChange(of: model.phase) { _, phase in
            if case .updated = phase { Task { await store.refreshGatewayStats() } }
        }
        .confirmationDialog(
            "Update the gateway?",
            isPresented: Binding(get: { model.confirming != nil }, set: { if !$0 { model.confirming = nil } }),
            titleVisibility: .visible,
            presenting: model.confirming
        ) { plan in
            Button("Update to \(plan.targetVersion)") { Task { await model.start(plan, store.admin) } }
        } message: { plan in
            Text(String(localized: """
            Omnesis \(plan.currentVersion) is replaced by \(plan.targetVersion). The gateway restarts, so search, \
            sync and this app stop reaching it for a few minutes. The app reconnects by itself.
            """))
        }
    }

    private var unavailable: some View {
        Form {
            Section {
                GatewaySettingsNote(text: String(localized:
                    "This gateway can't be updated from the app yet. Run this command on the computer running it:"))
                GatewaySettingsCopyRow(text: "omnesis update")
            }
            .listRowBackground(Theme.bgSecondary)
        }
        .scrollContentBackground(.hidden)
    }

    private var status: some View {
        Section {
            if let version = model.version { LabeledContent("Installed", value: version) }
            switch model.phase {
            case .idle: plan
            case .starting(let target): progress(target, String(localized: "Starting…"))
            case .updating(let target, let reconnecting):
                progress(
                    target,
                    reconnecting
                        ? String(localized: "The gateway is restarting. Reconnecting…")
                        : String(localized: "Updating the gateway…")
                )
            case .updated(let version):
                GatewaySettingsNote(
                    text: String(localized: "Updated. The gateway now runs \(version)."),
                    symbol: "checkmark.circle.fill",
                    tint: Theme.success
                )
            case .notRunning(let target, let running):
                problem(String(localized:
                    "The updater finished, but the gateway still runs \(running ?? "–") instead of \(target). Restart it on its computer."))
            case .failed(let target, let detail):
                problem([String(localized: "The update to \(target) failed."), detail].compactMap(\.self).joined(separator: " "))
                plan
            case .unreachable:
                problem(String(localized:
                    "The gateway has not come back. Check it on the computer running it: the update may still be finishing there."))
                Button("Check again") { Task { await model.load(store.admin) } }
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    @ViewBuilder
    private var plan: some View {
        if let plan = model.plan {
            LabeledContent("Available", value: plan.targetVersion)
            if plan.supported == false {
                GatewaySettingsNote(text: plan.unsupportedReason ?? String(localized: "This gateway cannot start its own update."))
                GatewaySettingsCopyRow(text: "omnesis update")
            } else {
                Button("Update the gateway…") { Task { await model.review(store.admin) } }
            }
        } else {
            GatewaySettingsNote(
                text: String(localized: "The gateway is up to date."), symbol: "checkmark.circle.fill", tint: Theme.success
            )
        }
    }

    private var devices: some View {
        Section {
            NavigationLink(value: SettingsDestination.devices) { Label("Devices", systemImage: "laptopcomputer.and.iphone") }
        } footer: {
            Text(String(localized: "Your other computers are updated from Devices."))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func progress(_ target: String, _ text: String) -> some View {
        HStack(spacing: 12) {
            ProgressView()
            VStack(alignment: .leading, spacing: 2) {
                Text(text)
                Text(String(localized: "Target \(target)")).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func problem(_ text: String) -> some View {
        GatewaySettingsNote(text: text, symbol: "exclamationmark.triangle.fill", tint: Theme.danger)
    }
}
#endif
