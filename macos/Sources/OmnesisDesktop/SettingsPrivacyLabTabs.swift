// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

// MARK: - Privacy

/// Settings › Privacy: where the library lives and which AI services receive information.
struct DesktopPrivacySettingsView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var overview: ModelsOverview?
    @State private var problem: String?
    @State private var showingPolicies = false

    init(context: DesktopAPIContext?, initialOverview: ModelsOverview? = nil) {
        self.context = context
        _overview = State(initialValue: initialOverview)
    }

    /// The kinds of AI work whose model runs outside the library's computer, with the service name.
    static func offHost(_ overview: ModelsOverview) -> [(title: String, provider: String)] {
        DesktopAIRolePresentation.visible(overview).compactMap { capability in
            guard let display = overview.assignmentDisplays[capability.role], display.configured,
                  overview.inference.assignments[capability.role]?.onHost == false else { return nil }
            return (
                DesktopAIRolePresentation.presentation(for: capability).title,
                DesktopAIProviderCatalog.plainProviderName(display.providerLabel)
            )
        }
    }

    var body: some View {
        let place = store.state.mode == "home" ? "this Mac" : (store.state.homeName ?? "your library computer")
        DesktopSettingsPane {
            if let overview {
                let sent = Self.offHost(overview)
                DesktopStatusCard(
                    kind: .ready,
                    title: "Your library stays on \(place)",
                    message: sent.isEmpty
                        ? "No AI service receives your information."
                        : "AI services you chose receive only what each task needs."
                )
                .accessibilityIdentifier("privacy-summary")
                DesktopSection(
                    title: "AI services that receive information",
                    footnote: "Change these in Settings › AI. Search works without any AI service."
                ) {
                    DesktopRowGroup {
                        if sent.isEmpty {
                            DesktopSettingsRow(title: "None", detail: "Every model you use runs on your library’s computer.", symbol: "checkmark.shield")
                        } else {
                            ForEach(Array(sent.enumerated()), id: \.offset) { index, entry in
                                if index > 0 { DesktopRowSeparator() }
                                DesktopSettingsRow(
                                    title: entry.title,
                                    detail: "Sends what it needs to \(entry.provider)",
                                    symbol: "arrow.up.forward.app",
                                    open: { store.settingsTab = DesktopSettingsTab.ai.rawValue }
                                )
                            }
                        }
                    }
                }
            } else if let problem {
                DesktopStatusCard(kind: .attention, title: "Privacy details aren’t available right now", message: problem)
            } else {
                DesktopLoadingRows(count: 3)
            }
            DesktopSection(title: "Other apps") {
                DesktopRowGroup {
                    DesktopSettingsRow(
                        title: "Assistants",
                        detail: "Choose which assistants may ask Omnesis and what they may see.",
                        symbol: "person.badge.key",
                        open: { store.destination = .assistants }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Privacy policies",
                        detail: "Decide what may leave your library in an answer.",
                        symbol: "hand.raised",
                        open: { showingPolicies = true }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Audit",
                        detail: "See what each assistant asked and what it received.",
                        symbol: "list.bullet.clipboard",
                        open: { store.destination = .audit }
                    )
                }
            }
            Text("The connection service only carries encrypted traffic between your devices; it can’t read your library.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
        }
        .desktopSettingsKeepsCurrent(every: { .seconds(60) }, id: context?.id) { await load() }
        .desktopPage(isPresented: $showingPolicies) { DesktopPrivacyPoliciesView().environment(store) }
    }

    private func load() async {
        guard let context, context.isCurrent else { return }
        do {
            let fresh = try await context.perform { try await $0.admin.modelOverview() }
            guard context.isCurrent else { return }
            overview = fresh
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read which services are in use. It will try again shortly.")
        }
    }
}

// MARK: - Lab

/// One experimental feature the library offers.
struct DesktopLabFeature: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let description: String
    var enabled: Bool
}

/// Settings › Lab, shown only when the library offers experimental features.
struct DesktopLabSettingsView: View {
    let context: DesktopAPIContext?
    @State private var features: [DesktopLabFeature]
    @State private var loaded: Bool
    @State private var changing: String?
    @State private var problem: String?

    private struct Snapshot: Decodable { let features: [DesktopLabFeature] }

    init(context: DesktopAPIContext?, initialFeatures: [DesktopLabFeature]? = nil) {
        self.context = context
        _features = State(initialValue: initialFeatures ?? [])
        _loaded = State(initialValue: initialFeatures != nil)
    }

    /// Whether the library offers the Lab; it answers only when experimental features are on.
    static func available(_ context: DesktopAPIContext?) async -> Bool {
        guard let context else { return false }
        let snapshot: Snapshot? = try? await context.request("GET", "admin/lab")
        return snapshot != nil
    }

    var body: some View {
        DesktopSettingsPane {
            DesktopStatusCard(
                kind: .attention,
                title: "Experimental features",
                message: "These may change or stop working. Turning one off keeps what it already made."
            )
            if !loaded, problem == nil {
                DesktopLoadingRows(count: 3)
            } else {
                DesktopRowGroup {
                    ForEach(Array(features.enumerated()), id: \.element.id) { index, feature in
                        if index > 0 { DesktopRowSeparator() }
                        DesktopSettingsRow(title: feature.name, detail: feature.description, symbol: "flask") {
                            Toggle(feature.name, isOn: Binding(
                                get: { feature.enabled },
                                set: { value in context?.run { _ in await set(feature.id, value) } }
                            ))
                            .toggleStyle(.switch).labelsHidden().disabled(changing != nil)
                            .accessibilityIdentifier("lab-" + feature.id)
                        }
                    }
                }
            }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .task(id: context?.id) { if !loaded { await load() } }
    }

    private func load() async {
        guard let context else { return }
        do {
            let snapshot: Snapshot = try await context.request("GET", "admin/lab")
            features = snapshot.features
            loaded = true
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read the experimental features.")
        }
    }

    private func set(_ id: String, _ enabled: Bool) async {
        guard let context else { return }
        changing = id
        defer { changing = nil }
        do {
            let snapshot: Snapshot = try await context.request("PUT", "admin/lab/" + id, body: ["enabled": enabled])
            features = snapshot.features
            problem = nil
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t change this feature. Try again.")
        }
    }
}
