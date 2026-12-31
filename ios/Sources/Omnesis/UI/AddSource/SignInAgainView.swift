// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Signs in again to an account that lapsed, on the computer that uses it.
struct SignInAgainView: View {
    @State private var flow: SignInAgainFlow
    /// The names of the sources this sign-in feeds.
    let sourceNames: [String]
    @Environment(\.dismiss) private var dismiss

    init(flow: SignInAgainFlow, sourceNames: [String]) {
        _flow = State(initialValue: flow)
        self.sourceNames = sourceNames
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                    // The step of a sign-in says this under its own title.
                    if !showsStep {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(flow.group.accountId)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Theme.textPrimary)
                                .textSelection(.enabled)
                            ForEach(context, id: \.self) { AddSourceLead(text: $0) }
                        }
                        .padding(.bottom, Theme.Spacing.lg)
                    }
                    stage
                }
                .padding(Theme.Spacing.lg)
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(showsStep ? "" : flow.providerName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(AddSourceCopy.close) { dismiss() } }
            }
        }
        .task { await flow.start() }
        // A stray swipe would stop the sign-in and lose what was typed; Close still leaves.
        .interactiveDismissDisabled(isSigningIn)
        .onDisappear { flow.leave() }
        .omnesisColorScheme()
    }

    /// The computer the sign-in is for, and the sources it feeds.
    private var context: [String] {
        let affected = sourceNames.isEmpty ? [] : [AddSourceCopy.affects(sourceNames.joined(separator: ", "))]
        return [AddSourceCopy.signInOn(flow.deviceName)] + affected
    }

    private var showsStep: Bool {
        flow.stage == .signIn && flow.signIn != nil
    }

    private var isSigningIn: Bool {
        switch flow.stage {
        case .credentials, .signIn: true
        default: false
        }
    }

    @ViewBuilder
    private var stage: some View {
        switch flow.stage {
        case .working(let text): AddSourceWorking(text: text)
        case .offline:
            AddSourceNote(tone: .warning, text: AddSourceCopy.collectorOffline)
            retryButton
        case .credentials(let ask):
            CredentialsWizardView(ask: ask, isSaving: flow.isSavingCredentials, problem: flow.credentialsProblem) {
                flow.submitCredentials($0)
            }
        case .signIn:
            if let signIn = flow.signIn {
                SignInStepView(
                    signIn: signIn,
                    providerName: flow.providerName,
                    machine: flow.deviceName,
                    offer: flow.offer,
                    context: [flow.group.accountId] + context
                )
            }
        case .signInFailed(let problem):
            SignInFailedView(
                problem: problem,
                canChangeCredentials: problem.areCredentialsRejected && flow.offer?.credentials != nil,
                host: flow
            )
        case .wrongAccount(let account):
            AddSourceNote(
                tone: .danger,
                title: AddSourceCopy.wrongAccountTitle,
                text: AddSourceCopy.wrongAccount(account, flow.group.accountId)
            )
            retryButton
        case .done(let record):
            AddSourceNote(
                tone: .success,
                title: AddSourceCopy.renewedTitle(flow.providerName),
                text: AddSourceCopy.isReading
            )
            SignInAftermath(notices: record.notices, accessEndsAt: record.accessEndsAt)
            Button(AddSourceCopy.done) { dismiss() }.buttonStyle(GroupedConfirmButtonStyle())
        case .failed(let text):
            AddSourceNote(tone: .danger, text: text)
            retryButton
        }
    }

    private var retryButton: some View {
        Button(AddSourceCopy.tryAgain) { flow.retrySignIn() }.buttonStyle(GroupedConfirmButtonStyle())
    }
}

/// The sources that wait for the person: a device to pair again, a sign-in to
/// renew, or a permission to give on a computer. Each shows its title alone until it is opened, so
/// the sources stay in view beneath several of them.
struct SourceAttentionSection: View {
    let attention: SourceAttention
    let store: AppStore
    /// The sign-in the person asked for. The screen around this section shows
    /// it, as the section goes once nothing waits any more.
    @Binding var signingIn: SignInAgainGroup?
    /// The device the person asked to pair again, shown the same way.
    @Binding var reconnecting: DeviceRecord?
    /// Each provider's own name, once the catalogue has been read.
    @State private var providerNames: [String: String] = [:]
    @State private var open: Set<String>

    /// `initiallyOpen` names the notices, by group, that start opened, for previews and snapshots.
    init(
        attention: SourceAttention,
        store: AppStore,
        signingIn: Binding<SignInAgainGroup?>,
        reconnecting: Binding<DeviceRecord?>,
        initiallyOpen: Set<String> = []
    ) {
        self.attention = attention
        self.store = store
        _signingIn = signingIn
        _reconnecting = reconnecting
        _open = State(initialValue: initiallyOpen)
    }

    var body: some View {
        VStack(spacing: Theme.Spacing.sm) {
            ForEach(attention.reconnects) { group in
                AttentionNotice(tone: .warning, title: AddSourceCopy.reconnect(group.device.name), isOpen: isOpen(group.id)) {
                    Text(AddSourceCopy.reconnectBody(names(group.sourceIds)))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(AddSourceCopy.reconnectDevice) { reconnecting = group.device }
                        .buttonStyle(GroupedSecondaryButtonStyle())
                }
            }
            ForEach(attention.lapsed) { group in
                card(
                    group,
                    tone: .danger,
                    title: AddSourceCopy.needsReauth(providerName(group)),
                    details: [AddSourceCopy.affects(names(group.sourceIds))]
                )
            }
            ForEach(attention.expiring) { group in
                card(
                    group,
                    tone: .warning,
                    title: AddSourceCopy.expiresSoon(providerName(group)),
                    details: group.expiresAt.map { [AddSourceCopy.expiresOn(SourceMoment.day($0))] } ?? []
                )
            }
            ForEach(attention.remediations) { group in
                AttentionNotice(
                    tone: .warning,
                    title: AddSourceCopy.remedyOn(
                        group.remediation.summary,
                        group.deviceId.map(store.hostName) ?? AddSourceCopy.itsCollector
                    ),
                    isOpen: isOpen(group.id)
                ) {
                    RemediationSteps(group: group, sourceNames: names(group.sourceIds))
                }
            }
        }
        .task(id: attention.lapsed.isEmpty && attention.expiring.isEmpty) {
            guard !attention.lapsed.isEmpty || !attention.expiring.isEmpty,
                  let offers = try? await store.admin?.sourceOffers() else { return }
            providerNames = Dictionary(offers.map { ($0.provider.id, $0.provider.name) }, uniquingKeysWith: { first, _ in first })
        }
    }

    private func providerName(_ group: SignInAgainGroup) -> String {
        providerNames[group.providerType] ?? names(group.sourceIds)
    }

    private func card(_ group: SignInAgainGroup, tone: AddSourceNote.Tone, title: String, details: [String]) -> some View {
        AttentionNotice(tone: tone, title: title, isOpen: isOpen(group.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: "\(group.accountId) · \(store.hostName(group.deviceId))").font(.subheadline)
                ForEach(details, id: \.self) { Text($0).font(.footnote) }
            }
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            Button(AddSourceCopy.signInAgain) { signingIn = group }
                .buttonStyle(GroupedSecondaryButtonStyle())
        }
    }

    private func isOpen(_ id: String) -> Binding<Bool> {
        Binding(get: { open.contains(id) }, set: { if $0 { open.insert(id) } else { open.remove(id) } })
    }

    private func names(_ sourceIds: [String]) -> String {
        store.sourceNames(sourceIds).joined(separator: ", ")
    }
}

/// One thing that waits for the person: its title, and what to do about it once opened.
struct AttentionNotice<Content: View>: View {
    let tone: AddSourceNote.Tone
    let title: String
    @Binding var isOpen: Bool
    @ViewBuilder let content: () -> Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { isOpen.toggle() }
            } label: {
                HStack(spacing: Theme.Spacing.sm) {
                    Image(systemName: tone.symbol).foregroundStyle(tone.color).accessibilityHidden(true)
                    Text(title)
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(isOpen ? nil : 2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.textMuted)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .font(.subheadline)
                .padding(.horizontal, Theme.Spacing.lg)
                .padding(.vertical, Theme.Spacing.sm)
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
            if isOpen {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding([.horizontal, .bottom], Theme.Spacing.lg)
                    .transition(.opacity)
            }
        }
        .background(tone.color.opacity(0.1), in: RoundedRectangle(cornerRadius: 22))
        .clipShape(RoundedRectangle(cornerRadius: 22))
    }
}

/// A fix to carry out on one computer, in the source's own steps.
private struct RemediationSteps: View {
    let group: RemediationGroup
    let sourceNames: String

    var body: some View {
        Text(AddSourceCopy.affects(sourceNames))
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.sm) {
                Text(verbatim: "\(index + 1).").monospacedDigit()
                MarkdownView(text: step, bodySize: 14, bodyColor: Theme.textSecondary)
            }
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
        }
        if let executable = group.remediation.executable {
            VStack(alignment: .leading, spacing: 4) {
                Text(AddSourceCopy.executableLabel).font(.footnote.weight(.medium)).foregroundStyle(Theme.textPrimary)
                Text(executable)
                    .font(.footnote.monospaced())
                    .foregroundStyle(Theme.textPrimary)
                    .textSelection(.enabled)
                Text(AddSourceCopy.executableTitle).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var steps: [String] {
        group.remediation.steps + (group.remediation.restartRequired ? [AddSourceCopy.restartCollector] : [])
    }
}

extension AppStore {
    /// What needs the person among the sources the gateway lists.
    var sourceAttention: SourceAttention {
        SourceAttention(
            sources: listedSourceRecords,
            statuses: syncStatusesBySource,
            lostDevices: adminCoord.devicesToPairAgain
        )
    }

    /// The sign-in `source` runs on, when it runs on one.
    func signInBehind(_ source: SourceRecord) -> SignInAgainGroup? {
        SourceAttention.signIn(
            behind: ListedSource(source),
            sources: listedSourceRecords,
            statuses: syncStatusesBySource,
            lostDevices: adminCoord.devicesToPairAgain
        )
    }

    private var listedSourceRecords: [ListedSource] {
        sources.filter { $0.enabled && !$0.archived }.map(ListedSource.init)
    }

    func hostName(_ deviceId: String) -> String {
        deviceNamesById[deviceId] ?? String(deviceId.prefix(8))
    }

    func sourceNames(_ sourceIds: [String]) -> [String] {
        sourceIds.map { sourceLabel(forSourceId: $0) ?? sourceDisplayName(forType: sourceTypeOf($0)) }
    }
}

extension ListedSource {
    init(_ record: SourceRecord) {
        self.init(id: record.id, type: record.type, accountId: record.accountId, deviceId: record.deviceId)
        enabled = record.enabled
        members = record.members
        multiDeviceMode = record.multiDeviceMode ?? "exclusive"
    }
}

extension View {
    /// Signs in again over whatever screen asked for it.
    func signInAgainSheet(_ group: Binding<SignInAgainGroup?>) -> some View {
        modifier(SignInAgainSheet(group: group))
    }

    /// Pairs a device again over whatever screen asked for it.
    func reconnectSheet(_ device: Binding<DeviceRecord?>) -> some View {
        modifier(ReconnectSheet(device: device))
    }
}

private struct ReconnectSheet: ViewModifier {
    @Binding var device: DeviceRecord?
    @Environment(AppStore.self) private var store

    func body(content: Content) -> some View {
        content.sheet(
            item: $device,
            // The sources come back once the device has used its code.
            onDismiss: { Task { await store.refreshSources() } },
            content: { PairDeviceView(repairTarget: $0) }
        )
    }
}

private struct SignInAgainSheet: ViewModifier {
    @Binding var group: SignInAgainGroup?
    @Environment(AppStore.self) private var store

    func body(content: Content) -> some View {
        content.sheet(
            item: $group,
            onDismiss: { store.notificationRouter.approvalAvailable() },
            content: { group in
                if let gateway = store.admin {
                    SignInAgainView(
                        flow: SignInAgainFlow(group: group, deviceName: store.hostName(group.deviceId), gateway: gateway) {
                            Task { await store.refreshSources() }
                        },
                        sourceNames: store.sourceNames(group.sourceIds)
                    )
                }
            }
        )
    }
}
#endif
