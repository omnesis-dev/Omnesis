// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// Signing in or creating an account: one primary button that continues in the browser, the terms in
/// one line, and the invitation field only on the create path.
struct DesktopSignInStep: View {
    @Environment(DesktopStore.self) private var store
    @State private var intent = DesktopAccountIntent.existing
    @State private var invitation = ""
    @State private var termsAccepted = false

    private var terms: URL? {
        store.state.signup?.readableTermsURL
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if terms == nil {
                DesktopStatusCard(
                    kind: .attention,
                    title: "Can’t reach the internet",
                    message: "Omnesis continues as soon as this Mac is back online."
                )
                .accessibilityIdentifier("account-terms-unavailable-explanation")
            }
            if intent == .create, store.state.signup?.policy != "open" {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text("Invitation").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        .accessibilityIdentifier("invitation-code-label")
                    TextField("Paste your invitation link or code", text: $invitation)
                        .textFieldStyle(.roundedBorder).controlSize(.large)
                        // A copied link often carries a line break, which would scroll the
                        // one-line field past the link and leave it looking empty.
                        .onChange(of: invitation) {
                            let trimmed = invitation.trimmingCharacters(in: .whitespacesAndNewlines)
                            if trimmed != invitation { invitation = trimmed }
                        }
                        .accessibilityIdentifier("invitation-code")
                }
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                Toggle(isOn: $termsAccepted) {
                    Text("I agree to the terms for my secure address")
                }
                .disabled(terms == nil)
                .accessibilityIdentifier("account-terms")
                HStack(spacing: DesktopDesignTokens.Space.regular) {
                    if let terms { Link("Read the terms", destination: terms).desktopTextLink() }
                    Link("Privacy", destination: URL(string: "https://omnesis.dev/privacy")!).desktopTextLink()
                }
                .font(DesktopDesignTokens.Typography.secondary).padding(.leading, 20)
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Button {
                    store.command("connect", params: intent.parameters(invite: invitation, termsAccepted: termsAccepted))
                } label: { Text(intent == .create ? "Create Account in Browser" : "Continue in Browser").frame(minWidth: 160) }
                    .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!termsAccepted || terms == nil)
                    .accessibilityIdentifier("connect-account")
                Text("Your browser opens. Omnesis continues by itself when you’re done.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                Button(intent == .create ? "Already have an account? Sign in" : "New to Omnesis? Create an account") {
                    intent = intent == .create ? .existing : .create
                }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).font(DesktopDesignTokens.Typography.secondary)
                .accessibilityIdentifier("account-intent-switch")
            }
        }
        .onChange(of: store.state.signup?.readableTermsURL) { termsAccepted = false }
    }
}

/// Connecting an account, one step at a time: what is done, what is happening now, and what is
/// left. Each step moves on by itself once the browser part is finished.
struct DesktopAccountProgressView: View {
    @Environment(DesktopStore.self) private var store
    let progress: DesktopAccountProgress
    @State private var copiedCode: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopRowGroup {
                ForEach(Array(progress.steps.enumerated()), id: \.element.id) { index, step in
                    if index > 0 { DesktopRowSeparator() }
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        stepMark(step.state).frame(width: 20, height: 20)
                        Text(step.title)
                            .font(step.state == .current ? DesktopDesignTokens.Typography.body.weight(.semibold) :
                                DesktopDesignTokens.Typography.body)
                            .foregroundStyle(step.state == .upcoming ? DesktopTheme.secondary : DesktopTheme.ink)
                        Spacer()
                    }
                    .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(accessibilityState(step.state))
                    .accessibilityIdentifier("account-step-" + step.id)
                }
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Text(progress.detail).font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("account-step-detail")
                if progress.waitsOnBrowser {
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for you in your browser…").foregroundStyle(DesktopTheme.secondary)
                        Spacer()
                        Button("Open the Page Again") { store.reopenAccountPage() }
                            .buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("account-step-reopen")
                    }
                } else if progress.finished, store.busy {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        ProgressView().controlSize(.small)
                        Text("Getting search ready on this Mac…").foregroundStyle(DesktopTheme.secondary)
                    }
                } else if !progress.finished {
                    ProgressView().controlSize(.small)
                }
            }
            if case .signIn(_, let code?, let other?) = progress.stage {
                otherDevice(code: code, url: other)
            }
            if !progress.finished {
                Button("Cancel") { store.cancelAccountConnection() }.buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .font(DesktopDesignTokens.Typography.secondary)
                    .accessibilityIdentifier("account-step-cancel")
            }
        }
    }

    private func otherDevice(code: String, url: URL) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text("Signing in on another device?").font(DesktopDesignTokens.Typography.body.weight(.medium))
            Text("Go to \(Self.display(url)) and enter this code:")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .textSelection(.enabled)
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                Text(code).font(.title2.monospaced().weight(.semibold)).textSelection(.enabled)
                    .accessibilityIdentifier("account-step-code")
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copiedCode = code
                } label: {
                    Label(copiedCode == code ? "Copied" : "Copy Code", systemImage: copiedCode == code ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(DesktopButtonStyle())
                .help("Copy the code to the clipboard")
                .accessibilityIdentifier("account-step-copy-code")
            }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }

    @ViewBuilder private func stepMark(_ state: DesktopAccountProgress.StepState) -> some View {
        switch state {
        case .done: Image(systemName: "checkmark.circle.fill").font(.system(size: 16)).foregroundStyle(DesktopTheme.success)
        case .current: ProgressView().controlSize(.small)
        case .upcoming: Image(systemName: "circle").font(.system(size: 16)).foregroundStyle(DesktopTheme.decorative)
        }
    }

    private func accessibilityState(_ state: DesktopAccountProgress.StepState) -> String {
        switch state {
        case .done: "Done"
        case .current: "In progress"
        case .upcoming: "Not started"
        }
    }

    /// An address as a person types it: host and path, without the scheme.
    static func display(_ url: URL) -> String {
        let host = url.host ?? url.absoluteString
        return url.path.isEmpty || url.path == "/" ? host : host + url.path
    }
}

/// Confirms a finished account connection on the screens that follow it.
struct DesktopAccountConnectedNote: View {
    static let title = "Connected to your Omnesis account"
    let progress: DesktopAccountProgress

    var body: some View {
        DesktopStatusCard(kind: .ready, title: Self.title, message: progress.detail)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("\(Self.title). \(progress.detail)"))
            .accessibilityIdentifier("account-connected")
    }
}
