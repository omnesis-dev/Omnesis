// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Adding one source, step by step. Leaving the screen stops its sign-in.
struct AddSourceFlowView: View {
    @State private var flow: AddSourceFlow
    /// On to the whole catalogue; nil where the setup was not opened from it.
    private let onAddAnother: (() -> Void)?
    let onDone: () -> Void
    @State private var showsPairing = false
    /// The person has answered the first page.
    @State private var isUnderWay = false
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    /// The devices a source could move to, when a preview knows them.
    private let moveFrom: SourceAdminModel?

    init(
        flow: AddSourceFlow,
        moveFrom: SourceAdminModel? = nil,
        onAddAnother: (() -> Void)? = nil,
        onDone: @escaping () -> Void
    ) {
        _flow = State(initialValue: flow)
        self.moveFrom = moveFrom
        self.onAddAnother = onAddAnother
        self.onDone = onDone
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                // The step of a sign-in has the page's only title.
                if !isSigningIn { header.padding(.bottom, Theme.Spacing.lg) }
                stage
            }
            .padding(Theme.Spacing.lg)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(isSigningIn ? "" : flow.offer.name)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: flow.stage) { stage, _ in
            if case .working = stage { return }
            if stage == .noComputer { return }
            isUnderWay = true
        }
        .task(id: flow.stage == .noComputer) {
            await ComputerWatch.run(while: { flow.stage == .noComputer }, look: { await flow.lookForComputer() })
        }
        .onAppear { flow.start() }
        .onDisappear {
            flow.leave()
            // A decision that waited for the setup to end can open now.
            store.notificationRouter.approvalAvailable()
        }
        .sheet(isPresented: $showsPairing) { PairDeviceView() }
    }

    private var isSigningIn: Bool {
        flow.stage == .signIn && flow.signIn != nil
    }

    /// What the source reads is said once, on the first page.
    private var showsSummary: Bool {
        if isUnderWay || flow.offer.summary.isEmpty { return false }
        return switch flow.stage {
        case .credentials, .signIn, .signInFailed, .done: false
        case .choose(let offer): !offer.isFromSignIn
        default: true
        }
    }

    private var header: some View {
        HStack(alignment: showsSummary || flow.offer.experimental ? .top : .center, spacing: Theme.Spacing.md) {
            SourceOfferIcon(offer: flow.offer, size: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(flow.offer.name)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                if showsSummary { AddSourceLead(text: flow.offer.summary) }
                if flow.offer.experimental {
                    Text(AddSourceCopy.experimental).font(.footnote).foregroundStyle(Theme.textMuted)
                }
            }
        }
    }

    @ViewBuilder
    private var stage: some View {
        switch flow.stage {
        case .working(let text): AddSourceWorking(text: text)
        case .guide(let guide): SourceSetupGuideView(guide: guide) { showsPairing = true }
        case .join, .configure, .enable, .exclusive, .paused, .pickComputer: AddSourceChoiceStage(flow: flow, moveFrom: moveFrom)
        case .form: AddSourceFormView(flow: flow)
        case .noComputer:
            closing(AddSourceNote(tone: .info, text: AddSourceCopy.noHost(flow.offer.name)))
        case .choose(let offer): AccountChoiceView(flow: flow, offer: offer).id(offer.fresh)
        case .credentials(let ask):
            CredentialsWizardView(ask: ask, isSaving: flow.isSavingCredentials, problem: flow.credentialsProblem) {
                flow.submitCredentials($0)
            }
        case .signIn:
            if let signIn = flow.signIn {
                SignInStepView(
                    signIn: signIn,
                    providerName: flow.offer.provider.name,
                    machine: flow.device?.name,
                    offer: flow.offer
                )
                cancelButton
            }
        case .signInFailed(let problem):
            SignInFailedView(
                problem: problem,
                canChangeCredentials: problem.areCredentialsRejected && flow.offer.credentials != nil,
                host: flow
            )
        case .done(let report): AddSourceReportView(report: report, onAddAnother: onAddAnother, onDone: onDone)
        case .notice(let text): closing(AddSourceNote(tone: .info, text: text))
        case .failed(let text): closing(AddSourceNote(tone: .danger, text: text))
        }
    }

    @ViewBuilder
    private func closing(_ note: AddSourceNote) -> some View {
        note
        Button(AddSourceCopy.back) { dismiss() }.buttonStyle(GroupedSecondaryButtonStyle())
    }

    private var cancelButton: some View {
        Button(AddSourceCopy.cancel) { dismiss() }
            .frame(maxWidth: .infinity, minHeight: 44)
            .tint(Theme.textSecondary)
    }
}

/// The stages that ask which computer, or what to do with a source that is there already.
private struct AddSourceChoiceStage: View {
    let flow: AddSourceFlow
    let moveFrom: SourceAdminModel?

    private var name: String {
        flow.offer.name
    }

    var body: some View {
        switch flow.stage {
        case .pickComputer(let hosts):
            if let problem = flow.pickProblem { AddSourceNote(tone: .danger, text: problem) }
            AddSourceQuestion(text: AddSourceCopy.pickComputer(name))
            AddSourceGroup(hosts) { host in AddSourceOptionRow(title: host.name) { flow.use(host) } }
        case .join(let source, let hostName, let candidates, let members):
            AddSourceQuestion(text: AddSourceCopy.joinHint(name, hostName))
            AddSourceGroup(candidates) { device in
                AddSourceOptionRow(title: device.name, systemImage: DeviceSymbol.name(device.kind)) {
                    flow.join(source, from: device)
                }
            }
            if !members.isEmpty {
                configureRows(source, members, title: AddSourceCopy.orUpdateMember)
            }
        case .configure(let source, let members):
            AddSourceQuestion(text: AddSourceCopy.memberConfigureHint(name))
            configureRows(source, members)
        case .enable(let source, let mode):
            AddSourceQuestion(text: AddSourceCopy.enableModeHint(name))
            Button(AddSourceCopy.enableModeBtn) { flow.enable(source, mode: mode) }
                .buttonStyle(GroupedConfirmButtonStyle())
        case .exclusive(let source, let hostName):
            AddSourceExclusiveStage(name: name, sourceId: source.id, hostName: hostName, admin: moveFrom)
        case .paused(let source, let hostName):
            AddSourceNote(
                tone: .info,
                title: AddSourceCopy.pausedBanner(name, hostName),
                text: AddSourceCopy.pausedHint(hostName)
            )
            Button(AddSourceCopy.resume) { flow.resume(source, hostName: hostName) }
                .buttonStyle(GroupedConfirmButtonStyle())
        default: EmptyView()
        }
    }

    private func configureRows(_ source: ListedSource, _ members: [HostDevice], title: String? = nil) -> some View {
        AddSourceGroup(members, title: title) { device in
            AddSourceOptionRow(title: AddSourceCopy.configureName(device.name), systemImage: DeviceSymbol.name(device.kind)) {
                flow.configure(source, on: device)
            }
        }
    }
}

/// The picture for a kind of device.
private enum DeviceSymbol {
    static func name(_ kind: String) -> String {
        ["ios", "android"].contains(kind) ? "iphone" : "desktopcomputer"
    }
}

/// The question a choice answers.
struct AddSourceQuestion: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.headline)
            .foregroundStyle(Theme.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A source one computer already reads, of a kind only one can: open it, or let another computer take it over.
private struct AddSourceExclusiveStage: View {
    let name: String
    let sourceId: String
    let hostName: String
    @State private var admin: SourceAdminModel
    @State private var moving: HostChange?
    @State private var outcome: ActionOutcome?
    @State private var isMoving = false
    @Environment(AppStore.self) private var store

    init(name: String, sourceId: String, hostName: String, admin: SourceAdminModel?) {
        self.name = name
        self.sourceId = sourceId
        self.hostName = hostName
        _admin = State(initialValue: admin ?? SourceAdminModel())
    }

    var body: some View {
        if let outcome {
            AddSourceNote(tone: outcome.failed ? .danger : .success, text: outcome.text)
        }
        if outcome?.failed != false {
            AddSourceQuestion(text: AddSourceCopy.exclusiveBanner(name, hostName))
        }
        if isMoving {
            AddSourceWorking(text: AddSourceCopy.checking)
        } else if let options, !options.move.isEmpty, outcome?.failed != false {
            Button(AddSourceCopy.moveInstead) { moving = .move }.buttonStyle(GroupedConfirmButtonStyle())
        }
        NavigationLink { SourceDetailView(sourceId: sourceId) } label: { Text(AddSourceCopy.openSource) }
            .buttonStyle(GroupedSecondaryButtonStyle())
            .sheet(item: $moving) { change in
                if let options {
                    HostChangeSheet(change: change, sourceName: name, options: options) { device in Task { await move(to: device) } }
                }
            }
            .task {
                guard admin.descriptor == nil, let client = store.admin else { return }
                await admin.load(sourceType: sourceTypeOf(sourceId), client: client)
            }
    }

    private var options: SourceAdminOptions? {
        store.sources.first { $0.id == sourceId }.map {
            SourceAdminOptions(
                source: $0, descriptor: admin.descriptor, devices: admin.devices, thisDeviceId: store.pairing?.deviceId
            )
        }
    }

    private func move(to device: DeviceChoice) async {
        guard let client = store.admin else { return }
        isMoving = true
        defer { isMoving = false }
        do {
            let note = try await admin.change(.move, sourceId: sourceId, sourceName: name, device: device, client: client)
            await store.refreshSources()
            outcome = note.map { ActionOutcome(text: $0) }
        } catch {
            outcome = ActionOutcome(text: gatewayActionError(error), failed: true)
        }
    }
}

/// The values a source needs, and the settings that may be chosen with them.
private struct AddSourceFormView: View {
    @Bindable var flow: AddSourceFlow
    @State private var showsSettings = false

    var body: some View {
        if !flow.form.fields.isEmpty {
            AddSourceGroup(flow.form.fields) { field in
                SourceFormFieldRow(
                    field: field,
                    value: Binding(
                        get: { flow.form.values[field.name] ?? "" },
                        set: { flow.form.values[field.name] = $0 }
                    ),
                    problem: flow.form.problems[field.name]
                )
            }
        }
        if !flow.form.settings.isEmpty {
            AddSourceFold(title: AddSourceCopy.moreSettings, isOpen: $showsSettings) {
                AddSourceGroup(flow.form.settings, id: \.name, title: AddSourceCopy.moreSettingsHint) { field in
                    SourceSettingFieldRow(
                        field: field,
                        current: nil,
                        scope: .shared,
                        draft: flow.form.drafts[field.name],
                        problem: flow.form.problems[field.name],
                        disabled: flow.isCheckingForm
                    ) { flow.form.drafts[field.name] = $0 }
                }
            }
            .padding(.horizontal, showsSettings ? 0 : Theme.Spacing.xs)
            .onChange(of: flow.form.problems) { _, problems in
                if flow.form.settings.contains(where: { problems[$0.name] != nil }) { showsSettings = true }
            }
        }
        Button(flow.isCheckingForm ? AddSourceCopy.checking : AddSourceCopy.proceed) { flow.submitForm() }
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(flow.isCheckingForm)
    }
}

/// The accounts that can be added, each ticked to begin with.
private struct AccountChoiceView: View {
    let flow: AddSourceFlow
    let offer: AccountOffer
    @State private var ticked: Set<String>

    init(flow: AddSourceFlow, offer: AccountOffer) {
        self.flow = flow
        self.offer = offer
        _ticked = State(initialValue: Set(offer.fresh))
    }

    var body: some View {
        AddSourceQuestion(text: lead)
        AddSourceGroup(offer.fresh, id: \.self) { account in
            Toggle(isOn: Binding(
                get: { ticked.contains(account) },
                set: { if $0 { ticked.insert(account) } else { ticked.remove(account) } }
            )) {
                Text(account).font(.body).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
            }
            .tint(Theme.accent)
        }
        if !offer.alreadyAdded.isEmpty {
            AddSourceLead(text: AddSourceCopy.alreadyList(offer.alreadyAdded.joined(separator: ", ")))
        }
        Button(AddSourceCopy.proceed) { flow.add(offer.fresh.filter(ticked.contains)) }
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(ticked.isEmpty)
        if flow.offer.hasAuthFlow {
            Button(AddSourceCopy.connectDifferent(flow.offer.name)) { flow.connectDifferentAccount() }
                .buttonStyle(GroupedSecondaryButtonStyle())
        }
    }

    private var lead: String {
        let count = String(offer.fresh.count)
        if offer.isFromSignIn { return AddSourceCopy.signInCovers(count, flow.offer.name) }
        return offer.fresh.count == 1 ? AddSourceCopy.foundOne : AddSourceCopy.foundMany(count)
    }
}

/// What came of it, one line for every source.
private struct AddSourceReportView: View {
    let report: AddSourceReport
    let onAddAnother: (() -> Void)?
    let onDone: () -> Void

    var body: some View {
        ForEach(report.lines) { line in
            AddSourceNote(tone: line.isRefusal ? .warning : .success, title: line.title, text: line.detail)
        }
        SignInAftermath(notices: report.notices, accessEndsAt: report.accessEndsAt)
        Button(AddSourceCopy.done, action: onDone).buttonStyle(GroupedConfirmButtonStyle())
        if let onAddAnother {
            Button(AddSourceCopy.addAnother, action: onAddAnother).buttonStyle(GroupedSecondaryButtonStyle())
        }
    }
}

/// What the provider said once the sign-in was through.
struct SignInAftermath: View {
    let notices: [SignInRecord.Notice]
    let accessEndsAt: String?

    var body: some View {
        ForEach(notices, id: \.title) { AddSourceNote(tone: .warning, title: $0.title, text: $0.detail) }
        if let end = accessEndsAt.flatMap(SourceMoment.date) {
            AddSourceLead(text: AddSourceCopy.accessUntil(SourceMoment.day(end)))
        }
    }
}

/// A source's own guide to setting up its companion app.
private struct SourceSetupGuideView: View {
    let guide: SourceSetupGuide?
    let onPair: () -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let guide {
            AddSourceQuestion(text: guide.title)
            ForEach(guide.paragraphs, id: \.self) { MarkdownView(text: $0, bodySize: 15) }
            ForEach(guide.links, id: \.url) { link in
                Button(link.label) { openURL(link.url) }.buttonStyle(GroupedSecondaryButtonStyle())
            }
            if let note = guide.note { AddSourceNote(tone: .info, text: note) }
            if let pairing = guide.pairing {
                Button(pairing.label, action: onPair).buttonStyle(GroupedConfirmButtonStyle())
            }
        } else {
            AddSourceNote(tone: .warning, title: AddSourceCopy.guideTitle, text: AddSourceCopy.guideUnavailable)
        }
    }
}
#endif
