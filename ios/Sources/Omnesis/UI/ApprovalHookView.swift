// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The service the owner lets decide pending privacy approvals: where it is, how its decisions are
/// checked, and the credential shown once when it is set up or replaced.
@available(iOS 17.0, *)
struct ApprovalHookView: View {
    private enum Confirmation: Identifiable {
        case replace, rotate, disable
        var id: Self {
            self
        }
    }

    @Environment(AppStore.self) private var store
    @State private var model: ApprovalHookModel
    @State private var confirmation: Confirmation?
    private let isPreview: Bool

    init() {
        _model = State(initialValue: ApprovalHookModel())
        isPreview = false
    }

    #if DEBUG
    init(previewModel: ApprovalHookModel) {
        _model = State(initialValue: previewModel)
        isPreview = true
    }
    #endif

    var body: some View {
        Form {
            // A form that could not be saved says so under its button.
            if let notice = model.notice, !(notice.failed && model.editing) {
                Section {
                    GatewaySettingsNote(
                        text: notice.text,
                        symbol: notice.failed ? "exclamationmark.triangle.fill" : "checkmark.circle.fill",
                        tint: notice.failed ? Theme.danger : Theme.success
                    )
                }
                .groupedRows()
            }
            content
        }
        .groupedPage()
        .navigationTitle(String(localized: "Approval hook"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load(store.privacy) }
        .task {
            guard !isPreview else { return }
            await model.load(store.privacy)
        }
        .alert(confirmationTitle, isPresented: confirmationShown, presenting: confirmation) { step in
            Button(String(localized: "Cancel"), role: .cancel) {}
            Button(confirmationLabel(step), role: .destructive) { Task { await perform(step) } }
        } message: { step in
            Text(confirmationMessage(step))
        }
    }

    @ViewBuilder
    private var content: some View {
        if model.unsupported {
            Section {
                PageHeader(
                    title: "",
                    detail: String(localized: "Your gateway does not have approval hooks. Update Omnesis on it to set one up.")
                )
            }
        } else if let settings = model.settings {
            Section {
                PageHeader(title: "", detail: String(localized: """
                The service receives proposed disclosures before you approve them and can decide every pending privacy approval.
                """)) {
                    settings.enabled
                        ? StatusLine(text: String(localized: "On"), color: Theme.success)
                        : StatusLine(text: String(localized: "Off"), color: Theme.textSecondary)
                }
            }
            if let credential = model.credential {
                credentialSection(credential)
            } else if model.editing {
                form(settings)
            } else {
                saved(settings)
            }
            scope
            if settings.enabled, model.credential == nil, !model.editing { turnOff }
        } else if let error = model.loadError {
            if (error as? GatewayClient.Error)?.gatewayCode == "HTTPS_REQUIRED" {
                Section { PageHeader(title: "", detail: ApprovalHookModel.failureMessage(error)) }
            } else {
                GatewayErrorView(
                    context: "load the approval hook",
                    error: error,
                    onRetry: { Task { await model.load(store.privacy) } }
                )
                .listRowBackground(Color.clear)
            }
        } else {
            LoadingSkeleton(style: .detail, label: String(localized: "Loading approval hook…")).listRowBackground(Color.clear)
        }
    }

    // MARK: - Saved

    private func saved(_ settings: ApprovalHookSettings) -> some View {
        Section {
            GatewaySettingsCopyRow(text: settings.url ?? "", label: String(localized: "Service address"))
            if let publicKey = settings.publicKey {
                DisclosureGroup {
                    Text(verbatim: publicKey)
                        .font(Theme.monospace(size: 12))
                        .foregroundStyle(Theme.textSecondary)
                        .textSelection(.enabled)
                } label: {
                    GroupedRow(
                        title: String(localized: "Signed decisions"),
                        caption: String(localized: "Each one is checked against the service's public key.")
                    )
                }
                .foregroundStyle(Theme.textMuted)
            } else {
                GroupedRow(
                    title: String(localized: "Password only"),
                    caption: String(localized: "Anyone holding the password can decide. No signature is checked.")
                )
            }
            Button(String(localized: "Change the service…")) { model.beginEditing() }.disabled(model.busy)
            Button(String(localized: "Replace the password…")) { confirmation = .rotate }.disabled(model.busy)
        }
        .groupedRows()
    }

    private var turnOff: some View {
        Section {
            Button(String(localized: "Turn off…"), role: .destructive) { confirmation = .disable }.disabled(model.busy)
        }
        .groupedRows()
    }

    // MARK: - The form

    @ViewBuilder
    private func form(_ settings: ApprovalHookSettings) -> some View {
        Section {
            TextField(
                String(localized: "Service address"),
                text: $model.url,
                prompt: Text(verbatim: "https://approvals.example.org/omnesis").foregroundStyle(Theme.textMuted)
            )
            .keyboardType(.URL)
            .textContentType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } header: {
            Text(String(localized: "Service address"))
        } footer: {
            Text(String(localized: "An HTTPS address that receives approval events and acknowledges them."))
        }
        .groupedRows()
        .disabled(model.busy)
        Section(String(localized: "How decisions are checked")) {
            check(
                .signed,
                String(localized: "Signed decisions"),
                String(localized: "Recommended. Every decision must be signed with a private key only your service holds.")
            )
            check(
                .bearerOnly,
                String(localized: "Password only"),
                String(localized: "Anyone holding the password can decide. No signature is checked.")
            )
        }
        .groupedRows()
        .disabled(model.busy)
        if model.authentication == .signed {
            Section {
                TextEditor(text: $model.publicKey)
                    .font(Theme.monospace(size: 13))
                    .foregroundStyle(Theme.textPrimary)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 96)
                    .accessibilityLabel(String(localized: "The service's public key"))
            } header: {
                Text(String(localized: "The service's public key"))
            } footer: {
                Text(String(localized: "Paste the service's Ed25519 public key in PEM form. Never paste a private key."))
            }
            .groupedRows()
            .disabled(model.busy)
        }
        Section {
            Toggle(isOn: $model.trusted) {
                Text(String(localized: "I trust this service to receive proposed disclosures and decide every pending approval."))
            }
            .tint(Theme.accent)
            Button {
                if settings.enabled { confirmation = .replace } else { Task { await save() } }
            } label: {
                HStack {
                    Text(settings.enabled ? String(localized: "Save") : String(localized: "Turn on"))
                    if model.busy {
                        Spacer(minLength: 0)
                        ProgressView()
                    }
                }
            }
            .disabled(!model.canSubmit)
            .joinedBelow(model.notice?.failed == true)
            if let notice = model.notice, notice.failed {
                GatewaySettingsNote(text: notice.text, symbol: "exclamationmark.triangle.fill", tint: Theme.danger).joinedAbove()
            }
            if settings.enabled { Button(String(localized: "Cancel")) { model.cancelEditing() } }
        } footer: {
            if settings.enabled {
                Text(String(localized: "Saving makes a new password. The current service keeps working until you save."))
            }
        }
        .groupedRows()
        .disabled(model.busy)
    }

    private func check(_ way: ApprovalHookModel.Authentication, _ title: String, _ detail: String) -> some View {
        GroupedChoice(selected: model.authentication == way) { model.authentication = way } label: {
            GroupedRow(title: title, caption: detail)
        }
    }

    // MARK: - The credential

    private func credentialSection(_ credential: String) -> some View {
        Section {
            GatewaySettingsCopyRow(text: credential, label: String(localized: "Password")).privacySensitive()
            Button(String(localized: "I have saved it")) { model.forgetCredential() }
        } header: {
            Text(String(localized: "Save the password"))
        } footer: {
            Text(String(localized: "This is shown only now. Put it in your service: it submits decisions on every pending approval."))
        }
        .groupedRows()
    }

    // MARK: - What the hook can do

    private var scope: some View {
        Section(String(localized: "What it can decide")) {
            Group {
                Text(String(localized: "Held answers, watch approvals and changes to watch instructions, for every agent."))
                Text(String(localized: "Pairing devices and changing what agents can access stay with you."))
                Text(String(localized: "Approvals also stay in this app. The first decision made in either place counts."))
            }
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
            Link(
                String(localized: "How to build the service"),
                destination: URL(string: "https://omnesis.dev/docs/connect#approval-hook")!
            )
        }
        .groupedRows()
    }

    // MARK: - Confirmations

    private var confirmationShown: Binding<Bool> {
        Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } })
    }

    private var confirmationTitle: String {
        switch confirmation {
        case .rotate: String(localized: "Replace the password?")
        case .disable: String(localized: "Turn off the approval hook?")
        case .replace, .none: String(localized: "Replace the approval hook?")
        }
    }

    private func confirmationLabel(_ step: Confirmation) -> String {
        step == .disable ? String(localized: "Turn off") : String(localized: "Replace")
    }

    private func confirmationMessage(_ step: Confirmation) -> String {
        switch step {
        case .replace, .rotate:
            String(
                localized: "The current password stops working at once. Your service needs the new one to decide approvals."
            )
        case .disable:
            String(
                localized: "The service can no longer decide. Details already sent cannot be recalled, and past decisions stand."
            )
        }
    }

    private func perform(_ step: Confirmation) async {
        switch step {
        case .replace: await save()
        case .rotate: await model.rotate(store.privacy, confirm: StepUpSystemBrowser.confirm)
        case .disable: await model.disable(store.privacy)
        }
    }

    private func save() async {
        await model.save(store.privacy, confirm: StepUpSystemBrowser.confirm)
    }
}

#if DEBUG
#Preview("Approval hook — off") {
    NavigationStack { ApprovalHookView(previewModel: .preview(.off)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Approval hook — on") {
    NavigationStack { ApprovalHookView(previewModel: .preview(PreviewMocks.approvalHookSettings)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}

#Preview("Approval hook — credential") {
    NavigationStack {
        ApprovalHookView(previewModel: .preview(
            PreviewMocks.approvalHookSettings,
            credential: PreviewMocks.approvalHookCredential
        ))
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}

#Preview("Approval hook — an older gateway") {
    NavigationStack { ApprovalHookView(previewModel: .preview(nil, unsupported: true)) }
        .environment(AppStore.preview())
        .omnesisColorScheme()
}
#endif

#endif
