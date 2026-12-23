// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Adding one source, step by step. Leaving the screen stops its sign-in.
struct AddSourceFlowView: View {
    @State private var flow: AddSourceFlow
    let onDone: () -> Void
    @State private var showsPairing = false
    @Environment(\.dismiss) private var dismiss

    init(flow: AddSourceFlow, onDone: @escaping () -> Void) {
        _flow = State(initialValue: flow)
        self.onDone = onDone
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                header
                stage
            }
            .padding(Theme.Spacing.lg)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(flow.offer.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { flow.start() }
        .onDisappear { flow.leave() }
        .sheet(isPresented: $showsPairing) { PairDeviceView() }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.md) {
            SourceOfferIcon(offer: flow.offer, size: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(flow.offer.name).font(.title3.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                if !flow.offer.summary.isEmpty { AddSourceLead(text: flow.offer.summary) }
                if flow.offer.experimental {
                    OmnesisPill(text: AddSourceCopy.experimental, colors: Theme.PillColor.neutralPill)
                }
            }
        }
    }

    @ViewBuilder
    private var stage: some View {
        switch flow.stage {
        case .working(let text): AddSourceWorking(text: text)
        case .guide(let guide): SourceSetupGuideView(guide: guide) { showsPairing = true }
        case .join, .configure, .enable, .exclusive, .paused, .pickComputer: AddSourceChoiceStage(flow: flow)
        case .form: AddSourceFormView(flow: flow)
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
                    widgetOrigins: flow.offer.widgetOrigins
                )
                cancelButton
            }
        case .signInFailed(let problem):
            SignInFailedView(
                problem: problem,
                canChangeCredentials: problem.areCredentialsRejected && flow.offer.credentials != nil,
                host: flow
            )
        case .done(let report): AddSourceReportView(report: report, onAddAnother: { dismiss() }, onDone: onDone)
        case .notice(let text): closing(AddSourceNote(tone: .info, text: text))
        case .failed(let text): closing(AddSourceNote(tone: .danger, text: text))
        }
    }

    @ViewBuilder
    private func closing(_ note: AddSourceNote) -> some View {
        note
        Button(AddSourceCopy.back) { dismiss() }.buttonStyle(AccessSecondaryButtonStyle())
    }

    private var cancelButton: some View {
        Button(AddSourceCopy.cancel) { dismiss() }
            .frame(maxWidth: .infinity, minHeight: 44)
            .tint(Theme.danger)
    }
}

/// The stages that ask which computer, or what to do with a source that is there already.
private struct AddSourceChoiceStage: View {
    let flow: AddSourceFlow

    private var name: String {
        flow.offer.name
    }

    var body: some View {
        switch flow.stage {
        case .pickComputer(let hosts):
            if let problem = flow.pickProblem { AddSourceNote(tone: .danger, text: problem) }
            AddSourceLead(text: AddSourceCopy.pickComputer(name))
            ForEach(hosts) { host in AddSourceOptionRow(title: host.name) { flow.use(host) } }
        case .join(let source, let hostName, let candidates, let members):
            AddSourceLead(text: AddSourceCopy.joinHint(name, source.id, hostName, source.multiDeviceMode))
            ForEach(candidates) { device in
                AddSourceOptionRow(title: AddSourceCopy.joinFrom(device.name), systemImage: DeviceSymbol.name(device.kind)) {
                    flow.join(source, from: device)
                }
            }
            if !members.isEmpty {
                AddSourceLead(text: AddSourceCopy.orUpdateMember)
                configureRows(source, members)
            }
        case .configure(let source, let members):
            AddSourceLead(text: AddSourceCopy.memberConfigureHint(name))
            configureRows(source, members)
        case .enable(let source, let mode):
            AddSourceLead(text: AddSourceCopy.enableModeHint(name, mode))
            Button(AddSourceCopy.enableModeBtn(mode)) { flow.enable(source, mode: mode) }
                .buttonStyle(AccessPrimaryButtonStyle())
        case .exclusive(let source, let hostName):
            AddSourceNote(tone: .info, text: AddSourceCopy.exclusiveBanner(name, source.id, hostName))
            NavigationLink { SourceDetailView(sourceId: source.id) } label: { Text(AddSourceCopy.openSource) }
                .buttonStyle(AccessSecondaryButtonStyle())
        case .paused(let source, let hostName):
            AddSourceNote(
                tone: .info,
                title: AddSourceCopy.pausedBanner(name, source.id, hostName),
                text: AddSourceCopy.pausedHint(hostName)
            )
            Button(AddSourceCopy.resume) { flow.resume(source, hostName: hostName) }
                .buttonStyle(AccessPrimaryButtonStyle())
        default: EmptyView()
        }
    }

    private func configureRows(_ source: ListedSource, _ members: [HostDevice]) -> some View {
        ForEach(members) { device in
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

/// The values a source needs, and the settings that may be chosen with them.
private struct AddSourceFormView: View {
    @Bindable var flow: AddSourceFlow
    @State private var showsSettings = false

    var body: some View {
        ForEach(flow.form.fields) { field in
            SourceFormFieldRow(
                field: field,
                value: Binding(
                    get: { flow.form.values[field.name] ?? "" },
                    set: { flow.form.values[field.name] = $0 }
                ),
                problem: flow.form.problems[field.name]
            )
        }
        if !flow.form.settings.isEmpty {
            DisclosureGroup(isExpanded: $showsSettings) {
                VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
                    AddSourceLead(text: AddSourceCopy.moreSettingsHint)
                    ForEach(flow.form.settings) { field in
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
                .padding(.top, Theme.Spacing.md)
            } label: {
                Text(AddSourceCopy.moreSettings).font(.subheadline.weight(.medium)).foregroundStyle(Theme.textPrimary)
            }
            .tint(Theme.accent)
            .onChange(of: flow.form.problems) { _, problems in
                if flow.form.settings.contains(where: { problems[$0.name] != nil }) { showsSettings = true }
            }
        }
        Button(flow.isCheckingForm ? AddSourceCopy.checking : AddSourceCopy.proceed) { flow.submitForm() }
            .buttonStyle(AccessPrimaryButtonStyle())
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
        AddSourceLead(text: lead)
        VStack(spacing: 0) {
            ForEach(offer.fresh, id: \.self) { account in
                Toggle(isOn: Binding(
                    get: { ticked.contains(account) },
                    set: { if $0 { ticked.insert(account) } else { ticked.remove(account) } }
                )) {
                    Text(account).font(.body).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
                }
                .tint(Theme.accent)
                .padding(Theme.Spacing.md)
                if account != offer.fresh.last { Divider() }
            }
        }
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large))
        if !offer.alreadyAdded.isEmpty {
            AddSourceLead(text: AddSourceCopy.alreadyList(offer.alreadyAdded.joined(separator: ", ")))
        }
        Button(AddSourceCopy.proceed) { flow.add(offer.fresh.filter(ticked.contains)) }
            .buttonStyle(AccessPrimaryButtonStyle())
            .disabled(ticked.isEmpty)
        if flow.offer.hasAuthFlow {
            Button(AddSourceCopy.connectDifferent(flow.offer.name)) { flow.connectDifferentAccount() }
                .buttonStyle(AccessSecondaryButtonStyle())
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
    let onAddAnother: () -> Void
    let onDone: () -> Void

    var body: some View {
        ForEach(report.lines) { line in
            AddSourceNote(tone: line.isRefusal ? .warning : .success, title: line.title, text: line.detail)
        }
        SignInAftermath(notices: report.notices, accessEndsAt: report.accessEndsAt)
        Button(AddSourceCopy.done, action: onDone).buttonStyle(AccessPrimaryButtonStyle())
        Button(AddSourceCopy.addAnother, action: onAddAnother).buttonStyle(AccessSecondaryButtonStyle())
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
            Text(guide.title).font(.headline).foregroundStyle(Theme.textPrimary).accessibilityAddTraits(.isHeader)
            ForEach(guide.paragraphs, id: \.self) { MarkdownView(text: $0, bodySize: 15) }
            ForEach(guide.links, id: \.url) { link in
                Button(link.label) { openURL(link.url) }.buttonStyle(AccessSecondaryButtonStyle())
            }
            if let note = guide.note { AddSourceNote(tone: .info, text: note) }
            if let pairing = guide.pairing {
                Button(pairing.label, action: onPair).buttonStyle(AccessPrimaryButtonStyle())
            }
        } else {
            AddSourceNote(tone: .warning, title: AddSourceCopy.guideTitle, text: AddSourceCopy.guideUnavailable)
        }
    }
}
#endif
