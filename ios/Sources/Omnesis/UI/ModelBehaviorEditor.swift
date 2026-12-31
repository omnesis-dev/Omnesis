// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// MARK: - Provider-specific inference controls

/// The rows that edit exactly the options advertised for the currently assigned
/// model. Unset values keep the provider default rather than guessing a
/// universal low/medium/high mapping.
@available(iOS 17.0, *)
struct ModelBehaviorEditor: View {
    let assignment: String
    let metadata: ModelControls
    let initialValues: ModelBehaviorValues

    @State private var reasoningChoice: String
    @State private var effortChoice: String?
    @State private var budgetText: String
    @State private var autosave: ModelBehaviorAutosaveController
    @State private var previewError: String?
    @FocusState private var budgetFocused: Bool

    init(
        assignment: String,
        metadata: ModelControls,
        initialValues: ModelBehaviorValues,
        onSave: @escaping (String, ModelBehaviorValues, ModelBehaviorValues) async throws -> String = { _, _, _ in "" }
    ) {
        self.assignment = assignment
        self.metadata = metadata
        self.initialValues = initialValues
        _reasoningChoice = State(initialValue: initialValues.reasoningEnabled.map { $0 ? "on" : "off" } ?? "default")
        _effortChoice = State(initialValue: initialValues.reasoningEffort)
        _budgetText = State(initialValue: initialValues.reasoningBudgetTokens.map(String.init) ?? "")
        _previewError = State(initialValue: nil)
        _autosave = State(initialValue: ModelBehaviorAutosaveController(
            initialValues: initialValues,
            messageForError: deviceGatewayMessage,
            save: { values, expectedValues in try await onSave(assignment, values, expectedValues) }
        ))
    }

    #if DEBUG
    init(
        assignment: String,
        metadata: ModelControls,
        initialValues: ModelBehaviorValues,
        previewError: String
    ) {
        self.init(assignment: assignment, metadata: metadata, initialValues: initialValues)
        _previewError = State(initialValue: previewError)
    }

    init(
        assignment: String,
        metadata: ModelControls,
        initialValues: ModelBehaviorValues,
        previewReasoningChoice: String
    ) {
        self.init(assignment: assignment, metadata: metadata, initialValues: initialValues)
        _reasoningChoice = State(initialValue: previewReasoningChoice)
    }

    init(
        assignment: String,
        metadata: ModelControls,
        initialValues: ModelBehaviorValues,
        previewConflict: Bool,
        previewEffortChoice: String
    ) {
        self.init(assignment: assignment, metadata: metadata, initialValues: initialValues)
        let controller = ModelBehaviorAutosaveController(initialValues: initialValues) { _, _ in "" }
        controller.hasConflict = previewConflict
        controller.error = previewConflict ? ModelBehaviorAutosaveController.conflictMessage : nil
        _autosave = State(initialValue: controller)
        _effortChoice = State(initialValue: previewEffortChoice)
    }
    #endif

    var body: some View {
        // Any row on screen answers a change; each handler leaves nothing for a second one to do.
        rows
            .onChange(of: autosave.resetGeneration) { _, _ in
                reasoningChoice = "default"
                effortChoice = nil
                budgetText = ""
            }
            .onChange(of: initialValues) { _, fresh in
                adoptExternalIfIdle(fresh)
            }
            .onChange(of: autosave.isSaving) { _, busy in
                if !busy,
                   autosave.retryDeferredExternal(initialValues, hasLocalDraft: hasLocalDraft) {
                    syncChoices(initialValues)
                }
            }
    }

    @ViewBuilder
    private var rows: some View {
        let needsReset = ModelManagement.requiresExplicitReset(metadata: metadata, values: autosave.acknowledgedValues)
        if let stale = ModelManagement.staleBehaviorMessage(metadata: metadata, values: autosave.acknowledgedValues) {
            GatewaySettingsNote(text: stale, tint: Theme.warning)
        }
        ForEach(metadata.controls) { control in
            controlRows(control)
                .disabled(autosave.hasConflict || needsReset)
        }
        if let error = previewError ?? autosave.error {
            GroupedOutcome(text: error, failed: true).hairlineFromEdge()
            if !autosave.hasConflict, !metadata.controls.isEmpty, !needsReset {
                GroupedActionRow(title: String(localized: "Retry")) { autosave.submit(candidate()) }
            }
        } else if autosave.isSaving {
            GatewaySettingsWaitingRow(text: String(localized: "Saving…"))
        } else if let notice = autosave.notice {
            GroupedOutcome(text: notice).hairlineFromEdge()
        }
        if needsReset {
            GroupedActionRow(title: String(localized: "Reset to model default"), action: reset)
                .disabled(autosave.hasConflict)
        }
    }

    private func adoptExternalIfIdle(_ fresh: ModelBehaviorValues) {
        guard fresh != autosave.acknowledgedValues,
              autosave.reconcileExternal(fresh, hasLocalDraft: hasLocalDraft) else { return }
        syncChoices(fresh)
    }

    private func syncChoices(_ fresh: ModelBehaviorValues) {
        reasoningChoice = fresh.reasoningEnabled.map { $0 ? "on" : "off" } ?? "default"
        effortChoice = fresh.reasoningEffort
        budgetText = fresh.reasoningBudgetTokens.map(String.init) ?? ""
    }

    private var hasLocalDraft: Bool {
        reasoningChoice != (autosave.acknowledgedValues.reasoningEnabled.map { $0 ? "on" : "off" } ?? "default") ||
            effortChoice != autosave.acknowledgedValues.reasoningEffort ||
            budgetText != (autosave.acknowledgedValues.reasoningBudgetTokens.map(String.init) ?? "")
    }

    @ViewBuilder
    private func controlRows(_ control: ModelControl) -> some View {
        switch (control.key, control.type) {
        case ("reasoningEnabled", "boolean"):
            reasoningRow(control)
        case ("reasoningEffort", "enum"):
            effortRow(control)
        case ("reasoningBudgetTokens", "integer"):
            budgetRows(control)
        default:
            EmptyView()
        }
    }

    private func reasoningRow(_ control: ModelControl) -> some View {
        Picker(control.label, selection: Binding(
            get: { reasoningChoice },
            set: { choice in
                reasoningChoice = choice
                if choice == "off" {
                    effortChoice = nil
                    budgetText = ""
                } else if choice == "on" {
                    clearExclusiveValues(for: "reasoningEnabled")
                }
                autosave.submit(candidate())
            }
        )) {
            Text(String(localized: "Default")).tag("default")
            Text(String(localized: "On")).tag("on")
            Text(String(localized: "Off")).tag("off")
        }
        .pickerStyle(.menu)
        .tint(Theme.textSecondary)
    }

    private func effortRow(_ control: ModelControl) -> some View {
        Picker(control.label, selection: Binding(
            get: { effortChoice },
            set: { value in
                effortChoice = value
                if value != nil { clearExclusiveValues(for: "reasoningEffort") }
                autosave.submit(candidate())
            }
        )) {
            Text(String(localized: "Default")).tag(String?.none)
            // A saved value that the model no longer offers.
            if let effortChoice, !(control.values ?? []).contains(effortChoice) {
                Text(String(localized: "Choose value")).tag(Optional(effortChoice))
            }
            ForEach(control.values ?? [], id: \.self) { value in
                Text(value).tag(Optional(value))
            }
        }
        .pickerStyle(.menu)
        .tint(Theme.textSecondary)
        .disabled(reasoningChoice == "off")
    }

    /// How many tokens the model may reason with, and whether there is a limit at all when the model lets that be lifted.
    @ViewBuilder
    private func budgetRows(_ control: ModelControl) -> some View {
        if control.min == -1 {
            Toggle(String(localized: "No limit on reasoning"), isOn: Binding(
                get: { budgetText == "-1" },
                set: { unlimited in
                    budgetText = unlimited ? "-1" : ""
                    if unlimited { clearExclusiveValues(for: "reasoningBudgetTokens") }
                    autosave.submit(candidate())
                }
            ))
            .tint(Theme.accent)
            .disabled(reasoningChoice == "off")
        }
        if !(control.min == -1 && budgetText == "-1") {
            VStack(alignment: .leading, spacing: 2) {
                Text(control.label).font(.footnote).foregroundStyle(Theme.textSecondary).accessibilityHidden(true)
                TextField(String(localized: "Default"), text: Binding(
                    get: { budgetText },
                    set: { value in
                        budgetText = value
                        if !value.trimmingCharacters(in: .whitespaces).isEmpty {
                            clearExclusiveValues(for: "reasoningBudgetTokens")
                        }
                        autosave.debounceBudget(candidate())
                    }
                ))
                .keyboardType(.numberPad)
                .focused($budgetFocused)
                .frame(minHeight: 28)
                .accessibilityLabel(control.label)
                Text(ModelManagement.budgetHint(control)).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .disabled(reasoningChoice == "off")
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(String(localized: "Done")) {
                        budgetFocused = false
                        autosave.submit(candidate())
                    }
                }
            }
        }
    }

    private func candidate() -> Result<ModelBehaviorValues, Error> {
        do {
            return try .success(ModelManagement.validatedBehaviorValues(
                metadata: metadata,
                initial: autosave.acknowledgedValues,
                reasoningChoice: reasoningChoice,
                effortChoice: effortChoice,
                budgetText: budgetText
            ))
        } catch {
            return .failure(error)
        }
    }

    private func clearExclusiveValues(for key: String) {
        let peers = ModelManagement.exclusiveKeys(for: key, metadata: metadata)
        if peers.contains("reasoningEnabled") { reasoningChoice = "default" }
        if peers.contains("reasoningEffort") { effortChoice = nil }
        if peers.contains("reasoningBudgetTokens") { budgetText = "" }
    }

    private func reset() {
        budgetFocused = false
        autosave.reset()
    }
}

/// The model in use, whether it answers, and what can be set about it: rows of one group. They stay when the backend
/// is unreachable.
@available(iOS 17.0, *)
struct AssignedModelRows: View {
    /// Nil for a model that has no settings of this kind.
    let behavior: ModelManagement.ActiveBehavior?
    let display: ModelDisplay?
    /// Said when the model is another capability's.
    var source: String?
    let unavailable: Bool
    let unavailableReason: String?
    /// Just chosen and still loading, so not unavailable.
    var starting = false
    var onSave: (String, ModelBehaviorValues, ModelBehaviorValues) async throws -> String = { _, _, _ in "" }

    var body: some View {
        GroupedRow(
            title: name,
            caption: provider,
            value: ModelManagement.availabilityWord(unavailable: unavailable, starting: starting),
            valueColor: unavailable && !starting ? Theme.warning : Theme.textSecondary,
            logo: brand,
            shield: display?.confidential == true ? .title : nil,
            detail: source,
            note: !starting && unavailableReason?.isEmpty == false ? unavailableReason : nil
        )
        .hairlineFromEdge()
        if let behavior, !behavior.metadata.controls.isEmpty || behavior.values != ModelBehaviorValues() {
            ModelBehaviorEditor(
                assignment: behavior.assignment,
                metadata: behavior.metadata,
                initialValues: behavior.values,
                onSave: onSave
            )
        }
    }

    private var name: String {
        if let name = display?.modelName, !name.isEmpty { return name }
        return behavior?.assignment ?? display?.providerLabel ?? ""
    }

    private var provider: String? {
        let label = display?.providerLabel ?? behavior?.assignment
        return label == name || label?.isEmpty == true ? nil : label
    }

    private var brand: String {
        if let metadata = behavior?.metadata, metadata.source == "models.dev" { return metadata.providerId }
        return display?.providerId ?? "http"
    }
}

#if DEBUG
@available(iOS 17.0, *)
extension ModelBehaviorEditor {
    static let previewCompactControls = ModelControls(
        providerId: "openai",
        source: "models.dev",
        reasoning: true,
        controls: [
            ModelControl(key: "reasoningEnabled", type: "boolean", label: "Reasoning"),
            ModelControl(key: "reasoningEffort", type: "enum", label: "Reasoning effort", values: ["low", "medium", "high"]),
        ]
    )
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — saved overrides") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: PreviewMocks.modelReasoningControls,
                initialValues: PreviewMocks.modelReasoningValues
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — provider defaults") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: PreviewMocks.modelReasoningControls,
                initialValues: ModelBehaviorValues()
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — save error") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: PreviewMocks.modelReasoningControls,
                initialValues: PreviewMocks.modelReasoningValues,
                previewError: "The model changed while these settings were open. Reload and try again."
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — light appearance") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: PreviewMocks.modelReasoningControls,
                initialValues: PreviewMocks.modelReasoningValues
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.light)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — exclusive options") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openrouter/fictional-reasoning-model",
                metadata: PreviewMocks.modelExclusiveReasoningControls,
                initialValues: ModelBehaviorValues(reasoningEffort: "high")
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — no budget enforcement") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "nvidia/nemotron-example",
                metadata: PreviewMocks.modelUnlimitedBudgetControls,
                initialValues: ModelBehaviorValues(reasoningBudgetTokens: -1)
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — catalog options missing") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: ModelControls(providerId: "unknown", source: "unknown", reasoning: nil, controls: []),
                initialValues: ModelBehaviorValues(reasoningEffort: "retired-option")
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — retired effort blocks save") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: PreviewMocks.modelReasoningControls,
                initialValues: ModelBehaviorValues(reasoningEffort: "retired-option"),
                previewReasoningChoice: "on"
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — Off greys compact effort") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: ModelBehaviorEditor.previewCompactControls,
                initialValues: ModelBehaviorValues(reasoningEnabled: false)
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — removed control requires reset") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: ModelControls(
                    providerId: "openai",
                    source: "models.dev",
                    reasoning: true,
                    controls: [ModelControl(key: "reasoningEnabled", type: "boolean", label: "Reasoning")]
                ),
                initialValues: ModelBehaviorValues(reasoningEffort: "retired-option")
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("ModelBehaviorEditor — concurrent update conflict") {
    Form {
        Section {
            ModelBehaviorEditor(
                assignment: "openai/gpt-example-frontier",
                metadata: ModelBehaviorEditor.previewCompactControls,
                initialValues: ModelBehaviorValues(reasoningEffort: "high"),
                previewConflict: true,
                previewEffortChoice: "medium"
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Assigned model — controls beneath model") {
    Form {
        Section {
            AssignedModelRows(
                behavior: ModelManagement.ActiveBehavior(
                    assignment: "openai/gpt-example-frontier",
                    metadata: PreviewMocks.modelReasoningControls,
                    values: PreviewMocks.modelReasoningValues
                ),
                display: ModelDisplay(
                    providerId: "openai",
                    providerLabel: "OpenAI",
                    modelName: "GPT Example Frontier",
                    available: true,
                    configured: true
                ),
                unavailable: false,
                unavailableReason: nil
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Assigned model — no configurable controls") {
    Form {
        Section {
            AssignedModelRows(
                behavior: ModelManagement.ActiveBehavior(
                    assignment: "northstar/chat-v1",
                    metadata: ModelControls(providerId: "unknown", source: "unknown", reasoning: nil, controls: []),
                    values: ModelBehaviorValues()
                ),
                display: ModelDisplay(
                    providerId: "northstar",
                    providerLabel: "Northstar",
                    modelName: "Chat V1",
                    available: true,
                    configured: true
                ),
                unavailable: false,
                unavailableReason: nil
            )
        }
        .groupedRows()
    }
    .groupedPage()
    .preferredColorScheme(.dark)
}
#endif
#endif
