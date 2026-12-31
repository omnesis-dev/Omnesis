// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Pure layout over a fixed `overview` so the snapshot test exercises the same
/// view tree the live screen renders. Owns how the last action went and the
/// picker sheet; the mutations themselves delegate to closures.
@available(iOS 17.0, *)
struct ModelsContent: View {
    let overview: ModelsOverview
    /// Host capacity snapshot for the local-model fit badge (nil = no badge).
    var system: SystemInfo?
    /// How far image search has got (nil from a gateway without it).
    var imageSearch: ImageSearchStatus?
    /// How far describing pictures has got (nil from a gateway without it).
    var imageDescriptions: ImageCaptionsStatus?
    var pictureWork: PictureWork?
    /// The work waiting for each model (empty from a gateway that does not say).
    var pending: [ModelPending] = []
    /// The capabilities whose model was just chosen and is still loading.
    var starting: Set<String> = []
    /// Assign a model to a role, and for one that describes pictures say
    /// whether it also describes those already kept; returns the banner text
    /// or throws.
    var onAssign: (String, ModelManagement.PickerOption, Bool?) async throws -> String = { _, _, _ in "" }
    /// Clear a role; returns the banner text or throws.
    var onClear: (String) async throws -> String = { _ in "" }
    var onSaveBehavior: (String, String, ModelBehaviorValues, ModelBehaviorValues) async throws -> String = { _, _, _, _ in "" }
    /// Start a gateway-side download for a catalog id; returns banner text.
    var onInstall: (String) async throws -> String = { _ in "" }
    /// Cancel an in-flight download for a catalog id; returns banner text.
    var onCancelDownload: (String) async throws -> String = { _ in "" }
    /// Uninstall a downloaded local model; returns banner text.
    var onUninstall: (String) async throws -> String = { _ in "" }
    /// Add an HTTP backend from the picker's add affordance; throws on failure.
    var onAddBackend: (NewHttpBackend) async throws -> Void = { _ in }
    /// "Recently used" entries for a capability. Never throws — a failure
    /// yields [], hiding the picker's section.
    var onLoadRecent: (String) async -> [RecentModelEntry] = { _ in [] }
    /// Let AI services outside the library's computer receive information, or stop them.
    var onAllowOutsideServices: (Bool) async throws -> Void = { _ in }
    /// The Decision model sheet changed the config: reload the overview.
    var onDecisionChanged: (DecisionModelChange) async -> Void = { _ in }
    /// Optional deep link that opens one capability's picker on arrival.
    /// Unknown/withheld capabilities safely leave the list up.
    var initialPickerRole: String?

    @State private var outcome: ActionOutcome?
    @State private var pickerRole: CapabilityMeta?
    @State private var busy = false
    @State private var appliedInitialPickerRole = false

    var body: some View {
        Form {
            if let outcome { Section { GroupedOutcome(outcome) }.groupedRows() }
            ForEach(warnings) { warning in
                Section {
                    ModelHealthRow(title: title(of: warning.role), warning: warning)
                } footer: {
                    if warning.id == warnings.last?.id {
                        Text(String(localized: "This warning clears after a successful request or when the model changes."))
                    }
                }
                .groupedRows()
            }
            Section {
                ForEach(orderedCapabilities) { capabilityRow($0) }
            }
            .groupedRows()
            Section {
                NavigationLink {
                    BackendsView()
                } label: {
                    GroupedRow(
                        title: String(localized: "Backends"),
                        caption: String(localized: "Servers and provider keys, shared by every model"),
                        symbol: "server.rack"
                    )
                }
                .accessibilityIdentifier("models.backends")
            }
            .groupedRows()
            // A gateway that does not report the setting has no switch.
            if let allowed = overview.inference.allowRemoteInference {
                OutsideAIServicesSection(allowed: allowed, inUse: overview.usesOutsideServices, onChange: onAllowOutsideServices)
            }
        }
        .groupedPage()
        .sheet(item: $pickerRole) { cap in
            sheet(cap).omnesisColorScheme()
        }
        .task {
            guard !appliedInitialPickerRole else { return }
            appliedInitialPickerRole = true
            guard let initialPickerRole else { return }
            pickerRole = overview.capabilities.first { $0.role == initialPickerRole && DecisionModelSetup.isConfigurable($0, in: overview) }
        }
    }

    @ViewBuilder
    private func sheet(_ cap: CapabilityMeta) -> some View {
        if cap.backendFamily == DecisionModelSetup.backendFamily {
            DecisionModelSheet(overview: overview, starting: starting.contains(cap.role), onChanged: onDecisionChanged)
        } else {
            ModelPickerSheet(
                cap: cap,
                overview: overview,
                system: system,
                imageSearch: imageSearch,
                imageDescriptions: imageDescriptions,
                pictureWork: PictureModelSections.serves(cap.role) ? pictureWork : nil,
                pending: pending(for: cap),
                starting: starting.contains(cap.role),
                currentlyConfigured: cap.defaultsToAgent
                    ? !cap.followsAgent(in: overview)
                    : ModelManagement.isConfigured(overview.inference.assignments[cap.role]),
                busy: busy,
                outcome: outcome,
                onPick: { option in runAssign(role: cap.role, option: option) },
                onPickDescriber: { option, describesExisting in
                    runAssign(role: cap.role, option: option, describesExisting: describesExisting)
                },
                onClear: { runClear(role: cap.role) },
                onSaveBehavior: { assignment, values, expectedValues in
                    try await onSaveBehavior(cap.role, assignment, values, expectedValues)
                },
                onInstall: { id in runLifecycle { try await onInstall(id) } },
                onCancelDownload: { id in runLifecycle { try await onCancelDownload(id) } },
                onUninstall: { id in runLifecycle { try await onUninstall(id) } },
                onAddBackend: onAddBackend,
                onLoadRecent: onLoadRecent
            )
        }
    }

    private var warnings: [ModelHealthWarning] {
        overview.inference.health?.warnings ?? []
    }

    private func title(of role: String) -> String {
        overview.capabilities.first { $0.role == role }?.localizedTitle ?? ModelManagement.roleLabel(role)
    }

    /// Keep the core pipeline first, then the roles that reason over the corpus.
    /// The gateway withholds experimental capabilities in non-experimental mode,
    /// so this renders whatever is actually available — no client gating logic.
    private var orderedCapabilities: [CapabilityMeta] {
        overview.capabilities.filter { $0.section != "cognition" }
            + overview.capabilities.filter { $0.section == "cognition" }
    }

    private func pending(for cap: CapabilityMeta) -> ModelPending? {
        pending.first { $0.role == cap.role }
    }

    /// The work waiting for a model, or how far one that works through the
    /// kept pictures has got.
    private func progress(of cap: CapabilityMeta) -> String? {
        if let waiting = pending(for: cap)?.listLine { return waiting }
        switch cap.role {
        case ImageSearchProgressRows.role:
            guard let imageSearch, imageSearch.state == .indexing || imageSearch.state == .ready else { return nil }
            return imageSearch.summary
        case PictureModelSections.describerRole:
            let status = imageDescriptions?.detailed(by: pictureWork?.descriptions)
            guard let status, status.state == .describing || status.state == .ready else { return nil }
            return status.summary
        default:
            return nil
        }
    }

    @ViewBuilder
    private func capabilityRow(_ cap: CapabilityMeta) -> some View {
        let configurable = DecisionModelSetup.isConfigurable(cap, in: overview)
        let row = ModelCapabilityRow(
            cap: cap,
            overview: overview,
            progress: progress(of: cap),
            starting: starting.contains(cap.role),
            configurable: configurable
        )
        if configurable {
            GroupedOpenRow {
                outcome = nil
                pickerRole = cap
            } label: { row }
                .disabled(busy)
                .accessibilityIdentifier("models.\(cap.role)")
        } else {
            row.accessibilityIdentifier("models.\(cap.role)")
        }
    }

    /// Run a local-model lifecycle mutation (install / cancel / uninstall),
    /// keeping the picker open (so progress is visible) and surfacing the result
    /// over the page, as assign and clear do.
    private func runLifecycle(_ op: @escaping () async throws -> String) {
        busy = true
        outcome = nil
        Task {
            defer { busy = false }
            do {
                outcome = try await ActionOutcome(text: op())
            } catch {
                outcome = ActionOutcome(text: "Failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }

    private func runAssign(role: String, option: ModelManagement.PickerOption, describesExisting: Bool? = nil) {
        busy = true
        outcome = nil
        Task {
            defer { busy = false }
            do {
                outcome = try await ActionOutcome(text: onAssign(role, option, describesExisting))
                if PictureModelSections.serves(role) { await pictureWork?.refresh() }
            } catch {
                outcome = ActionOutcome(text: "Assign failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }

    private func runClear(role: String) {
        pickerRole = nil
        busy = true
        outcome = nil
        Task {
            defer { busy = false }
            do {
                outcome = try await ActionOutcome(text: onClear(role))
            } catch {
                outcome = ActionOutcome(text: "Clear failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }
}

/// What a model is used for, the model that does it now, and whether that works.
@available(iOS 17.0, *)
private struct ModelCapabilityRow: View {
    let cap: CapabilityMeta
    let overview: ModelsOverview
    /// How far it has got through what it works on, when it says.
    var progress: String?
    var starting = false
    /// False for a role this app cannot configure.
    let configurable: Bool

    var body: some View {
        let status = ModelManagement.capabilityStatus(cap, overview: overview, starting: starting)
        GroupedRow(
            title: cap.localizedTitle,
            caption: status.model,
            symbol: ModelCapabilityIcon.symbol(cap.icon),
            value: status.word,
            valueColor: status.state == .warn && !status.starting ? Theme.warning : Theme.textSecondary,
            shield: status.confidential ? .caption : nil,
            detail: lines([
                status.state == .off ? nil : ModelManagement.capabilitySummary(cap, overview: overview),
                progress,
                configurable ? nil : String(localized: "Configure this model from the portal."),
            ]),
            note: status.reason
        )
    }

    private func lines(_ parts: [String?]) -> String? {
        let present = parts.compactMap(\.self)
        return present.isEmpty ? nil : present.joined(separator: "\n")
    }
}

/// A model that keeps failing: which, why, and since when.
@available(iOS 17.0, *)
private struct ModelHealthRow: View {
    let title: String
    let warning: ModelHealthWarning

    var body: some View {
        LeadingRow(symbolOnTop: true) {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.warning)
        } content: {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                GroupedRow(
                    title: String(localized: "\(title) repeatedly failed"),
                    caption: warning.assignment,
                    titleColor: Theme.warning
                )
                Text(warning.message).font(.subheadline).foregroundStyle(Theme.textPrimary)
                Text(count).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
        .accessibilityElement(children: .combine)
    }

    private var count: String {
        let last = Date(timeIntervalSince1970: warning.lastFailedAt / 1000).formatted(date: .abbreviated, time: .shortened)
        return String(localized: "At least \(warning.consecutiveFailures) failures in a row · Last failure \(last)")
    }
}
#endif
