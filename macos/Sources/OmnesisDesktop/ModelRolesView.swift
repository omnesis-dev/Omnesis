// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The page for one kind of AI work: what it uses now, and every model that can do it. Choosing a
/// row uses it at once; a model outside the library's computer asks first.
struct DesktopModelCapabilityPage: View {
    let role: String
    let model: DesktopAISettingsModel
    @State private var pending: DesktopModelChoice?
    @State private var applying: String?
    @State private var notice: String?
    @State private var problem: String?
    @State private var showServices = false

    private var capability: CapabilityMeta? {
        model.overview?.capabilities.first { $0.role == role }
    }

    private var choices: [DesktopModelChoice] {
        model.overview.map { DesktopModelSelection.choices(for: role, overview: $0) } ?? []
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
            DesktopSection(title: "Choose a model", footnote: footnote) {
                if choices.isEmpty, model.overview?.assignmentDisplays[role]?.configured == true {
                    DesktopRowGroup { offRow }
                    Button("Connect another service") { showServices = true }
                } else if choices.isEmpty {
                    DesktopEmptyState(
                        symbol: "sparkles",
                        title: "No model can do this yet",
                        message: "Connect an AI service, or download a private model, and it appears here."
                    ) {
                        Button("Connect a service") { showServices = true }.buttonStyle(DesktopButtonStyle(primary: true))
                    }
                } else {
                    DesktopRowGroup {
                        ForEach(choices) { choice in
                            row(choice)
                            DesktopRowSeparator()
                        }
                        offRow
                    }
                }
            }
            if let notice { DesktopInlineNotice(tone: .success, text: notice) }
            if let problem { DesktopInlineNotice(tone: .error, text: problem) }
        }
        .desktopPage(isPresented: $showServices) { DesktopAIMoreServicesPage(model: model, includeFeatured: true) }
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
        choices.contains { !$0.onHost }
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
                title: display.available ? "Using \(name)" : "\(name) isn’t responding",
                message: display.available ? "From \(provider)" : "Choose another model below, or reconnect \(provider).",
                icon: AnyView(DesktopProviderMark(brandId: display.providerId, size: 40, context: model.context))
            )
            .accessibilityIdentifier("model-current-" + role)
        } else {
            DesktopStatusCard(kind: .off, title: "Not set up", message: "Choose a model below to turn this on.")
                .accessibilityIdentifier("model-current-" + role)
        }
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
                DesktopProviderMark(
                    brandId: choice.brandId, symbol: choice.onHost ? "desktopcomputer" : "sparkles", size: 28, context: model.context
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice.model.isEmpty ? choice.title : choice.model)
                        .font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                    Text(choice.onHost ? "\(choice.provider) · Stays on your library’s computer" : "\(choice.provider) · Sends information to \(choice.provider)")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                }
                Spacer(minLength: DesktopDesignTokens.Space.medium)
                if applying == choice.id { ProgressView().controlSize(.small) }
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

    private var offRow: some View {
        let off = model.overview?.assignmentDisplays[role]?.configured != true
        return DesktopListRow(
            title: "Don’t use a model for this",
            detail: role == "agent" ? "Search keeps working; Omnesis won’t write answers." : "This work is skipped.",
            action: off || applying != nil ? nil : { model.context?.run { _ in await apply(nil) } }
        ) {
            if applying == "none" { ProgressView().controlSize(.small) }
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
