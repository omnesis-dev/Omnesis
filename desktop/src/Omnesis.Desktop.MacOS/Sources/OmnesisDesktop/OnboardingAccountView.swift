// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// What the person entered to connect an account. The page that holds it outlives the sign-in window, so
/// a refused or cancelled attempt starts from what was already given.
struct DesktopAccountDraft: Equatable {
    var invitation = ""
    private var acceptedTerms: URL?

    init() {}

    /// Terms that changed since are new terms, so they are accepted again.
    func accepts(_ terms: URL?) -> Bool {
        terms != nil && acceptedTerms == terms
    }

    mutating func accept(_ terms: URL?, _ accepted: Bool) {
        acceptedTerms = accepted ? terms : nil
    }
}

/// Creating an account or signing in: one primary button that opens the sign-in window, the terms
/// in one line, and the invitation field only when creating an account needs one.
///
/// Whether new accounts can be created is the Omnesis connection service's choice (`signup.policy`):
/// open, by invitation, or closed. Existing accounts can always sign in.
struct DesktopSignInStep: View {
    @Environment(DesktopStore.self) private var store
    @Binding var intent: DesktopAccountIntent
    @Binding var draft: DesktopAccountDraft

    private var termsAccepted: Bool {
        draft.accepts(terms)
    }

    static func title(policy: String?, intent: DesktopAccountIntent) -> String {
        if policy == "closed" { return "Do you already have an Omnesis account?" }
        return intent == .create ? "Create your Omnesis account" : "Sign in to Omnesis"
    }

    private var closed: Bool {
        store.state.signup?.policy == "closed"
    }

    private var terms: URL? {
        store.state.signup?.readableTermsURL
    }

    private var primaryTitle: String {
        if closed { return "Connect My Account" }
        return intent == .create ? "Create Account" : "Sign In"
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
            if closed || intent == .existing {
                Text("This connects a new library on this Mac. It won’t move or merge any libraries you already use.")
                    .fixedSize(horizontal: false, vertical: true)
            }
            if closed {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    Text(.init("Omnesis accounts are closed for now. Check [omnesis.dev](https://omnesis.dev) for news on when they’ll reopen."))
                        .font(DesktopDesignTokens.Typography.body).tint(DesktopTheme.accent)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("account-signup-closed")
                    Text("If you already have an account, you can still connect this Mac to it.")
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if intent.needsInvitation(policy: store.state.signup?.policy) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                    Text("Invitation").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        .accessibilityIdentifier("invitation-code-label")
                    TextField("Paste your invitation link or code", text: $draft.invitation)
                        .desktopField()
                        // A copied link often carries a line break, which would scroll the
                        // one-line field past the link and leave it looking empty.
                        .onChange(of: draft.invitation) {
                            let trimmed = draft.invitation.trimmingCharacters(in: .whitespacesAndNewlines)
                            if trimmed != draft.invitation { draft.invitation = trimmed }
                        }
                        .accessibilityIdentifier("invitation-code")
                }
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                Toggle(isOn: Binding(get: { termsAccepted }, set: { draft.accept(terms, $0) })) {
                    Text("I agree to the terms for my secure address")
                }
                .toggleStyle(.desktopCheckbox).disabled(terms == nil)
                .accessibilityIdentifier("account-terms")
                HStack(spacing: DesktopDesignTokens.Space.regular) {
                    if let terms { Link("Read the terms", destination: terms).desktopTextLink() }
                    Link("Privacy", destination: URL(string: "https://omnesis.dev/privacy")!).desktopTextLink()
                }
                .font(DesktopDesignTokens.Typography.secondary).padding(.leading, 20)
            }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                Button {
                    store.command("connect", params: intent.parameters(
                        invite: draft.invitation, termsAccepted: termsAccepted, policy: store.state.signup?.policy
                    ))
                } label: {
                    // Progress lives in the button that started it.
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        if store.busy { DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Working") }
                        Text(primaryTitle)
                    }.frame(minWidth: 160)
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .disabled(!termsAccepted || terms == nil)
                .accessibilityIdentifier("connect-account")
                Text("Omnesis guides you through sign-in and continues automatically when you’re done.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if !closed {
                    Button(intent == .create ? "Already have an account? Sign in" : "New to Omnesis? Create an account") {
                        intent = intent == .create ? .existing : .create
                    }
                    .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).font(DesktopDesignTokens.Typography.secondary)
                    .accessibilityIdentifier("account-intent-switch")
                }
                // The library on this Mac waits behind this page: it may have been the wrong choice, or
                // lost its account.
                if let role = DesktopResetRole(state: store.state) {
                    DesktopSwitchLibraryLink(role: role)
                    DesktopSetupSettingsLink()
                }
            }
        }
    }
}

/// Connecting an account, one step at a time: what is done, what is happening now, and what is
/// left. Each step moves on by itself once the browser part is finished.
struct DesktopAccountProgressView: View {
    @Environment(DesktopStore.self) private var store
    let progress: DesktopAccountProgress
    /// Off where the page around it ends the work this sign-in belongs to.
    var offersCancel = true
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
                if progress.offersOtherDevice {
                    Button("Continue on This Mac") { store.showAccountPage(progress) }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("account-step-local")
                } else if progress.waitsOnBrowser {
                    HStack(spacing: DesktopDesignTokens.Space.medium) {
                        Text("Waiting for you in the sign-in window…").foregroundStyle(DesktopTheme.secondary)
                        Spacer()
                        Button("Show the Sign-In Window") { store.showAccountPage(progress) }
                            .buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("account-step-reopen")
                    }
                } else if progress.finished, store.busy {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        DesktopActivityIndicator().controlSize(.small)
                        Text("Getting search ready on this Mac…").foregroundStyle(DesktopTheme.secondary)
                    }
                }
            }
            if case .signIn(_, let code?, let other?) = progress.stage {
                otherDevice(code: code, url: other)
            }
            if offersCancel, !progress.finished {
                Button("Cancel") { store.cancelAccountConnection(progress.id) }.buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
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
                Text(code).font(.title2.monospaced()).textSelection(.enabled)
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
        case .current: DesktopActivityIndicator().controlSize(.small)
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
