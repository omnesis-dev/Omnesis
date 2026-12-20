// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The page for one kind of AI work: what it uses now, the models of every connected service that
/// can do it, grouped by service, and the services not connected yet that could. Choosing a model
/// uses it at once; a model outside the library's computer asks first.
struct DesktopModelCapabilityPage: View {
    let role: String
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var pending: DesktopModelChoice?
    @State private var applying: String?
    @State private var notice: String?
    @State private var problem: String?
    @State private var connecting: DesktopAIProvider?
    /// The heading of the service connected from this page, whose recommended model is offered first.
    @State private var connected: String?
    @State private var opened: DesktopAIProvider?

    private var capability: CapabilityMeta? {
        model.overview?.capabilities.first { $0.role == role }
    }

    private var groups: [DesktopModelChoiceGroup] {
        DesktopModelSelection.groups(model.overview.map { DesktopModelSelection.allChoices(for: role, overview: $0) } ?? [])
    }

    private var services: [DesktopAIProvider] {
        guard let overview = model.overview else { return [] }
        return DesktopAIProviderCatalog.connectable(
            for: role, overview: overview, credentials: model.credentials, libraryOnThisMac: store.state.mode == "home"
        )
    }

    /// A private model is on its way for this work; the owner can still choose another or turn it off.
    private var settingUp: Bool {
        model.setupLine(for: role)?.setup.settingUp == true
    }

    var body: some View {
        let presentation = capability.map(DesktopAIRolePresentation.presentation(for:))
            ?? .init(title: "AI model", detail: "", symbol: "sparkles")
        DesktopSettingsSubpage(
            title: presentation.title,
            subtitle: presentation.detail,
            icon: AnyView(Image(systemName: presentation.symbol).font(.system(size: 20, weight: .semibold))
                .foregroundStyle(DesktopTheme.accent).frame(width: 44, height: 44)
                .background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)))
        ) {
            current
            if let notice { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
            DesktopSection(title: "Choose a model", footnote: footnote) {
                if groups.isEmpty, model.overview?.assignmentDisplays[role]?.configured != true, !settingUp {
                    Text(services.isEmpty
                        ? "No model can do this yet, and no service Omnesis offers can."
                        : "No model can do this yet. Connect a service below and its models appear here.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("model-choices-empty-" + role)
                }
                ForEach(groups) { group in serviceGroup(group) }
                if !groups.isEmpty || model.overview?.assignmentDisplays[role]?.configured == true || settingUp {
                    DesktopRowGroup { offRow }
                }
            }
            if !services.isEmpty {
                DesktopSection(title: "Use another AI service") {
                    DesktopRowGroup {
                        ForEach(Array(services.enumerated()), id: \.element.id) { index, service in
                            if index > 0 { DesktopRowSeparator() }
                            serviceRow(service)
                        }
                    }
                }
            }
        }
        .desktopPage(item: $connecting, onDismiss: noteConnection) { DesktopAIProviderPage(provider: $0, model: model) }
        .confirmationDialog(
            "Send information to \(pending?.provider ?? "this service")?",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            presenting: pending
        ) { choice in
            Button("Use \(choice.model.isEmpty ? choice.title : choice.model)") {
                pending = nil
                model.context?.run { _ in await apply(choice) }
            }
            .accessibilityIdentifier("model-role-confirm-" + role)
        } message: { choice in
            Text(role == "embedder"
                ? "\(choice.provider) receives your documents as Omnesis indexes them. Other models you chose outside your library’s computer may also receive information."
                : "\(choice.provider) receives what Omnesis needs for this work. Other models you chose outside your library’s computer may also receive information.")
        }
    }

    private var footnote: String? {
        groups.contains { !$0.onHost }
            ? "Models from an AI service receive the information each task needs. Private models keep it on your library’s computer."
            : nil
    }

    @ViewBuilder
    private var current: some View {
        if let display = model.overview?.assignmentDisplays[role], display.configured {
            let name = DesktopAIProviderCatalog.plainModelName(display.modelName)
            let provider = DesktopAIProviderCatalog.plainProviderName(display.providerLabel)
            DesktopStatusCard(
                kind: display.available ? .ready : .attention,
                title: display.available ? "Using \(name) · \(provider)" : "\(name) · \(provider) isn’t responding",
                message: display.available ? nil : "Choose another model below, or reconnect \(provider).",
                icon: AnyView(DesktopProviderMark(brandId: display.providerId, size: 40, context: model.context))
            )
            .accessibilityIdentifier("model-current-" + role)
        } else if let setup = model.setupLine(for: role), setup.setup.settingUp {
            DesktopStatusCard(
                kind: .working, title: setup.line,
                message: "Omnesis is setting up \(setup.setup.name ?? "a private model") on your library’s computer "
                    + "and uses it once it’s ready. Choose another model below, or turn this off."
            )
            .accessibilityIdentifier("model-current-" + role)
        } else {
            DesktopStatusCard(
                kind: .off, title: "Not set up",
                message: [model.setupLine(for: role)?.line, "Choose a model below to turn this on."]
                    .compactMap(\.self).joined(separator: " ")
            )
            .accessibilityIdentifier("model-current-" + role)
        }
    }

    /// One service's models under its name. A service just connected from this page offers its
    /// recommended model first, ready to use.
    private func serviceGroup(_ group: DesktopModelChoiceGroup) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopProviderMark(
                    brandId: group.brandId, symbol: group.onHost ? "desktopcomputer" : "sparkles", size: 18, context: model.context
                )
                Text(group.provider).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
            }
            if connected == group.provider, let recommended = group.recommended, !isCurrent(recommended) {
                DesktopStatusCard(
                    kind: .ready,
                    title: "\(group.provider) is connected",
                    message: "Omnesis recommends \(recommended.model.isEmpty ? recommended.title : recommended.model) for this."
                ) {
                    Button("Use \(recommended.model.isEmpty ? recommended.title : recommended.model)") { choose(recommended) }
                        .buttonStyle(DesktopButtonStyle(primary: true)).disabled(applying != nil)
                        .accessibilityIdentifier("model-use-recommended-" + role)
                }
            }
            if group.choices.isEmpty {
                Text("\(group.provider) suggests none of its models for this. Show its other models to use one anyway.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("model-group-none-suggested-\(role)-\(group.provider)")
            } else {
                DesktopRowGroup {
                    ForEach(Array(group.choices.enumerated()), id: \.element.id) { index, choice in
                        if index > 0 { DesktopRowSeparator() }
                        row(choice)
                    }
                }
            }
            if !group.others.isEmpty {
                DesktopModelOtherChoices(
                    role: role, others: group.others, applying: applying, isCurrent: isCurrent, choose: choose
                )
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(group.provider)
        .accessibilityIdentifier("model-group-\(role)-\(group.provider)")
    }

    private func serviceRow(_ service: DesktopAIProvider) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopProviderMark(brandId: service.brandId, symbol: service.symbol, size: 28, context: model.context)
            VStack(alignment: .leading, spacing: 2) {
                Text(service.name).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                Text(service.detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            Button("Connect…") {
                opened = service
                connecting = service
            }
                .accessibilityIdentifier("model-connect-\(role)-\(service.id)")
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("model-service-\(role)-\(service.id)")
    }

    /// After a service's page closes: when the service is now connected, its models are listed and
    /// its recommended one is offered first.
    private func noteConnection() {
        guard let overview = model.overview, let service = opened else { return }
        connected = DesktopAIProviderCatalog.groupName(for: service, overview: overview)
    }

    private func isCurrent(_ choice: DesktopModelChoice) -> Bool {
        guard let display = model.overview?.assignmentDisplays[role], display.configured else { return false }
        switch choice.apply {
        case .assign(let value):
            let assigned = model.overview?.inference.assignments[role]
            if let key = assigned?.backendKey, let used = assigned?.model { return value == key + "/" + used }
            return value.hasSuffix("/" + display.modelName)
        case .activate(let id, _):
            return model.overview?.inference.assignments[role]?.model == id || choice.model == display.modelName
                || display.modelName.hasPrefix(choice.model)
        }
    }

    private func row(_ choice: DesktopModelChoice) -> some View {
        let selected = isCurrent(choice)
        return Button { if !selected { choose(choice) } } label: {
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice.model.isEmpty ? choice.title : choice.model)
                        .font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                    Text(Self.detail(choice))
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                }
                Spacer(minLength: DesktopDesignTokens.Space.medium)
                if applying == choice.id { DesktopActivityIndicator().controlSize(.small) }
                else if selected {
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(DesktopTheme.accent)
                        .accessibilityLabel("In use")
                } else {
                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(applying != nil)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("model-choice-\(role)-\(choice.id)")
    }

    static func detail(_ choice: DesktopModelChoice) -> String {
        let place = choice.onHost ? "Stays on your library’s computer" : "Sends information to \(choice.provider)"
        return choice.recommended ? "Recommended · " + place : place
    }

    private var offRow: some View {
        let off = model.overview?.assignmentDisplays[role]?.configured != true && !settingUp
        return DesktopListRow(
            title: "Don’t use a model for this",
            detail: role == "agent" ? "Search keeps working; Omnesis won’t write answers." : "This work is skipped.",
            action: off || applying != nil ? nil : { model.context?.run { _ in await apply(nil) } }
        ) {
            if applying == "none" { DesktopActivityIndicator().controlSize(.small) }
            else if off { Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(DesktopTheme.accent) }
        }
        .accessibilityIdentifier("model-choice-\(role)-none")
    }

    private func choose(_ choice: DesktopModelChoice) {
        if choice.onHost { model.context?.run { _ in await apply(choice) } } else { pending = choice }
    }

    private func apply(_ choice: DesktopModelChoice?) async {
        applying = choice?.id ?? "none"
        notice = nil
        problem = nil
        defer { applying = nil }
        do {
            try await model.apply(choice, for: role)
            notice = choice.map { "Now using \($0.model.isEmpty ? $0.title : $0.model)." } ?? "Turned off."
        } catch is CancellationError {} catch {
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t change this model. Try again.")
        }
    }
}
