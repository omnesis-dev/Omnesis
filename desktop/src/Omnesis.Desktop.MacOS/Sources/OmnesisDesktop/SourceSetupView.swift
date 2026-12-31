// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

/// One page per source type: its icon and name, one group of fields or one sign-in step, and one
/// primary action. Problems are a status card with the one action that fixes them.
struct SourceSetupView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State var flow: DesktopSourceFlow
    /// This page as the Add a source page opened it; nil when another page did.
    var catalogPage: AnyHashable?

    private var preparing: Bool {
        !flow.complete && !flow.hasNoComputer && !flow.descriptor.hasCompanionGuide && flow.descriptorDeviceId != flow.deviceId
    }

    private var computer: String {
        DesktopSourceText.computer(
            flow.deviceId, devices: store.devices, localId: flow.api.connection.collectorDeviceId, hosts: flow.advertisedHosts
        )
    }

    var body: some View {
        // Moving is a step of this setup. Pushing a child page would make the setup disappear
        // and run its cancellation cleanup, discarding the pending confirmation.
        VStack(spacing: 0) {
            if let pending = flow.pendingMove {
                DesktopSourceMoveConfirmation(flow: flow, pending: pending)
            } else {
                setup
            }
        }
        .disabled(store.api !== flow.api)
        .onAppear {
            flow.pages += 1
            flow.isCurrentAPI = store.isCurrent(flow)
        }
        .onChange(of: store.api.map(ObjectIdentifier.init)) {
            if store.api !== flow.api { flow.invalidatePresentation()
                dismiss()
            }
        }
        // Gets the chosen computer ready by itself, and tries again while the page stays open.
        .task(id: flow.deviceId) {
            while !Task.isCancelled, flow.hasNoComputer {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                await store.refreshPrerequisiteMetadata()
                guard !Task.isCancelled else { return }
                flow.look(in: store.descriptors)
            }
            while !Task.isCancelled, preparing {
                await flow.prepareSelectedDevice()
                guard preparing else { return }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            store.openBrowser(url)
            return .handled
        })
        .onChange(of: flow.complete) { if flow.complete { Task { await store.refresh(reportFailure: false) } } }
        .onDisappear {
            flow.pages -= 1
            Task {
                // A window that is made again for the same library opens this page again a moment later.
                if store.isChosen(flow) { try? await Task.sleep(for: .seconds(2)) }
                if flow.pages == 0 { await flow.leave() }
            }
        }
    }

    private var setup: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopPageHeader(
                    title: title,
                    subtitle: flow.complete ? nil : flow.descriptor.description,
                    icon: AnyView(DesktopIdentityIcon(art: flow.descriptor.art, size: 40)),
                    accessory: { EmptyView() }
                )
                if flow.complete {
                    completed
                } else {
                    if flow.advertisedHosts.count > 1, flow.canChooseHost, flow.auth == nil, !flow.isChangingWay,
                       !flow.descriptor.hasCompanionGuide {
                        hostPicker
                    }
                    step
                }
                ForEach(Array(flow.notices.enumerated()), id: \.offset) { _, notice in
                    DesktopStatusCard(
                        kind: .off, title: DesktopSourceHealth.safeText(notice.title),
                        message: notice.detail.map(DesktopSourceHealth.safeText)
                    )
                }
                if flow.error != nil, !flow.complete { failure }
                if flow.needsDescriptorReview {
                    Button("Review the Updated Settings") { Task { await flow.reviewUpdatedSettings() } }
                        .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("source-review-updated-settings")
                }
                if flow.busy, flow.error == nil {
                    HStack(spacing: DesktopDesignTokens.Space.small) {
                        DesktopActivityIndicator().controlSize(.small)
                        Text("Connecting…").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    }.accessibilityElement(children: .combine).accessibilityIdentifier("source-setup-progress")
                }
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.formWidth, alignment: .leading)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.vertical, DesktopDesignTokens.Space.section)
            .frame(maxWidth: .infinity, alignment: .top)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle(flow.descriptor.name)
    }

    private var title: String {
        let name = flow.descriptor.name
        if flow.complete, flow.moved { return "\(name) moved" }
        if flow.complete { return flow.addedAccounts.isEmpty ? "\(name) is connected" : "\(name) added" }
        if flow.movingSource != nil { return "Move \(name)" }
        if flow.isRepair { return "Sign in to \(name) again" }
        return "Connect \(name)"
    }

    // MARK: - Steps

    @ViewBuilder private var step: some View {
        if flow.descriptor.hasCompanionGuide {
            SourceCompanionGuideView(
                descriptor: flow.descriptor, openLink: { store.openBrowser($0) },
                openPortal: { store.openPortal() }, safariCapture: store.safariCapture
            )
        } else if flow.hasNoComputer {
            noComputer
        } else if flow.needsAccess, flow.descriptorDeviceId == flow.deviceId, flow.descriptor.permissionRequirements?.isEmpty != true {
            DesktopCollectionAccessCard(
                flow: flow.access,
                requirements: flow.descriptor.permissionRequirements,
                sourceName: flow.descriptor.name,
                art: flow.descriptor.art,
                computer: computer,
                local: flow.deviceId == flow.api.connection.collectorDeviceId,
                proceed: { await flow.continueAfterAccess() },
                chooseFolder: { flow.needsAccess = false },
                continueUnverified: { await flow.tryCollectionToCheckAccess() }
            )
        } else if preparing {
            DesktopLoadingRows(count: 2)
        } else if flow.needsCredentials {
            SourceCredentialsView(flow: flow)
        } else if let auth = flow.auth {
            // The failure below says how an ended sign-in went; an empty step would leave a gap above it.
            if auth.state != "error", auth.state != "completed" || flow.error == nil {
                SourceSignInStep(flow: flow, auth: auth)
            }
        } else if flow.isChangingWay {
            DesktopLoadingRows(count: 2)
        } else if !flow.accounts.isEmpty {
            accountChooser
        } else {
            form
        }
    }

    private var noComputer: some View {
        // This Mac may be the one that could, once it collects at all.
        let canStart = store.state.usesLibraryOnly
        return DesktopStatusCard(
            kind: .off,
            title: "No computer that is on can collect \(flow.descriptor.name)",
            message: canStart
                ? "Collect from this Mac, or turn on a computer that collects it. This page moves on by itself."
                : "Turn on a computer that collects it, or connect one. This page moves on by itself."
        ) {
            Button("Open Devices") { store.destination = .devices }
                .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-setup-devices")
            if canStart {
                Button("Collect from This Mac") { store.openCollecting() }
                    .buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier("source-setup-start-collecting")
            }
        }.accessibilityIdentifier("source-setup-unavailable")
    }

    private var hostPicker: some View {
        DesktopRowGroup {
            HStack {
                Text("Read from").font(DesktopDesignTokens.Typography.body.weight(.medium))
                Spacer()
                Picker("Read from", selection: Binding(get: { flow.deviceId }, set: { flow.selectHost($0) })) {
                    ForEach(flow.advertisedHosts) { host in
                        Text(DesktopSourceText.computer(
                            host.id, devices: store.devices, localId: flow.api.connection.collectorDeviceId, hosts: flow.advertisedHosts
                        )).tag(host.id)
                    }
                }.labelsHidden().fixedSize().accessibilityIdentifier("source-setup-computer")
            }.padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        }
    }

    @ViewBuilder private var form: some View {
        let params = flow.askedParams
        let host = flow.deviceId
        if flow.onlyOthersCollect {
            Text("This Mac can’t collect \(flow.descriptor.name). \(computer) can, and what it collects is searchable here too.")
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("source-setup-elsewhere")
        }
        if !params.isEmpty {
            SourceFieldGroup {
                ForEach(params) { param in
                    SourceParameterField(
                        param: param,
                        value: Binding(get: { flow.params[param.name] ?? "" }, set: { value in
                            if flow.deviceId == host { flow.params[param.name] = value }
                        }),
                        allowsFilePicker: host == flow.api.connection.collectorDeviceId,
                        list: flow.descriptor.listSetting(for: param),
                        short: flow.descriptor.takesShortValue(param),
                        problem: flow.fieldProblems[param.name]
                    )
                }
            }
        }
        SourceAddTimeSettingsView(flow: flow)
        Button(primaryLabel) { Task { await flow.begin() } }
            .buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
            .accessibilityIdentifier("source-setup-continue")
    }

    private var primaryLabel: String {
        guard flow.descriptor.hasAuthFlow else { return "Connect" }
        return "Sign In with \(flow.descriptor.provider?.name ?? flow.descriptor.name)"
    }

    @ViewBuilder private var accountChooser: some View {
        DesktopSection(title: flow.accounts.count == 1 ? "Account found" : "Choose the accounts to connect") {
            DesktopRowGroup {
                ForEach(Array(flow.accounts.enumerated()), id: \.element) { index, account in
                    if index > 0 { DesktopRowSeparator() }
                    Toggle(isOn: Binding(get: { flow.selectedAccounts.contains(account) }, set: { selected in
                        if selected { flow.selectedAccounts.insert(account) } else { flow.selectedAccounts.remove(account) }
                    })) {
                        HStack(spacing: DesktopDesignTokens.Space.medium) {
                            DesktopIdentityIcon(art: flow.descriptor.art, size: 20)
                            Text(account == "local" ? computer : account).font(DesktopDesignTokens.Typography.body)
                        }
                    }
                    .toggleStyle(.desktopCheckbox)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
                }
            }
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Button("Connect") { Task { await flow.add() } }
                .buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                .disabled(flow.selectedAccounts.isEmpty)
            if flow.canAuthenticateAnotherAccount {
                Button("Use Another Account") { Task { await flow.authenticateAnotherAccount() } }.buttonStyle(DesktopButtonStyle())
            }
        }
    }

    private var completed: some View {
        let outcome = SourceSetupOutcome(flow: flow, sources: store.sources)
        return DesktopStatusCard(kind: .ready, title: outcome.title, message: outcome.message) {
            Button("Done") {
                // Leave setup and the catalog together, preserving the page that opened them.
                guard let catalogPage, navigator?.closeWithOpener(id: catalogPage) == true else { return dismiss() }
            }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
        }.accessibilityIdentifier("source-setup-added")
    }

    // MARK: - Failure

    private var failure: some View {
        let recovery = SourceSetupRecovery(flow: flow)
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            DesktopStatusCard(kind: flow.wasCancelled ? .off : .failed, title: recovery.title, message: nil)
                .accessibilityIdentifier(flow.wasCancelled ? "source-auth-cancelled" : "source-auth-attention")
                .accessibilityLabel(recovery.title)
            Text(DesktopSourceHealth.safeText(flow.error ?? ""))
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("source-setup-error")
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if let primary = recovery.primary { recoveryButton(primary, primary: true) }
                if let secondary = recovery.secondary { recoveryButton(secondary, primary: false) }
                Spacer()
                if flow.auth != nil, !flow.signInEnded {
                    Button("Cancel Sign-In") { Task { await flow.cancel() } }.buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("source-cancel-sign-in")
                }
            }
            if flow.signInEnded { leaving }
        }
    }

    /// Away from a sign-in that stopped, or back to its form.
    private var leaving: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Button(flow.wasCancelled ? "Close" : flow.isRepair ? "Cancel Sign-In" : "Cancel") { dismiss() }
                .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-setup-cancel")
            if !flow.isRepair, flow.canChooseHost || flow.asksForDetails {
                Button(flow.asksForDetails ? "Change What You Entered" : "Start Over") { Task { await flow.startOver() } }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-setup-form")
            }
        }
    }

    private func recoveryButton(_ action: SourceSetupRecovery.Action, primary: Bool) -> some View {
        Button(action.label) {
            Task {
                switch action {
                case .signIn: await flow.retry()
                case .credentials, .refusedCredentials: await flow.reviewCredentials()
                case .registration: await flow.add()
                case .anotherAccount: await flow.authenticateAnotherAccount()
                case .omnesisAccount: store.openSettings("general")
                }
            }
        }
        .buttonStyle(DesktopButtonStyle(primary: primary))
        .accessibilityIdentifier(action.identifier)
    }
}

/// What a failed setup step offers: at most one primary fix and one quieter alternative.
struct SourceSetupRecovery {
    enum Action: Equatable {
        case signIn, credentials, refusedCredentials, registration, anotherAccount, omnesisAccount

        var label: String {
            switch self {
            case .signIn: "Try Again"
            case .credentials: "Check Your Access Key"
            case .refusedCredentials: "Enter Them Again"
            case .registration: "Try Again"
            case .anotherAccount: "Use Another Account"
            case .omnesisAccount: "Open Settings"
            }
        }

        var identifier: String {
            switch self {
            case .signIn: "source-recovery-sign-in"
            case .credentials, .refusedCredentials: "source-recovery-credentials"
            case .registration: "source-recovery-registration"
            case .anotherAccount: "source-recovery-account"
            case .omnesisAccount: "source-recovery-settings"
            }
        }
    }

    let title: String
    let primary: Action?
    let secondary: Action?

    @MainActor init(flow: DesktopSourceFlow) {
        if flow.wasCancelled || flow.accessKeyWasRefused {
            // A provider that gave a reason may have turned the account down itself.
            let declined = flow.error == DesktopSourceFlow.nothingConnected ? "Sign-in cancelled" : "Nothing was connected"
            title = flow.wasCancelled ? declined : "Sign-in didn’t finish"
            primary = flow.wasCancelled ? .signIn : .refusedCredentials
            secondary = nil
            return
        }
        if flow.error == DesktopSourceFlow.needsOmnesisAccount {
            title = "Couldn’t connect \(flow.descriptor.name)"
            primary = .omnesisAccount
            secondary = nil
            return
        }
        let failedSignIn = flow.auth?.state == "error"
        var offered: [Action] = []
        if !flow.needsDescriptorReview {
            if failedSignIn ? flow.canRetryAuthentication : flow.signedInElsewhere { offered.append(.signIn) }
            if failedSignIn, flow.descriptor.credentials != nil { offered.append(.credentials) }
            if flow.offersRegistrationRetry { offered.append(.registration) }
        }
        let another = flow.offersAnotherAccountAfterFailure
        primary = offered.first ?? (another && !flow.needsDescriptorReview ? .anotherAccount : nil)
        secondary = another && primary != .anotherAccount ? .anotherAccount : nil
        title = flow.auth?.state == "completed" ? "Couldn’t finish connecting \(flow.descriptor.name)"
            : flow.auth != nil ? "Sign-in didn’t finish" : "Couldn’t connect \(flow.descriptor.name)"
    }
}

/// The sign-in step: one instruction, one action, and a quiet line while Omnesis waits.
struct SourceSignInStep: View {
    @Environment(DesktopStore.self) private var store
    let flow: DesktopSourceFlow
    let auth: AuthSnapshot
    /// When the person opened the sign-in page in their browser, for a redirect that comes back here.
    @State private var openedAt: Date?
    /// The browser has had long enough to come back and has not: its redirect most likely failed.
    @State private var redirectStalled = false
    /// The person asked for the other ways for the sign-in to come back.
    @State private var showingWays = false
    /// The person chose to paste the address of the last page.
    @State private var pasting = false
    /// The question that waited too long for its answer.
    @State private var expiredQuestion: String?

    init(
        flow: DesktopSourceFlow,
        auth: AuthSnapshot,
        openedAt: Date? = nil,
        redirectStalled: Bool = false,
        showingWays: Bool = false,
        pasting: Bool = false
    ) {
        self.flow = flow
        self.auth = auth
        _openedAt = State(initialValue: openedAt)
        _redirectStalled = State(initialValue: redirectStalled)
        _showingWays = State(initialValue: showingWays)
        _pasting = State(initialValue: pasting)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            if auth.state == "completed", flow.error == nil {
                DesktopStatusCard(kind: .ready, title: "Signed in", message: "Adding it to your library…")
                    .accessibilityIdentifier("source-auth-complete")
            } else if auth.state != "error" {
                content
            }
        }
        .task(id: openedAt) {
            guard openedAt != nil, !redirectStalled else { return }
            do { try await Task.sleep(for: flow.redirectPatience) } catch { return }
            redirectStalled = true
            if flow.hasAnotherWay { showingWays = true }
        }
        .task(id: auth.pendingChallenge?.id) {
            guard let pending = auth.pendingChallenge, pending.expectsAnswer, let deadline = pending.challenge.expiration else { return }
            do { try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow))) } catch { return }
            expiredQuestion = pending.id
        }
        .task(id: auth.pendingChallenge?.id) {
            guard flow.opensNextPage, let pending = auth.pendingChallenge else { return }
            flow.opensNextPage = false
            guard pending.challenge.kind == "redirect", let url = pending.challenge.url, !endsElsewhere(pending, url: url) else { return }
            open(url)
        }
    }

    @ViewBuilder private var content: some View {
        if let refused = flow.answerFailure {
            DesktopStatusCard(kind: .failed, title: refused).accessibilityIdentifier("source-auth-refused")
        }
        if flow.signInReturned {
            waiting("Finishing the sign-in…")
        } else if let id = auth.pendingChallenge?.id, id == expiredQuestion {
            DesktopStatusCard(kind: .attention, title: "This step expired", message: "Start again to get a new one.") {
                Button("Start Again") { Task { await flow.retry() } }.buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(flow.busy).accessibilityIdentifier("source-auth-start-again")
            }
            .accessibilityIdentifier("source-auth-expired")
        } else if let widget = auth.widget {
            SourceWidgetView(flow: flow, widget: widget)
        } else if let challenge = auth.pendingChallenge?.challenge, challenge.kind == "widget",
                  let renderer = challenge.renderer, let payload = challenge.payload {
            SourceWidgetView(flow: flow, widget: AuthSnapshot.Widget(kind: renderer, payload: payload))
        } else if let pending = auth.pendingChallenge {
            challengeView(pending)
        } else {
            legacy
        }
        if flow.error == nil {
            Button("Cancel Sign-In") { Task { await flow.cancel() } }.buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("source-cancel-sign-in")
        }
    }

    @ViewBuilder private func challengeView(_ pending: AuthSnapshot.Pending) -> some View {
        if pending.challenge.kind == "redirect", let url = pending.challenge.url {
            redirectView(pending, url: url)
        } else {
            otherChallengeView(pending)
        }
    }

    /// A browser sign-in that comes back by itself: one button, then a quiet wait that moves on when
    /// the browser returns. When another computer collects this source, this Mac listens for the
    /// browser on its behalf; a sign-in it cannot listen for is handed to that computer instead. The
    /// other ways to finish are listed only when the browser cannot return here or did not.
    @ViewBuilder private func redirectView(_ pending: AuthSnapshot.Pending, url: URL) -> some View {
        let challenge = pending.challenge
        let provider = flow.descriptor.provider?.name ?? flow.descriptor.name
        let catches = catches(pending, url: url)
        let elsewhere = endsElsewhere(pending, url: url)
        let helps = !elsewhere && openedAt != nil && (catches || flow.hasAnotherWay)
        let listed = elsewhere || (helps && showingWays)
        SourceFieldGroup {
            Text(DesktopSourceHealth.safeText(challenge.title)).font(DesktopDesignTokens.Typography.body.weight(.semibold))
            if let instructions = challenge.instructions {
                Text(.init(DesktopSourceHealth.safeText(instructions)))
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if elsewhere {
                handOver(url)
            } else if openedAt == nil {
                Button { open(url) } label: {
                    Label("Sign In with \(provider)", systemImage: "arrow.up.forward.app")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large).keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("source-auth-open")
            } else {
                waiting("Waiting for you to finish signing in with \(provider) in your browser…")
                if !(listed && pasting) { reopen(url) }
            }
        }
        if helps {
            Button("It did not come back?") { showingWays.toggle() }.buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("source-auth-paste-instead")
        }
        if listed {
            let comesBackHere = challenge.catchable == true && !elsewhere
            returnList(url, localhost: comesBackHere ? "This Mac" : computerName, accepts: pending.expectsAnswer)
        }
        if redirectStalled, pending.expectsAnswer, !elsewhere, !helps {
            SourceFieldGroup {
                Text("Did your browser show an error page?").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                Text(
                    "If the page after you approved doesn’t load, copy the whole address from your browser’s address bar and paste it here."
                )
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
                addressField
            }
        }
    }

    /// Whether this Mac listens for the end of the sign-in at `url`.
    private func catches(_ pending: AuthSnapshot.Pending, url: URL) -> Bool {
        pending.expectsAnswer && pending.challenge.via == "loopback" && flow.catchesReturn(of: url)
    }

    /// Whether the last page of the sign-in at `url` only loads on another computer.
    private func endsElsewhere(_ pending: AuthSnapshot.Pending, url: URL) -> Bool {
        pending.challenge.via == "loopback" && flow.deviceId != flow.api.connection.collectorDeviceId && !catches(pending, url: url)
    }

    /// The ways for the sign-in to come back. Pasting brings its own button for the page, since the sign-in
    /// then ends in whichever browser the person likes.
    @ViewBuilder private func returnList(_ url: URL, localhost: String, accepts: Bool) -> some View {
        let options = SourceReturnOption.list(
            ways: flow.returnWays, otherWay: flow.otherWay, localhost: localhost, acceptsPaste: accepts
        )
        if !options.isEmpty {
            SourceReturnList(options: options, pasting: $pasting, startOver: { ways in Task { await flow.signIn(without: ways) } }) {
                Button { open(url) } label: { Label("Open the Sign-In Page", systemImage: "arrow.up.forward.app") }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("source-auth-open")
                addressField
            }.disabled(flow.busy)
        }
    }

    private func reopen(_ url: URL) -> some View {
        Button("Open the Sign-In Page Again") { open(url) }.buttonStyle(DesktopButtonStyle())
            .accessibilityIdentifier("source-auth-reopen")
    }

    /// A sign-in whose last page only loads on the computer that collects this source: the link goes
    /// there, and this step moves on by itself once it is done.
    @ViewBuilder private func handOver(_ url: URL) -> some View {
        Label("Sign in on \(computerName)", systemImage: "exclamationmark.triangle.fill")
            .font(DesktopDesignTokens.Typography.body.weight(.semibold)).foregroundStyle(DesktopTheme.warning)
        Text("The last page of this sign-in only loads on \(computerName). Open this link in any browser there.")
            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.absoluteString, forType: .string)
        } label: {
            Label("Copy Link", systemImage: "doc.on.doc").frame(maxWidth: .infinity)
        }
        .buttonStyle(DesktopButtonStyle(primary: true)).controlSize(.large).keyboardShortcut(.defaultAction)
        .accessibilityIdentifier("source-auth-copy-link")
        waiting("Waiting for the sign-in to finish on \(computerName)…")
    }

    @ViewBuilder private var addressField: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Address of the last page").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            SecureField("Address of the last page", text: binding("url")).desktopField()
                .accessibilityLabel("Address of the last page").accessibilityIdentifier("source-auth-answer")
        }
        HStack {
            Spacer()
            Button("Continue") { Task { await flow.submitAnswer() } }
                .buttonStyle(DesktopButtonStyle(primary: openedAt != nil))
                .disabled((flow.answer["url"] ?? "").trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityIdentifier("source-auth-submit")
        }
    }

    private var computerName: String {
        DesktopSourceText.collectorInSentence(DesktopSourceText.computer(
            flow.deviceId,
            devices: store.devices,
            localId: flow.api.connection.collectorDeviceId,
            hosts: flow.advertisedHosts
        ))
    }

    private func open(_ url: URL) {
        Task {
            guard await flow.openSignIn(at: url, in: { store.openBrowser($0) }) else { return }
            openedAt = Date()
            redirectStalled = false
        }
    }

    @ViewBuilder private func otherChallengeView(_ pending: AuthSnapshot.Pending) -> some View {
        let challenge = pending.challenge
        SourceFieldGroup {
            Text(DesktopSourceHealth.safeText(challenge.title)).font(DesktopDesignTokens.Typography.body.weight(.semibold))
            if let instructions = challenge.instructions {
                Text(.init(DesktopSourceHealth.safeText(instructions)))
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let data = challenge.data { QRCodeView(payload: data) }
            ForEach(challenge.fields ?? []) { param in
                SourceParameterField(
                    param: param, value: binding(param.name), allowsFilePicker: false, problem: flow.fieldProblems[param.name]
                )
            }
            if pending.expectsAnswer, challenge.kind == "code" || challenge.kind == "redirect" {
                let label = challenge.kind == "code" ? "Confirmation code" : "Address of the last page"
                let problem = challenge.kind == "code" ? flow.fieldProblems["code"] : nil
                VStack(alignment: .leading, spacing: 6) {
                    Text(label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    SecureField(label, text: binding(challenge.kind == "code" ? "code" : "url"))
                        .desktopField(invalid: problem != nil)
                        .accessibilityLabel(label).accessibilityIdentifier("source-auth-answer")
                    SourceFieldProblem(text: problem, field: "code")
                }
            }
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let url = challenge.url {
                Button(pending.expectsAnswer ? "Open in Browser" : "Continue in Browser") { store.openBrowser(url) }
                    .buttonStyle(DesktopButtonStyle(primary: !pending.expectsAnswer))
            }
            if pending.expectsAnswer, ["redirect", "code", "fields"].contains(challenge.kind) {
                Button("Continue") { Task { await flow.submitAnswer() } }
                    .buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
            } else if challenge.kind != "widget", flow.error == nil {
                waiting(challenge.url != nil ? "Waiting for you to finish in your browser…" : "Waiting for confirmation…")
            }
        }
    }

    @ViewBuilder private var legacy: some View {
        if auth.authUrl != nil || auth.qrData != nil || flow.descriptor.acceptsAuthCode == true {
            SourceFieldGroup {
                if let message = auth.message {
                    Text(DesktopSourceHealth.safeText(message))
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                if let data = auth.qrData { QRCodeView(payload: data) }
                if flow.descriptor.acceptsAuthCode == true {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Address of the last page, or the code").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                            .accessibilityIdentifier("source-legacy-auth-answer-label")
                        SecureField("Address of the last page, or the code", text: binding("code"))
                            .desktopField().accessibilityIdentifier("source-legacy-auth-answer")
                    }
                }
            }
        }
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let url = auth.authUrl {
                Button("Continue in Browser") { store.openBrowser(url) }
                    .buttonStyle(DesktopButtonStyle(primary: flow.descriptor.acceptsAuthCode != true))
            }
            if flow.descriptor.acceptsAuthCode == true {
                Button("Continue") { Task { await flow.submitLegacyCode() } }.buttonStyle(DesktopButtonStyle(primary: true))
            } else if flow.error == nil {
                waiting(auth.authUrl != nil ? "Waiting for you to finish in your browser…" : "Waiting for confirmation…")
            }
        }
    }

    private func waiting(_ text: String) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            DesktopActivityIndicator().controlSize(.small)
            Text(flow.connectionStatus ?? text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        }.accessibilityElement(children: .combine).accessibilityIdentifier("source-auth-waiting")
    }

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { flow.answer[key] ?? "" }, set: { value in flow.answer[key] = value })
    }
}

/// One quiet surface holding a step's fields.
struct SourceFieldGroup<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(DesktopDesignTokens.Space.regular)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// A local selection stays in the same text form as a manually entered parameter.
/// Reject the whole selection if the collector would split or trim a chosen path.
struct SourcePathSelection {
    let multiple: Bool
    let mustExist: String?
    let splitsCommas: Bool

    init?(param: DesktopDescriptor.Param, list: DesktopDescriptor.Setting?, allowsFilePicker: Bool) {
        guard allowsFilePicker else { return nil }
        if param.type == "path" {
            multiple = false
            mustExist = param.mustExist
            splitsCommas = false
        } else if let list, list.of?.kind == "path" {
            multiple = true
            mustExist = list.of?.mustExist
            splitsCommas = list.separator == "comma-or-newline"
        } else { return nil }
    }

    func applying(_ paths: [String], to current: String) -> String? {
        guard multiple else { return paths.first }
        var value = current
        var seen = Set(current.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) })
        for path in paths {
            guard !path.isEmpty, !path.contains(where: \.isNewline), path == path.trimmingCharacters(in: .whitespacesAndNewlines),
                  !splitsCommas || !path.contains(",") else { return nil }
            guard seen.insert(path).inserted else { continue }
            if !value.isEmpty, !value.hasSuffix("\n") { value += "\n" }
            value += path
        }
        return value
    }
}

/// What is wrong with the value of the field above it.
struct SourceFieldProblem: View {
    let text: String?
    let field: String

    var body: some View {
        if let text {
            Label(text, systemImage: "exclamationmark.circle").font(DesktopDesignTokens.Typography.metadata)
                .foregroundStyle(DesktopTheme.danger).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("source-field-problem-\(field)")
        }
    }
}

struct SourceParameterField: View {
    let param: DesktopDescriptor.Param
    @Binding var value: String
    let allowsFilePicker: Bool
    var list: DesktopDescriptor.Setting?
    /// The value is a number or a few characters, as a depth or a duration is.
    var short = false
    /// What a choice nobody made says.
    var unset = "Choose…"
    /// What is wrong with the value, shown under it.
    var problem: String?
    @State private var rejectedSelection = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(param.label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            if param.type == "secret" { SecureField(param.placeholder ?? "", text: $value).desktopField(invalid: problem != nil).accessibilityLabel(param.label)
                .accessibilityIdentifier("source-param-\(param.name)") }
            else if param.type == "select" {
                Picker(param.label, selection: $value) {
                    Text(unset).tag("")
                    ForEach(param.options ?? []) { option in Text(option.label).tag(option.value) }
                }.labelsHidden().fixedSize().accessibilityIdentifier("source-param-\(param.name)")
            } else {
                HStack(alignment: list == nil ? .center : .top) {
                    if list != nil {
                        TextEditor(text: $value)
                            .font(DesktopDesignTokens.Typography.body)
                            .frame(height: 80)
                            .overlay(alignment: .topLeading) {
                                if value.isEmpty, let placeholder = param.placeholder {
                                    Text(placeholder).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.tertiary)
                                        .padding(.leading, 5).allowsHitTesting(false).accessibilityHidden(true)
                                }
                            }
                            .desktopTextArea(invalid: problem != nil)
                            .accessibilityLabel(param.label).accessibilityHint("Enter one value per line.")
                            .accessibilityIdentifier("source-list-\(param.name)")
                    } else {
                        TextField(param.placeholder ?? "", text: $value).desktopField(invalid: problem != nil, short: short).accessibilityLabel(param.label)
                            .accessibilityIdentifier("source-param-\(param.name)")
                    }
                    if let selection = SourcePathSelection(param: param, list: list, allowsFilePicker: allowsFilePicker) {
                        Button("Choose…") { choose(selection) }.buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("source-choose-\(param.name)")
                    }
                }
                if rejectedSelection {
                    Text("A selected path can’t be stored as a single entry. Choose another path.")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.danger)
                }
            }
            SourceFieldProblem(text: problem, field: param.name)
            if let help = param.help {
                Text(help).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onChange(of: value) { rejectedSelection = false }
    }

    private func choose(_ selection: SourcePathSelection) {
        let chosen = DesktopFilePanel.choose(DesktopFilePanel(purpose: .open(
            files: selection.mustExist != "directory", folders: selection.mustExist != "file", multiple: selection.multiple
        )))
        guard !chosen.isEmpty else { return }
        guard let updated = selection.applying(chosen.map(\.path), to: value) else {
            rejectedSelection = true
            return
        }
        rejectedSelection = false
        value = updated
    }
}

struct QRCodeView: View {
    let payload: String
    var body: some View {
        if let image {
            Image(nsImage: image).interpolation(.none).resizable().frame(width: 220, height: 220)
                .padding(14).background(.white).clipShape(RoundedRectangle(cornerRadius: 12))
                .accessibilityLabel("Scan this code with the app you are connecting")
        }
    }

    private var image: NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(payload.utf8)
        guard let output = filter.outputImage,
              let cgImage = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return NSImage(cgImage: cgImage, size: NSSize(width: output.extent.width, height: output.extent.height))
    }
}
