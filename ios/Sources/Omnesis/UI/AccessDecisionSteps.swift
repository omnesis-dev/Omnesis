// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The question each decision screen asks, wherever it is shown.
enum AccessStepCopy {
    static func title(_ step: AccessFlowStep) -> String {
        switch step {
        case .overview: String(localized: "What would you like to change?")
        case .name: String(localized: "What should this access level be called?")
        case .permissions: String(localized: "What should this connection be allowed to do?")
        case .answerData: String(localized: "Which sources can Answer use?")
        case .directData, .directChoice: String(localized: "Which sources can Direct read?")
        case .future: String(localized: "What about new sources?")
        case .release: String(localized: "How should answers be released?")
        case .watches: String(localized: "Can agents keep watches?")
        case .agentApp: AccessAgentAppCopy.title
        case .review: String(localized: "Review your changes")
        }
    }

    static func subtitle(_ step: AccessFlowStep) -> String? {
        switch step {
        case .watches: accessWatchesDetail
        case .agentApp: AccessAgentAppCopy.intro
        case .directData, .directChoice:
            String(localized: "Direct allows the agent to read allowed original records directly without Answer’s privacy review.")
        default: nil
        }
    }

    static let sameAsAnswer = String(localized: "Use same sources and filters as Answer")
}

/// What stops a step from being left, under the controls that fix it.
struct AccessProblemText: View {
    let text: String?
    /// The space above the text, for a host that already spaces its rows.
    var top: CGFloat = 12

    var body: some View {
        if let text { Text(text).accessText(.rowSecondary, color: Theme.danger).padding(.top, top) }
    }
}

/// Which of Answer, Direct and Notes the level allows.
struct AccessPermissionsStep: View {
    @Binding var decisions: AccessDraftDecisions

    var body: some View {
        VStack(alignment: .leading, spacing: AccessUI.cardGap) {
            permission(
                "answer",
                detail: String(localized: "Ask questions to the Omnesis agent using allowed sources.") + " "
                    + String(localized: "A privacy policy can review every answer before it is released.")
            ).disabled(decisions.answerRequired)
            permission(
                "direct",
                detail: String(localized: "Search and read original matching records from allowed sources."),
                warning: String(localized: "Direct is not protected by a privacy policy.")
            )
            permission(
                "notes",
                detail: String(localized: "Save notes with Tell Omnesis. The agent’s name is recorded with each note.") + " "
                    + String(localized: "This does not grant access to read existing notes.")
            )
        }
        if decisions.answerRequired {
            Text(String(localized: "Answer is required by this integration."))
                .accessText(.rowSecondary, color: AccessUI.secondary)
                .padding(.top, 12)
        }
        AccessProblemText(text: decisions.problem(.permissions))
    }

    private func permission(_ capability: String, detail: String, warning: String? = nil) -> some View {
        let held = decisions.holds(capability)
        return Button { decisions.setHeld(capability, !held) } label: {
            AccessOptionCard(
                title: accessCapabilityName(capability),
                detail: detail,
                warning: warning,
                selected: held,
                control: .checkbox
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("access-permission-\(capability)")
    }
}

/// The source accounts one capability reads: a searchable list of accounts, each with what it shares and the way into its filter.
@available(iOS 17.0, *)
struct AccessSourcesStep: View {
    @Binding var decisions: AccessDraftDecisions
    let capability: String
    let editFilter: (AccessSourceInstance) -> Void
    @State private var query = ""

    private var step: AccessFlowStep {
        capability == "answer" ? .answerData : .directData
    }

    var body: some View {
        let all = decisions.sources(capability)
        let visible = accessSourcesMatching(all, query: query)
        if all.isEmpty {
            Text(accessNoConnectedAccountsMessage).accessText(.rowSecondary, color: AccessUI.secondary)
        } else {
            AccessSearchField(prompt: String(localized: "Search sources"), text: $query).padding(.bottom, 16)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 20) {
                    Text(decisions.allowedCountLabel(capability)).accessText(.rowSecondary, color: AccessUI.secondary).monospacedDigit()
                    Spacer(minLength: 0)
                    bulkButton(String(localized: "Allow all"), allowed: true, visible: visible)
                    bulkButton(String(localized: "Block all"), allowed: false, visible: visible)
                }
                .padding(.bottom, 12)
                AccessDivider()
                ForEach(Array(visible.enumerated()), id: \.element.id) { index, source in
                    row(source, last: index == visible.count - 1)
                }
            }
            if visible.isEmpty {
                Text(String(localized: "No sources match this search."))
                    .accessText(.rowSecondary, color: AccessUI.secondary)
                    .padding(.top, 12)
            }
        }
        AccessProblemText(text: decisions.problem(step))
    }

    private func bulkButton(_ title: String, allowed: Bool, visible: [AccessSourceInstance]) -> some View {
        let next = decisions.selection(settingAllowed: allowed, for: visible, capability: capability)
        return Button { if let next { decisions.setSourceSelection(next, capability: capability) } } label: {
            Text(title)
                .accessText(.label, color: next == nil ? AccessUI.muted : Theme.accent)
                .padding(.vertical, 12)
                .contentShape(.rect)
                .padding(.vertical, -12)
        }
        .buttonStyle(.plain)
        .disabled(next == nil)
    }

    private func row(_ source: AccessSourceInstance, last: Bool) -> some View {
        let next = decisions.selection(toggling: source, capability: capability)
        return AccessAccountRow(
            source: source,
            selected: decisions.isAllowed(source.id, capability: capability),
            status: decisions.status(source, capability: capability),
            last: last,
            toggle: { if let next { decisions.setSourceSelection(next, capability: capability) } },
            trailing: {
                if decisions.filterEntryVisible(source, capability: capability) {
                    let account = accessAccountLineText(source)
                    AccessChangeButton(label: String(localized: "Change \(capability) filter for \(account)")) { editFilter(source) }
                }
            }
        )
        .accessibilityIdentifier("access-source-\(source.id)")
    }
}

/// Direct's sources on a level being edited. Beside Answer, the screen first asks whether Direct follows Answer, as a
/// new level's own step asks it, and lists Direct's own accounts under that choice while it has its own. Switching
/// only changes the draft, so Cancel undoes it. A level without Answer, or a new level that asked on its own step,
/// shows Direct's list alone.
@available(iOS 17.0, *)
struct AccessDirectDataStep: View {
    @Binding var decisions: AccessDraftDecisions
    /// Whether this screen asks if Direct follows Answer; a flow that asks that on its own screen passes false.
    let offersLink: Bool
    let editFilter: (AccessSourceInstance) -> Void

    var body: some View {
        if offersLink, decisions.holds("answer") {
            AccessDirectChoiceStep(decisions: $decisions)
            if !decisions.directSameAsAnswer {
                Color.clear.frame(height: AccessUI.sectionGap)
                AccessSourcesStep(decisions: $decisions, capability: "direct", editFilter: editFilter)
            }
        } else {
            AccessSourcesStep(decisions: $decisions, capability: "direct", editFilter: editFilter)
        }
    }
}

/// The controls of one decision of an access level, below its question. The level editor and the approval of a new
/// level both draw every decision through this, so a decision looks and behaves the same in both. The level page,
/// the name and the review are drawn by each flow.
@available(iOS 17.0, *)
struct AccessDecisionControls: View {
    @Binding var decisions: AccessDraftDecisions
    let step: AccessFlowStep
    /// Whether the level is saved: its Direct data then asks whether Direct follows Answer, which a new level asks on
    /// its own step.
    let isEditing: Bool
    var changeAccess: (AccessFlowStep) -> Void = { _ in }
    /// Opens one account's filter for a capability ("answer" or "direct").
    let editFilter: (AccessSourceInstance, String) -> Void
    let readPolicy: (AccessPolicyFamilySummary) -> Void

    var body: some View {
        switch step {
        case .permissions: AccessPermissionsStep(decisions: $decisions)
        case .answerData: AccessSourcesStep(decisions: $decisions, capability: "answer") { editFilter($0, "answer") }
        case .directData: AccessDirectDataStep(decisions: $decisions, offersLink: isEditing) { editFilter($0, "direct") }
        case .directChoice: AccessDirectChoiceStep(decisions: $decisions)
        case .future: AccessNewSourcesStep(decisions: $decisions)
        case .release: AccessReleaseStep(decisions: $decisions, readPolicy: readPolicy)
        case .watches: AccessWatchesChoice(decisions: $decisions, changeAccess: changeAccess)
        case .agentApp: AccessAgentAppChoice(decisions: $decisions)
        case .overview, .name, .review: EmptyView()
        }
    }
}

/// Whether Direct reads what Answer reads. Answer's accounts are listed while it does.
@available(iOS 17.0, *)
struct AccessDirectChoiceStep: View {
    @Binding var decisions: AccessDraftDecisions

    var body: some View {
        VStack(spacing: AccessUI.cardGap) {
            Button { decisions.setDirectSameAsAnswer(true) } label: {
                AccessOptionCard(title: AccessStepCopy.sameAsAnswer, selected: decisions.directSameAsAnswer)
            }
            .buttonStyle(.plain)
            .disabled(!decisions.canUseAnswerSourcesForDirect)
            Button { decisions.setDirectSameAsAnswer(false) } label: {
                AccessOptionCard(title: String(localized: "Choose different sources"), selected: !decisions.directSameAsAnswer)
            }.buttonStyle(.plain)
        }
        if decisions.directSameAsAnswer {
            let shared = decisions.sources("answer").filter { decisions.isAllowed($0.id, capability: "answer") }
            Color.clear.frame(height: AccessUI.headerGap - AccessUI.rowPadding)
            ForEach(Array(shared.enumerated()), id: \.element.id) { index, source in
                AccessAccountRow(source: source, status: decisions.status(source, capability: "answer"), last: index == shared.count - 1)
            }
            if shared.isEmpty { Text(String(localized: "No accounts selected.")).accessText(.rowSecondary, color: AccessUI.secondary) }
        }
    }
}

/// What happens to a source connected later, asked once per list of sources.
struct AccessNewSourcesStep: View {
    @Binding var decisions: AccessDraftDecisions

    var body: some View {
        let capabilities = decisions.newSourceCapabilities
        ForEach(Array(capabilities.enumerated()), id: \.element) { index, capability in
            AccessSectionHeading(decisions.newSourcesHeading(capability), first: index == 0)
            VStack(spacing: AccessUI.cardGap) {
                choice(
                    false,
                    capability,
                    title: String(localized: "Keep new sources blocked"),
                    detail: String(localized: "I will allow each new source when I am ready.")
                )
                choice(
                    true,
                    capability,
                    title: String(localized: "Allow new sources automatically"),
                    detail: String(localized: "New sources will be included without another approval.")
                )
            }
        }
    }

    private func choice(_ allowed: Bool, _ capability: String, title: String, detail: String) -> some View {
        let chosen = decisions.allowsNewSources(capability) == allowed
        let next = decisions.selection(allowingNewSources: allowed, capability: capability)
        return Button { if let next { decisions.setSourceSelection(next, capability: capability) } } label: {
            AccessOptionCard(title: title, detail: detail, selected: chosen)
        }
        .buttonStyle(.plain)
        .disabled(!chosen && next == nil)
    }
}

/// How answers leave: through a privacy policy the owner picks, or without review.
struct AccessReleaseStep: View {
    @Binding var decisions: AccessDraftDecisions
    /// Opens the full text of a policy, so it can be read before answers are released through it.
    let readPolicy: (AccessPolicyFamilySummary) -> Void

    private var reviewedFamily: String? {
        if case .reviewed(let family) = decisions.release { return family }
        return nil
    }

    var body: some View {
        let overview = decisions.overview
        VStack(alignment: .leading, spacing: AccessUI.cardGap) {
            Button {
                if reviewedFamily == nil { decisions.setRelease(.reviewed(policyFamilyId: overview.startingPolicyFamilyId)) }
            } label: {
                AccessOptionCard(
                    title: String(localized: "Review answers with a privacy policy"),
                    detail: String(localized: "The selected privacy policy reviews each answer before it is released."),
                    selected: reviewedFamily != nil
                )
            }.buttonStyle(.plain)
            if let family = reviewedFamily {
                let chosen = overview.policyFamilies.first { $0.id == family }
                Menu {
                    ForEach(overview.policyFamilies) { policy in
                        Button(policy.name) { decisions.setRelease(.reviewed(policyFamilyId: policy.id)) }
                    }
                } label: {
                    HStack(spacing: 12) {
                        Text(chosen?.name ?? String(localized: "Choose a policy")).accessText(.rowTitle).fontWeight(.regular)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(AccessUI.secondary)
                            .accessibilityHidden(true)
                    }
                    .modifier(AccessFieldBox())
                    .contentShape(.rect)
                }
                .accessibilityLabel(String(localized: "access.release.policyMenu", defaultValue: "Privacy policy"))
                .accessibilityValue(chosen?.name ?? "")
                if let chosen {
                    Button { readPolicy(chosen) } label: {
                        Text(String(localized: "Read this policy")).accessText(.label, color: Theme.accent).frame(minHeight: 32)
                    }
                    .buttonStyle(.plain)
                }
            }
            Button { decisions.setRelease(.unreviewed) } label: {
                AccessOptionCard(
                    title: String(localized: "Release without privacy review"),
                    detail: String(
                        localized: "The agent can only see data from allowed records, but no privacy reviewer checks the answer."
                    ),
                    selected: decisions.release == .unreviewed
                )
            }.buttonStyle(.plain)
        }
        AccessProblemText(text: decisions.problem(.release))
    }
}

/// Choosing a watch permission never broadens Answer's data access.
struct AccessWatchesChoice: View {
    @Binding var decisions: AccessDraftDecisions
    let changeAccess: (AccessFlowStep) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: AccessUI.cardGap) {
            ForEach(accessWatchApprovalOptions, id: \.value) { option in
                let blocked = option.value != .off && !decisions.answerReadsEverySource
                Button { decisions.setWatches(option.value) } label: {
                    AccessOptionCard(title: option.title, detail: option.detail, selected: decisions.watches == option.value)
                }
                .buttonStyle(.plain)
                .disabled(blocked)
                .accessibilityIdentifier("access-answer-watches-\(option.value.rawValue)")
            }
            if !decisions.answerReadsEverySource {
                Text(accessWatchesNeedAnswerMessage)
                    .accessText(.rowSecondary, color: decisions.watches == .off ? AccessUI.secondary : Theme.danger)
                    .fixedSize(horizontal: false, vertical: true)
                let step = decisions.watchSourceStep
                Button { changeAccess(step) } label: {
                    Text(step == .future ? String(localized: "Review new sources") : String(localized: "Change Answer’s sources"))
                        .accessText(.button, color: Theme.accent)
                        .frame(minHeight: 44)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// Where in the agent's own app Answer's connections may ask for an approval, and what they show there. Choosing
/// never changes what Answer reads.
struct AccessAgentAppChoice: View {
    @Binding var decisions: AccessDraftDecisions

    var body: some View {
        VStack(alignment: .leading, spacing: AccessUI.cardGap) {
            AccessSwitchCard(title: AccessAgentAppCopy.cards, detail: AccessAgentAppCopy.cardsDetail, isOn: setting(\.cards))
                .accessibilityIdentifier("access-agent-app-cards")
            AccessSwitchCard(title: AccessAgentAppCopy.terminal, detail: AccessAgentAppCopy.terminalDetail, isOn: setting(\.terminal))
                .accessibilityIdentifier("access-agent-app-terminal")
        }
        if decisions.agentAppApprovals.asksInAgentApp {
            AccessSectionHeading(AccessAgentAppCopy.show)
            VStack(alignment: .leading, spacing: AccessUI.cardGap) {
                ForEach(AccessAgentAppApprovals.Show.allCases, id: \.self) { show in
                    Button { setting(\.show).wrappedValue = show } label: {
                        AccessOptionCard(
                            title: AccessAgentAppCopy.showTitle(show),
                            selected: decisions.agentAppApprovals.show == show
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("access-agent-app-show-\(show.rawValue)")
                }
            }
        }
    }

    private func setting<Value>(_ field: WritableKeyPath<AccessAgentAppApprovals, Value>) -> Binding<Value> {
        Binding(
            get: { decisions.agentAppApprovals[keyPath: field] },
            set: { value in
                var approvals = decisions.agentAppApprovals
                approvals[keyPath: field] = value
                decisions.setAgentAppApprovals(approvals)
            }
        )
    }
}

/// The level's decisions as rows: each with its value and, where the host lets it change, the way into it.
@available(iOS 17.0, *)
struct AccessDecisionRows: View {
    let lines: [AccessDecisionLine]
    var change: ((AccessFlowStep) -> Void)?

    var body: some View {
        ForEach(Array(lines.enumerated()), id: \.element.id) { index, line in
            AccessRow(last: index == lines.count - 1) {
                HStack(alignment: .center, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(line.title).accessText(.rowTitle)
                        if !line.value.isEmpty {
                            Text(line.value)
                                .accessText(.rowSecondary, color: AccessUI.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let holdings = line.holdings { AccessCapabilityPills(holdings: holdings).padding(.top, 4) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let change, !line.fixed {
                        AccessChangeButton(label: String(localized: "Change \(line.title)")) { change(line.step) }
                    }
                }
            }
        }
    }
}

/// The account whose filter is open, and the capability it filters.
struct AccessFilterRoute: Identifiable {
    let source: AccessSourceInstance
    let capability: String

    var id: String {
        capability + ":" + source.id
    }
}

@available(iOS 17.0, *)
extension View {
    /// Presents the filter editor for one account of the decisions, and writes the filter it applies back to them.
    /// `labels` keeps the names the editor resolved, keyed by capability and account.
    func accessFilterEditor(
        _ route: Binding<AccessFilterRoute?>,
        decisions: Binding<AccessDraftDecisions>,
        labels: Binding<[String: [ScopeItemHint]]>,
        client: AccessClient?
    )
        -> some View {
        sheet(item: route) { route in
            NavigationStack {
                SourceFilterEditorView(
                    source: route.source,
                    levelId: decisions.wrappedValue.levelId,
                    capability: route.capability,
                    initialPolicy: decisions.wrappedValue.policy(route.source.id, capability: route.capability),
                    authoringEnabled: decisions.wrappedValue.authoringEnabled,
                    client: client,
                    displayHints: labels.wrappedValue[route.id] ?? [],
                    hintsChanged: { labels.wrappedValue[route.id] = mergingScopeLabelHints(labels.wrappedValue[route.id] ?? [], $0) },
                    changed: { decisions.wrappedValue.setPolicy($0, sourceId: route.source.id, capability: route.capability) }
                )
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct AccessDecisionStepsPreview: View {
    @State var decisions = AccessDraftDecisions(
        draft: AccessLevelDraft(level: PreviewMocks.accessCanonicalOverview.levels[0], overview: PreviewMocks.accessCanonicalOverview),
        overview: PreviewMocks.accessCanonicalOverview,
        original: AccessLevelDraft(level: PreviewMocks.accessCanonicalOverview.levels[0], overview: PreviewMocks.accessCanonicalOverview)
    )
    let step: AccessFlowStep
    var change: (inout AccessLevelDraft) -> Void = { _ in }

    var body: some View {
        AccessScroll {
            AccessHeader(title: AccessStepCopy.title(step), subtitle: AccessStepCopy.subtitle(step))
            if step == .overview {
                AccessDecisionRows(lines: decisions.decisionLines) { _ in }
            } else {
                AccessDecisionControls(decisions: $decisions, step: step, isEditing: true, editFilter: { _, _ in }, readPolicy: { _ in })
            }
        }
        .background(Theme.bgPrimary)
        .environment(AppStore.preview())
        .onAppear { change(&decisions.draft) }
    }
}

@available(iOS 17.0, *)
#Preview("Permissions") { AccessDecisionStepsPreview(step: .permissions) }

@available(iOS 17.0, *)
#Preview("Sources") { AccessDecisionStepsPreview(step: .answerData) }

@available(iOS 17.0, *)
#Preview("Direct choice") { AccessDecisionStepsPreview(step: .directChoice) }

@available(iOS 17.0, *)
#Preview("Direct data") { AccessDecisionStepsPreview(step: .directData) }

@available(iOS 17.0, *)
#Preview("New sources") { AccessDecisionStepsPreview(step: .future) }

@available(iOS 17.0, *)
#Preview("Release") { AccessDecisionStepsPreview(step: .release) }

@available(iOS 17.0, *)
#Preview("Approve from the agent's app") { AccessDecisionStepsPreview(step: .agentApp) }

@available(iOS 17.0, *)
#Preview("Approve from the agent's app — off") {
    AccessDecisionStepsPreview(step: .agentApp, change: PreviewMocks.accessAgentAppOff)
}

@available(iOS 17.0, *)
#Preview("Approve from the agent's app — both, with a link") {
    AccessDecisionStepsPreview(step: .agentApp, change: PreviewMocks.accessAgentAppLink)
}

@available(iOS 17.0, *)
#Preview("Decision rows") { AccessDecisionStepsPreview(step: .overview) }
#endif
#endif
