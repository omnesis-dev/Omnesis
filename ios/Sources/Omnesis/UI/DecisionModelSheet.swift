// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The screens pushed inside the Decision model sheet.
enum DecisionRoute: Hashable {
    case providers
    case form(DecisionModelSetup.Choice)
}

/// Sets up the Decision model, mirroring the portal's Decision card: the
/// current model with a Verify check and "Change provider", which walks one
/// decision per page through the provider list and that provider's form. Saving is one `PATCH
/// /admin/config` (TypeSafe's key goes to its credential route first), after
/// which the new model is verified and its result shown as the gateway wrote it.
@available(iOS 17.0, *)
struct DecisionModelSheet: View {
    let overview: ModelsOverview
    /// The model in use was just chosen and is still loading.
    var starting = false
    /// Reload the overview after the config changed.
    var onChanged: (DecisionModelChange) async -> Void = { _ in }

    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.dismiss) private var dismiss

    @State private var path: [DecisionRoute] = []
    @State private var verifying = false
    @State private var verifyResult: DecisionVerifyResult?
    /// The model the shown verify result was asked about.
    @State private var verifiedModel: String?
    @State private var verifyError: String?
    @State private var clearing = false
    @State private var clearError: String?

    /// Fixed calls for previews; nil uses the paired gateway.
    private let previewActions: DecisionModelActions?

    init(
        overview: ModelsOverview,
        starting: Bool = false,
        onChanged: @escaping (DecisionModelChange) async -> Void = { _ in }
    ) {
        self.overview = overview
        self.starting = starting
        self.onChanged = onChanged
        previewActions = nil
    }

    #if DEBUG
    /// Preview/snapshot seam: a verify outcome (or none) already on screen,
    /// and no gateway calls.
    init(overview: ModelsOverview, previewVerify: DecisionVerifyResult?, previewStarting: Bool = false) {
        self.overview = overview
        starting = previewStarting
        _verifyResult = State(initialValue: previewVerify)
        _verifiedModel = State(initialValue: DecisionModelSetup.currentVerifyTarget(overview)?.model)
        previewActions = .unavailable
    }
    #endif

    private var actions: DecisionModelActions {
        previewActions ?? .live(store?.admin)
    }

    private var current: ResolvedAssignment? {
        overview.inference.assignments[DecisionModelSetup.role]
    }

    private var display: ModelDisplay? {
        overview.assignmentDisplays[DecisionModelSetup.role]
    }

    /// Why the model chosen here cannot be used at all, such as a backend that was removed.
    private var unusable: String? {
        overview.capabilities.first { $0.role == DecisionModelSetup.role }?.unresolvedModelReason(in: overview)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                if let description = overview.capabilities.first(where: { $0.role == DecisionModelSetup.role })?.description {
                    Section {
                        Text(description)
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                            .pageHeaderRow()
                    }
                }
                currentModel
            }
            .groupedPage()
            .navigationTitle(String(localized: "Decision model"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(String(localized: "Done")) { dismiss() }
                }
            }
            .navigationDestination(for: DecisionRoute.self) { route in
                destination(route)
            }
        }
        .tint(Theme.accent)
        .omnesisColorScheme()
    }

    @ViewBuilder
    private func destination(_ route: DecisionRoute) -> some View {
        switch route {
        case .providers:
            DecisionProviderList(overview: overview) { choice in
                path.append(.form(choice))
            }
        case .form(let choice):
            DecisionBackendForm(
                choice: choice,
                overview: overview,
                actions: actions,
                onSave: { draft in try await save(draft) },
                onRemove: { key in try await remove(key) }
            )
        }
    }

    // MARK: - Current model

    @ViewBuilder
    private var currentModel: some View {
        if let display, display.configured {
            let unavailable = current?.available == false
            let starts = starting && current?.kind != "unresolved"
            Section {
                GroupedRow(
                    title: display.modelName,
                    caption: display.providerLabel,
                    value: ModelManagement.availabilityWord(unavailable: unavailable, starting: starts),
                    valueColor: unavailable && !starts ? Theme.warning : Theme.textSecondary,
                    logo: display.providerId,
                    shield: display.confidential ? .title : nil,
                    note: unavailable && !starts ? current?.reason.flatMap { $0.isEmpty ? nil : $0 } : nil
                )
                .hairlineFromEdge()
                if let target = DecisionModelSetup.currentVerifyTarget(overview) { verifyRows(target) }
                NavigationLink(value: DecisionRoute.providers) {
                    GroupedRow(title: String(localized: "Change provider"))
                }
            } header: {
                GroupHeading(String(localized: "In use"))
            }
            .groupedRows()
            clearAssignment
        } else if let unusable {
            Section {
                UnusableModelRow(
                    assignment: overview.modelSettings[DecisionModelSetup.role]?.assignment ?? String(localized: "Decision model"),
                    reason: unusable
                )
                NavigationLink(value: DecisionRoute.providers) {
                    GroupedRow(title: String(localized: "Change provider"))
                }
            } header: {
                GroupHeading(String(localized: "In use"))
            }
            .groupedRows()
            clearAssignment
        } else {
            Section {
                GroupedRow(
                    title: String(localized: "No decision model yet"),
                    caption: String(localized: "Run a decision model on the gateway's computer, or use a hosted one.")
                )
                NavigationLink(value: DecisionRoute.providers) {
                    GroupedRow(title: String(localized: "Choose a provider"))
                }
            }
            .groupedRows()
        }
    }

    private var clearAssignment: some View {
        Section {
            GroupedActionRow(
                title: String(localized: "Clear assignment"), destructive: true, running: clearing
            ) { Task { await clear() } }
                .joinedBelow(clearError != nil)
            if let clearError { GroupedOutcome(text: clearError, failed: true).joinedAbove() }
        }
        .groupedRows()
    }

    /// Sends one invented decision, and says under it how the model answered.
    @ViewBuilder
    private func verifyRows(_ target: DecisionModelSetup.VerifyTarget) -> some View {
        let outcome = verifyOutcome
        GroupedActionRow(
            title: String(localized: "Verify"),
            caption: outcome == nil ? String(localized: "Sends one invented decision to check that the model answers.") : nil,
            running: verifying
        ) {
            Task { await runVerify(target) }
        }
        .joinedBelow(outcome != nil)
        if let outcome { GroupedOutcome(outcome).joinedAbove().hairlineFromEdge() }
    }

    private var verifyOutcome: ActionOutcome? {
        if verifying { return nil }
        if let verifyResult {
            let text = DecisionModelSetup.verifyText(verifyResult, model: verifiedModel)
            return ActionOutcome(text: text, failed: !verifyResult.ok)
        }
        return verifyError.map { ActionOutcome(text: $0, failed: true) }
    }

    // MARK: - Gateway calls

    private func save(_ draft: DecisionModelSetup.Draft) async throws {
        let plan = DecisionModelSetup.savePlan(draft, in: overview)
        try await actions.save(plan)
        verifyResult = nil
        verifyError = nil
        await onChanged(.chosen)
        path.removeAll()
        await runVerify(plan.verifyTarget)
    }

    private func remove(_ key: String) async throws {
        let patch = DecisionModelSetup.removalPatch(key: key, in: overview)
        try await actions.remove(patch)
        verifyResult = nil
        verifyError = nil
        await onChanged(patch.assignment == .clear ? .cleared : .kept)
        path.removeAll()
    }

    private func clear() async {
        clearing = true
        clearError = nil
        defer { clearing = false }
        do {
            try await actions.remove(DecisionConfigPatch(assignment: .clear))
            verifyResult = nil
            verifyError = nil
            await onChanged(.cleared)
        } catch {
            clearError = "Clear failed: \(deviceGatewayMessage(error))"
        }
    }

    private func runVerify(_ target: DecisionModelSetup.VerifyTarget) async {
        verifying = true
        verifiedModel = target.model
        defer { verifying = false }
        do {
            verifyResult = try await actions.verify(target)
            verifyError = nil
        } catch {
            verifyResult = nil
            verifyError = deviceGatewayMessage(error)
        }
    }
}
#endif
