// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

// MARK: - Privacy

/// Settings › Privacy: installation reporting and disclosure of external AI services.
struct DesktopPrivacySettingsView: View {
    let context: DesktopAPIContext?
    @State private var overview: ModelsOverview?
    @State private var problem: String?
    /// The choice shown while the library saves it.
    @State private var choosing: Bool?
    @State private var confirmingRemote = false
    @State private var saveProblem: String?

    init(context: DesktopAPIContext?, initialOverview: ModelsOverview? = nil) {
        self.context = context
        _overview = State(initialValue: initialOverview)
    }

    /// Work that a service outside the library's computer does.
    struct Service {
        let title: String
        let provider: String
        /// What it may receive now.
        let detail: String
        let confidential: Bool
    }

    /// Only some assignment kinds carry onHost. Include services for roles that the
    /// Mac cannot edit, too. A configured service may be unavailable or turned off.
    static func services(_ overview: ModelsOverview) -> [Service] {
        let assignments = overview.inference.assignments
        let visible = DesktopAIRolePresentation.visible(overview).map(\.role)
        let roles = visible + assignments.keys.filter { !visible.contains($0) }.sorted()
        return roles.compactMap { role in
            guard let assignment = assignments[role],
                  let display = overview.assignmentDisplays[role], display.configured,
                  !["local", "disabled", "unresolved", "replay"].contains(assignment.kind),
                  assignment.onHost != true else { return nil }
            if assignment.kind == "http", assignment.onHost == nil,
               let key = assignment.backendKey,
               DesktopModelSelection.isOnHost(overview.inference.backends[key]?.url) { return nil }
            let title = overview.capabilities.first { $0.role == role }.map {
                DesktopAIRolePresentation.presentation(for: $0).title
            } ?? "Other AI tasks"
            let provider = DesktopAIProviderCatalog.plainProviderName(display.providerLabel)
            let detail = if overview.inference.allowRemoteInference == false { "\(provider) · Remote AI is off" }
                else if assignment.available == false { "\(provider) · Unavailable" }
                else { "May send information to \(provider)" }
            return Service(title: title, provider: provider, detail: detail, confidential: display.confidential)
        }
    }

    /// Who receives information once the owner allows it, each named once.
    static func question(_ providers: [String]) -> String {
        var names: [String] = []
        for provider in providers where !names.contains(provider) {
            names.append(provider)
        }
        return "\(names.formatted(.list(type: .and))) will receive what \(names.count == 1 ? "its" : "their") work needs from your library."
    }

    var body: some View {
        DesktopSettingsPane {
            DesktopInstallationReporting(context: context).id(context?.id)
            if let problem {
                DesktopStatusCard(kind: .attention, title: "Privacy details aren’t available right now", message: problem)
            } else if let overview {
                let services = Self.services(overview)
                DesktopSection(title: "External AI services", footnote: "Search works without any AI service.") {
                    if let allowed = overview.inference.allowRemoteInference { remoteSwitch(allowed, services: services) }
                    if let saveProblem { DesktopInlineNotice(tone: .error, text: saveProblem) }
                    if services.isEmpty {
                        Text("No external AI services are listed for your tasks.")
                    } else {
                        let groups = Dictionary(grouping: services, by: { $0.detail })
                        let details = groups.keys.sorted()
                        DesktopRowGroup {
                            ForEach(details, id: \.self) { detail in
                                if detail != details.first { DesktopRowSeparator() }
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: DesktopDesignTokens.Space.small) {
                                        Text(detail).font(DesktopDesignTokens.Typography.body.weight(.medium))
                                        if groups[detail, default: []].contains(where: \.confidential) { DesktopPrivateMark() }
                                    }
                                    Text(groups[detail, default: []].map(\.title).joined(separator: " · "))
                                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(DesktopDesignTokens.Space.medium)
                            }
                        }
                    }
                }
                .accessibilityIdentifier("privacy-summary")
            } else {
                DesktopLoadingRows(count: 3)
            }
            Text("The connection service only carries encrypted traffic between your devices; it can’t read your library.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("privacy-connection")
        }
        .desktopSettingsKeepsCurrent(every: { .seconds(60) }, id: context?.id) { await load() }
        .confirmationDialog("Send information to AI services?", isPresented: $confirmingRemote, titleVisibility: .visible) {
            Button("Allow") { saveRemote(true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(Self.question(overview.map(Self.services)?.map(\.provider) ?? []))
        }
    }

    private func remoteSwitch(_ allowed: Bool, services: [Service]) -> some View {
        let shown = choosing ?? allowed
        return DesktopRowGroup {
            DesktopSettingsRow(
                title: "Use AI services outside your library’s computer",
                detail: shown ? "The services you chose receive what their work needs."
                    : "Nothing is sent to an AI service. Work that needs one is skipped.",
                symbol: "cloud"
            ) {
                Toggle("Use AI services outside your library’s computer", isOn: Binding(get: { shown }, set: { allow in
                    if allow, !services.isEmpty { confirmingRemote = true } else { saveRemote(allow) }
                }))
                .toggleStyle(.switch).labelsHidden()
                .disabled(choosing != nil || context == nil)
                .accessibilityIdentifier("privacy-remote")
            }
        }
    }

    private func saveRemote(_ allow: Bool) {
        guard let context, context.isCurrent, choosing == nil else { return }
        choosing = allow
        saveProblem = nil
        context.run { scope in
            defer { choosing = nil }
            do {
                try await scope.mutate("PATCH", "admin/config", body: ["inference": ["allowRemoteInference": allow]])
                overview = try await scope.perform { try await $0.admin.modelOverview() }
            } catch is CancellationError {} catch {
                saveProblem = DesktopSettingsError.sentence(error, "Omnesis couldn’t save this choice. Try again.")
            }
        }
    }

    private func load() async {
        guard let context, context.isCurrent, choosing == nil else { return }
        do {
            let fresh = try await context.perform { try await $0.admin.modelOverview() }
            // A reading from before a choice was made must not show over it.
            guard context.isCurrent, choosing == nil else { return }
            overview = fresh
            problem = nil
        } catch is CancellationError {} catch {
            guard context.isCurrent else { return }
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read which services are in use. It will try again shortly.")
        }
    }
}
