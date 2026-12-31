// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// A new privacy policy, started from one of the library's templates. Once created, the page
/// becomes the new policy's own page.
struct DesktopPolicyCreateView: View {
    @Environment(DesktopStore.self) private var store
    @State private var templates: [DesktopPolicyTemplate]
    @State private var loaded: Bool
    @State private var failure: String?
    @State private var name = ""
    @State private var templateId: String?
    @State private var readAttempt: UInt64 = 0
    @State private var created: (id: String, name: String, document: DesktopPolicyDocument)?

    init(templates: [DesktopPolicyTemplate]? = nil) {
        _templates = State(initialValue: templates ?? [])
        _loaded = State(initialValue: templates != nil)
        _templateId = State(initialValue: templates?.first(where: \.isDefault)?.id ?? templates?.first?.id)
    }

    var body: some View {
        if let created {
            DesktopPrivacyPolicyView(
                familyId: created.id,
                name: created.name,
                model: DesktopPrivacyPolicyModel(familyId: created.id, name: created.name, document: created.document)
            )
        } else {
            form
        }
    }

    private var form: some View {
        DesktopPage(title: "New privacy policy", subtitle: "Start from a template, then change anything you like.",
                    width: DesktopDesignTokens.Layout.readingWidth) {
            if let failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
            } else if !loaded {
                DesktopLoadingRows(count: 3)
            } else {
                DesktopSection(title: "Name") {
                    TextField("Name", text: $name, prompt: Text("For example, Family assistants"))
                        .desktopField().frame(maxWidth: 360)
                        .accessibilityIdentifier("policy-create-name")
                }
                DesktopSection(title: "Start from", footnote: "Each template is a full policy you can edit after creating it.") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 300), spacing: DesktopDesignTokens.Space.medium)],
                              spacing: DesktopDesignTokens.Space.medium) {
                        ForEach(templates) { template in
                            DesktopChoiceCard(
                                symbol: Self.symbol(template.id),
                                title: template.name,
                                detail: template.description,
                                footnote: template.isDefault ? "What a new library starts with" : nil,
                                selected: templateId == template.id
                            ) { templateId = template.id }
                                .accessibilityIdentifier("policy-template-\(template.id)")
                        }
                    }
                }
                if let template = templates.first(where: { $0.id == templateId }) {
                    DesktopSection(title: "What \(template.name) says") {
                        DesktopAnswerText(text: template.policy).font(DesktopDesignTokens.Typography.secondary).textSelection(.enabled)
                            .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                            .accessibilityIdentifier("policy-template-preview")
                    }
                }
                createRow
            }
        }
        .task(id: [store.apiContextEpoch, readAttempt]) { await loadTemplates() }
    }

    @ViewBuilder private var createRow: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Nothing uses a new policy until you choose it for an assistant’s access.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            Spacer()
            if let context = store.apiContext, let valid = DesktopPolicyLimits.validName(name), let templateId {
                DesktopActionButton(title: "Create Policy", workingTitle: "Creating…", primary: true) {
                    try await create(name: valid, templateId: templateId, context: context)
                }
                .accessibilityIdentifier("policy-create")
            } else {
                Text(DesktopPolicyLimits.validName(name) == nil ? "Name the policy to create it." : "Choose a template to create it.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
        }
    }

    static func symbol(_ templateId: String) -> String {
        switch templateId {
        case "guarded": "lock.shield"
        case "balanced": "scale.3d"
        case "open": "lock.open"
        case "unfiltered": "exclamationmark.shield"
        default: "hand.raised"
        }
    }

    private func loadTemplates() async {
        guard !loaded, let context = store.apiContext else { return }
        failure = nil
        do {
            templates = try await DesktopPolicyClient(context: context).templates()
            templateId = templateId ?? templates.first(where: \.isDefault)?.id ?? templates.first?.id
            failure = templates.isEmpty ? "Your library offers no policy templates." : nil
            loaded = !templates.isEmpty
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "The starting templates could not be loaded.")
        }
    }

    private func create(name: String, templateId: String, context: DesktopAPIContext) async throws {
        let document: DesktopPolicyDocument
        do { document = try await DesktopPolicyClient(context: context).create(name: name, templateId: templateId) }
        catch { throw DesktopPolicyFailure.plain(error, fallback: "This policy could not be created.") }
        guard let id = document.familyId else {
            throw DesktopAPIError.message("The policy was created but could not be opened. Find it in Privacy policies.")
        }
        created = (id, document.familyName ?? name, document)
    }
}
