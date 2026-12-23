// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// The row under the policies that opens the approval hook.
@available(iOS 17.0, *)
struct ApprovalHookLink: View {
    var body: some View {
        NavigationLink {
            ApprovalHookView()
        } label: {
            HStack(spacing: Theme.Spacing.md) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(String(localized: "Approval hook"))
                        .scaledFont(size: 14, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                    Text(String(localized: "Let a service you run decide pending approvals."))
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: Theme.Spacing.sm)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
            }
            .padding(.vertical, Theme.Spacing.md)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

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
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                if let notice = model.notice {
                    PrivacyBanner(text: notice.text, tone: notice.failed ? .error : .ok)
                }
                content
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.md)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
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
            paragraph(String(localized: "Your gateway does not have approval hooks. Update Omnesis on it to set one up."))
        } else if let settings = model.settings {
            paragraph(String(
                localized: """
                The service receives proposed disclosures before you approve them and can decide every pending privacy approval.
                """
            ))
            if let credential = model.credential {
                credentialSection(credential)
            } else if model.editing {
                form(settings)
            } else {
                saved(settings)
            }
            scope
        } else if let error = model.loadError {
            if (error as? GatewayClient.Error)?.gatewayCode == "HTTPS_REQUIRED" {
                paragraph(ApprovalHookModel.failureMessage(error) ?? "")
            } else {
                GatewayErrorView(
                    context: "load the approval hook",
                    error: error,
                    onRetry: { Task { await model.load(store.privacy) } }
                )
                .frame(minHeight: GatewayErrorView.minScrollHeight)
            }
        } else {
            LoadingSkeleton(style: .detail, label: String(localized: "Loading approval hook…"))
        }
    }

    // MARK: - Saved

    private func saved(_ settings: ApprovalHookSettings) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            FlatSection(String(localized: "Saved configuration")) {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    fact(String(localized: "Webhook URL"), settings.url ?? "")
                    fact(
                        String(localized: "Authentication"),
                        settings.publicKey == nil
                            ? String(localized: "Bearer only")
                            : String(localized: "Bearer and signing key")
                    )
                    if let publicKey = settings.publicKey {
                        DisclosureGroup(String(localized: "Public signing key")) {
                            Text(verbatim: publicKey)
                                .scaledFont(size: 12, design: .monospaced)
                                .foregroundStyle(Theme.textPrimary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, Theme.Spacing.sm)
                        }
                        .tint(Theme.accent)
                        .scaledFont(size: 14)
                    }
                }
            }
            action(String(localized: "Change configuration")) { model.beginEditing() }
            action(String(localized: "Replace credential")) { confirmation = .rotate }
            action(String(localized: "Turn off"), destructive: true) { confirmation = .disable }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).scaledFont(size: 12).foregroundStyle(Theme.textSecondary)
            Text(value)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - The form

    private func form(_ settings: ApprovalHookSettings) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            FlatSection(String(localized: "Webhook URL")) {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    TextField(
                        String(localized: "Webhook URL"),
                        text: $model.url,
                        prompt: Text(verbatim: "https://approvals.example.org/omnesis").foregroundStyle(Theme.textMuted)
                    )
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .modifier(ApprovalHookFieldStyle(monospaced: false))
                    hint(String(localized: "An HTTPS address that receives approval events and acknowledges them."))
                }
            }
            FlatSection(String(localized: "Authentication")) {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                    Picker(String(localized: "Authentication"), selection: $model.authentication) {
                        Text(String(localized: "Signing key")).tag(ApprovalHookModel.Authentication.signed)
                        Text(String(localized: "Bearer only")).tag(ApprovalHookModel.Authentication.bearerOnly)
                    }
                    .pickerStyle(.segmented)
                    hint(model.authentication == .signed
                        ? String(localized: "Recommended. Every decision must be signed with a private key only your service holds.")
                        : String(localized: "Anyone holding the bearer credential can submit decisions. No signature is checked."))
                }
            }
            if model.authentication == .signed {
                FlatSection(String(localized: "Public signing key")) {
                    VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                        TextEditor(text: $model.publicKey)
                            .keyboardType(.asciiCapable)
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 96)
                            .modifier(ApprovalHookFieldStyle(monospaced: true))
                            .accessibilityLabel(String(localized: "Public signing key"))
                        hint(String(localized: "Paste the service's Ed25519 public key in PEM form. Never paste a private key."))
                    }
                }
            }
            Toggle(isOn: $model.trusted) {
                Text(String(localized: "I trust this service to receive proposed disclosures and decide every pending approval."))
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .tint(Theme.accent)
            Button {
                if settings.enabled { confirmation = .replace } else { Task { await save() } }
            } label: {
                Group {
                    if model.busy {
                        ProgressView()
                    } else {
                        Text(settings.enabled ? String(localized: "Save") : String(localized: "Turn on"))
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 28)
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.accent)
            .disabled(!model.canSubmit)
            if settings.enabled {
                hint(String(localized: "Saving creates a new credential. The current configuration works until you save."))
                action(String(localized: "Cancel")) { model.cancelEditing() }
            }
        }
        .disabled(model.busy)
    }

    // MARK: - The credential

    private func credentialSection(_ credential: String) -> some View {
        FlatSection(String(localized: "Save your credential")) {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                paragraph(String(
                    localized: "This is shown only now. Put it in your service: it submits decisions on every pending approval."
                ))
                HStack(spacing: Theme.Spacing.sm) {
                    Text(verbatim: credential)
                        .scaledFont(size: 13, design: .monospaced)
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .privacySensitive()
                    OmnesisAccountCopyButton(text: credential, label: String(localized: "Copy credential"))
                }
                .padding(.leading, Theme.Spacing.md)
                .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
                Button { model.forgetCredential() } label: {
                    Text(String(localized: "I have saved it")).frame(maxWidth: .infinity, minHeight: 28)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
            }
        }
    }

    // MARK: - What the hook can do

    private var scope: some View {
        FlatSection(String(localized: "What it can decide")) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                hint(String(localized: "Held answers, watch approvals and changes to watch instructions, for every agent."))
                hint(String(localized: "Pairing devices and changing what agents can access stay with you."))
                hint(String(localized: "Approvals also stay in this app. The first decision made in either place counts."))
                Link(
                    String(localized: "How to build the service"),
                    destination: URL(string: "https://omnesis.dev/docs/connect#approval-hook")!
                )
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.accent)
            }
        }
    }

    // MARK: - Pieces

    private func paragraph(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 14)
            .foregroundStyle(Theme.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 13)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func action(_ title: String, destructive: Bool = false, perform: @escaping () -> Void) -> some View {
        Button(title, action: perform)
            .scaledFont(size: 15, weight: .semibold)
            .foregroundStyle(destructive ? Theme.danger : Theme.accent)
            .frame(minHeight: Theme.tapTarget)
            .disabled(model.busy)
    }

    // MARK: - Confirmations

    private var confirmationShown: Binding<Bool> {
        Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } })
    }

    private var confirmationTitle: String {
        switch confirmation {
        case .rotate: String(localized: "Replace the credential?")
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
                localized: "The current credential stops working at once. Your service needs the new one to decide approvals."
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

@available(iOS 17.0, *)
private struct ApprovalHookFieldStyle: ViewModifier {
    let monospaced: Bool

    func body(content: Content) -> some View {
        content
            .scaledFont(size: monospaced ? 13 : 15, design: monospaced ? .monospaced : nil)
            .foregroundStyle(Theme.textPrimary)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(Theme.Spacing.md)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(Theme.border, lineWidth: 1)
            }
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
