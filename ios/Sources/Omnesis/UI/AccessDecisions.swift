// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One decision as a list names it: its title, its value in a line or two, and the step that changes it.
struct AccessDecisionLine: Identifiable, Equatable {
    var title: String
    var value: String
    var step: AccessFlowStep = .overview
    /// The capabilities to show as pills under the value; a line with no value shows only the pills.
    var holdings: AccessCapabilityHoldings?
    /// A line that only reports, with no Change: the decisions of an existing level an approval connects to.
    var fixed = false

    var id: String {
        title
    }
}

/// The names the decisions of a level go by, on its page and in its reviews.
enum AccessDecisionTitle {
    static let name = String(localized: "Name")
    static let permissions = String(localized: "Permissions")
    static let answerData = String(localized: "Answer data")
    static let directData = String(localized: "Direct data")
    static let newSources = String(localized: "New sources")
    static let release = String(localized: "Answer release")
    static let watches = String(localized: "Watches")
    static let elicitation = String(localized: "Approvals in the agent's app")
}

/// What a decision reads as when the level does not hold the capability it belongs to.
let accessNotGrantedText = String(localized: "Not granted")

/// What stops the release decision: no privacy policy chosen, and no explicit choice to release without one.
let accessReleaseProblem = String(localized: "Choose a privacy policy for Answer, or explicitly choose unreviewed release.")

/// What a source list says when there is no account to list.
let accessNoConnectedAccountsMessage = String(
    localized: "No connected accounts are available. Connect a source before granting data access."
)

/// What a source account shares under one capability, as the pill under the account says it.
struct AccessAccountStatus: Equatable {
    enum Kind: Equatable { case all, only, except, notShared }

    var kind: Kind
    var text: String

    init(kind: Kind, text: String) {
        self.kind = kind
        self.text = text
    }

    init(allowed: Bool, policy: ScopePolicy?) {
        guard allowed else {
            self.kind = .notShared
            self.text = String(localized: "Not shared")
            return
        }
        text = accessBoundaryStatus(policy)
        kind = policy.map(Self.kind(of:)) ?? .all
    }

    /// What a pill calls a filter this editor cannot express.
    static let savedFilter = String(localized: "Saved filter")

    /// How a filter's pill is toned: by whether it shares or hides what it matches, or neutrally for a filter this
    /// editor cannot express.
    static func kind(of policy: ScopePolicy) -> Kind {
        guard policy.editable else { return .all }
        return policy.rules[0].action == "share" ? .only : .except
    }
}

/// A filter as one pill names it: "Share matching content", "Hide matching content", or "Saved filter" for a filter
/// this editor cannot express.
func accessFilterModeStatus(_ policy: ScopePolicy) -> AccessAccountStatus {
    switch AccessAccountStatus.kind(of: policy) {
    case .only: AccessAccountStatus(kind: .only, text: accessShareMatchingText)
    case .except: AccessAccountStatus(kind: .except, text: accessHideMatchingText)
    case .all, .notShared: AccessAccountStatus(kind: .all, text: AccessAccountStatus.savedFilter)
    }
}

/// The decisions an access level is made of, as the decision screens read and change them: a draft of the level over
/// the gateway's overview. The level editor and the approval of a new level both show their screens through it.
struct AccessDraftDecisions {
    var draft: AccessLevelDraft
    let overview: AccessOverview
    /// The level as it was saved or opened, which decides which accounts a changed list may still name.
    let original: AccessLevelDraft
    /// Whether Answer cannot be switched off, because the agent asking needs it.
    var answerRequired = false

    /// The level a new filter names as its audience.
    var levelId: String {
        draft.id
    }

    func holds(_ capability: String) -> Bool {
        draft.rule(capability) != nil
    }

    mutating func setHeld(_ capability: String, _ held: Bool) {
        guard held || capability != "answer" || !answerRequired else { return }
        draft.setEnabled(capability, held, overview: overview)
    }

    /// Whether Direct reads Answer's sources and filters rather than its own. Read only while both are held.
    var directSameAsAnswer: Bool {
        draft.directSameAsAnswer
    }

    var canUseAnswerSourcesForDirect: Bool {
        draft.canCopyAnswer(authoringEnabled: overview.sourceFilters?.enabled)
    }

    mutating func setDirectSameAsAnswer(_ same: Bool) {
        draft.setDirectSameAsAnswer(same, authoringEnabled: overview.sourceFilters?.enabled)
    }

    private func rule(_ capability: String) -> AccessGrantRule? {
        draft.serializedRules.first { $0.capability == capability }
    }

    /// The source accounts a capability reads, or nil when the capability is not held.
    func sourceSelection(_ capability: String) -> AccessSourceSelectionState? {
        rule(capability).map { AccessSourceSelectionState(boundary: $0.boundary, knownSourceIds: overview.availableSourceIds) }
    }

    func canSetSourceSelection(_ selection: AccessSourceSelectionState, capability: String) -> Bool {
        draft.canSetBoundary(
            selection.boundary(knownSourceIds: overview.availableSourceIds),
            capability: capability,
            authoringEnabled: overview.sourceFilters?.enabled
        )
    }

    mutating func setSourceSelection(_ selection: AccessSourceSelectionState, capability: String) {
        draft.setBoundary(
            selection.boundary(knownSourceIds: overview.availableSourceIds),
            capability: capability,
            authoringEnabled: overview.sourceFilters?.enabled
        )
    }

    func policies(_ capability: String) -> [ScopePolicy] {
        rule(capability)?.scopePolicies ?? []
    }

    mutating func setPolicy(_ policy: ScopePolicy?, sourceId: String, capability: String) {
        draft.setPolicy(policy, sourceId: sourceId, capability: capability)
    }

    var release: AccessAnswerRelease? {
        draft.rule("answer")?.release
    }

    mutating func setRelease(_ release: AccessAnswerRelease) {
        if let rule = draft.rule("answer") { draft.setRule(rule.replacing(release: release)) }
    }

    /// What stops a step from being left as it stands, or nil. The level's name is checked where it is typed.
    func problem(_ step: AccessFlowStep) -> String? {
        switch step {
        case .permissions: draft.rules.isEmpty ? accessNoCapabilityMessage : nil
        case .answerData: draft.sourceProblem("answer", overview: overview, original: original)
        case .directData: draft.sourceProblem("direct", overview: overview, original: original)
        case .release: draft.releaseIsValid(overview: overview) ? nil : accessReleaseProblem
        case .watches: watchesProblem
        case .overview, .name, .directChoice, .future, .elicitation, .review: nil
        }
    }

    /// What stops either source list from being sent, or nil.
    var sourcesProblem: String? {
        problem(.answerData) ?? problem(.directData)
    }

    /// What stops the level's rules from being sent as they stand, or nil.
    var blockingProblem: String? {
        problem(.permissions) ?? sourcesProblem ?? problem(.release) ?? problem(.watches)
    }

    /// Whether the level carries source filters on a gateway that does not offer writing them.
    var filtersNeedAuthoring: Bool {
        !authoringEnabled && draft.serializedRules.contains { !$0.scopePolicies.isEmpty }
    }

    /// The rules a new level is sent with, or nil while a decision still has a problem or the level carries filters
    /// the gateway would not take.
    var sendableRules: [AccessGrantRule]? {
        blockingProblem == nil && !filtersNeedAuthoring ? draft.serializedRules : nil
    }
}

extension AccessDraftDecisions {
    /// Who approves the watches Answer's connections keep; `.off` when they keep none or Answer is not held.
    var watches: AccessWatchApproval {
        if case .answer(_, _, let watches, _, _, _) = draft.rule("answer") { return watches }
        return .off
    }

    mutating func setWatches(_ watches: AccessWatchApproval) {
        if let rule = draft.rule("answer") { draft.setRule(rule.replacing(watches: watches)) }
    }

    /// How Answer's connections may ask for an approval inside the agent's own client; `.form`, the default, when the
    /// level names none or Answer is not held.
    var mcpElicitation: AccessMcpElicitation {
        draft.rule("answer")?.mcpElicitation ?? .form
    }

    /// Records the choice on Answer, so the level sends it, `.form` included.
    mutating func setMcpElicitation(_ mode: AccessMcpElicitation) {
        if let rule = draft.rule("answer") { draft.setRule(rule.replacing(mcpElicitation: mode)) }
    }

    /// Whether Answer reads every source without a filter, which keeping watches needs: a watch's agent learns what
    /// it saw only by asking Answer, so Answer must reach everything the watch reads.
    var answerReadsEverySource: Bool {
        guard let answer = rule("answer") else { return false }
        let boundary = answer.boundary
        let everySource = boundary.mode == .all || (boundary.mode == .denylist && boundary.sourceIds.isEmpty)
        return everySource && answer.scopePolicies.isEmpty
    }

    /// Point to the decision that prevents watches, without ever changing source access for the owner.
    var watchSourceStep: AccessFlowStep {
        guard let selection = sourceSelection("answer"), !selection.allowsFutureSources,
              overview.availableSourceIds.isSubset(of: selection.allowedSourceIds), policies("answer").isEmpty else { return .answerData }
        return .future
    }

    /// Why the level cannot keep the watches it holds, or nil.
    var watchesProblem: String? {
        watches != .off && !answerReadsEverySource ? accessWatchesNeedAnswerMessage : nil
    }
}

extension AccessDraftDecisions {
    var authoringEnabled: Bool {
        overview.sourceFilters?.enabled == true
    }

    /// Whether one source list stands for both reading capabilities.
    var directFollowsAnswer: Bool {
        holds("answer") && holds("direct") && directSameAsAnswer
    }

    /// Every account a capability's list shows: the connected ones, then any it still names that are no longer connected.
    func sources(_ capability: String) -> [AccessSourceInstance] {
        let known = Set(overview.sources.map(\.id))
        let boundary = sourceSelection(capability)?.boundary(knownSourceIds: overview.availableSourceIds)
        let referenced = Set((boundary?.sourceIds ?? []) + policies(capability).map(\.sourceId))
        return overview.sources + referenced.subtracting(known).sorted().map { accessDisconnectedSource($0, overview: overview) }
    }

    func isAllowed(_ sourceId: String, capability: String) -> Bool {
        sourceSelection(capability)?.allowedSourceIds.contains(sourceId) ?? false
    }

    func policy(_ sourceId: String, capability: String) -> ScopePolicy? {
        policies(capability).first { $0.sourceId == sourceId }
    }

    func status(_ source: AccessSourceInstance, capability: String) -> AccessAccountStatus {
        AccessAccountStatus(allowed: isAllowed(source.id, capability: capability), policy: policy(source.id, capability: capability))
    }

    func filterEntryVisible(_ source: AccessSourceInstance, capability: String) -> Bool {
        accessFilterEntryVisible(
            authoringEnabled: overview.sourceFilters?.enabled,
            sourceAllowed: isAllowed(source.id, capability: capability),
            hasDeclaration: source.filterable == true,
            hasSavedPolicy: policy(source.id, capability: capability) != nil
        )
    }

    /// The selection after ticking or clearing one account, or nil when the account cannot change.
    func selection(toggling source: AccessSourceInstance, capability: String) -> AccessSourceSelectionState? {
        guard var selection = sourceSelection(capability) else { return nil }
        let allowed = selection.allowedSourceIds.contains(source.id)
        guard source.available || allowed else { return nil }
        selection.setAllowed(!allowed, sourceId: source.id)
        return canSetSourceSelection(selection, capability: capability) ? selection : nil
    }

    /// The selection after sharing or blocking every listed account at once. Accounts not listed keep their
    /// decision, and an account that is no longer connected is never turned on.
    func selection(settingAllowed allowed: Bool, for listed: [AccessSourceInstance], capability: String) -> AccessSourceSelectionState? {
        guard var selection = sourceSelection(capability) else { return nil }
        for source in listed where selection.allowedSourceIds.contains(source.id) != allowed && (source.available || !allowed) {
            selection.setAllowed(allowed, sourceId: source.id)
        }
        return canSetSourceSelection(selection, capability: capability) ? selection : nil
    }

    /// "2 of 3 allowed": how many connected accounts a capability reads.
    func allowedCountLabel(_ capability: String) -> String {
        let available = overview.availableSourceIds
        let allowed = sourceSelection(capability)?.allowedSourceIds.intersection(available).count ?? 0
        return String(localized: "\(allowed) of \(available.count) allowed")
    }

    /// The capabilities that each decide what happens to a source connected later.
    var newSourceCapabilities: [String] {
        ["answer", "direct"].filter { holds($0) && !($0 == "direct" && directFollowsAnswer) }
    }

    func newSourcesHeading(_ capability: String) -> String {
        capability == "answer" && directFollowsAnswer ? String(localized: "Answer and Direct") : accessCapabilityName(capability)
    }

    func allowsNewSources(_ capability: String) -> Bool {
        sourceSelection(capability)?.allowsFutureSources ?? false
    }

    /// The selection after deciding whether new sources join a capability, or nil when that cannot change.
    func selection(allowingNewSources allowed: Bool, capability: String) -> AccessSourceSelectionState? {
        guard var selection = sourceSelection(capability) else { return nil }
        selection.setFutureSourcesAllowed(allowed, knownSourceIds: overview.availableSourceIds)
        return canSetSourceSelection(selection, capability: capability) ? selection : nil
    }

    /// Which of Answer, Direct and Notes the level allows, as the pill row shows it.
    var capabilityHoldings: AccessCapabilityHoldings {
        AccessCapabilityHoldings(answer: holds("answer"), direct: holds("direct"), notes: holds("notes"))
    }

    /// "3 accounts selected · 2 filtered": a data decision in one line.
    func dataSummary(_ capability: String) -> String {
        if capability == "direct", directFollowsAnswer { return String(localized: "Same sources and filters as Answer") }
        let selected = sources(capability).filter { isAllowed($0.id, capability: capability) }
        let filtered = selected.filter { policy($0.id, capability: capability) != nil }.count
        let accounts = selected.count == 1
            ? String(localized: "1 account selected")
            : String(localized: "\(selected.count) accounts selected")
        let detail = filtered == 1 ? String(localized: "1 filtered") : String(localized: "\(filtered) filtered")
        return accounts + (filtered > 0 ? " · " + detail : selected.isEmpty ? "" : " · " + String(localized: "all content"))
    }

    /// "Answer: Blocked" and "Direct: Blocked", one line per capability held. Direct that follows Answer gets
    /// new sources when Answer does.
    var newSourcesSummary: String {
        let capabilities = ["answer", "direct"].filter(holds)
        guard !capabilities.isEmpty else { return accessNotGrantedText }
        return capabilities.map { capability in
            let decider = capability == "direct" && directFollowsAnswer ? "answer" : capability
            let choice = allowsNewSources(decider) ? String(localized: "Automatic") : String(localized: "Blocked")
            return accessCapabilityName(capability) + ": " + choice
        }
        .joined(separator: "\n")
    }

    var releaseSummary: String {
        switch release {
        case .reviewed(let family):
            String(localized: "Privacy review") + " · "
                + (overview.policyFamilies.first { $0.id == family }?.name ?? String(localized: "Saved policy unavailable"))
        case .unreviewed: String(localized: "No privacy review")
        case nil: accessNotGrantedText
        }
    }

    /// Every decision the level holds after its name, in the order the flow asks them, then how approvals are offered
    /// in the agent's app, which the flow leaves at its default and only the level's page and review change.
    var decisionLines: [AccessDecisionLine] {
        // Direct is changed where the flow last asks about it: on its own list, or on the choice to follow Answer.
        let directStep = draft.creationSteps.last { $0 == .directChoice || $0 == .directData } ?? .directData
        let steps = draft.creationSteps + (holds("answer") ? [.elicitation] : [])
        return steps.compactMap { step -> AccessDecisionLine? in
            switch step {
            case .permissions:
                AccessDecisionLine(title: AccessDecisionTitle.permissions, value: "", step: step, holdings: capabilityHoldings)
            case .answerData: AccessDecisionLine(title: AccessDecisionTitle.answerData, value: dataSummary("answer"), step: step)
            case directStep: AccessDecisionLine(title: AccessDecisionTitle.directData, value: dataSummary("direct"), step: step)
            case .future: AccessDecisionLine(title: AccessDecisionTitle.newSources, value: newSourcesSummary, step: step)
            case .release: AccessDecisionLine(title: AccessDecisionTitle.release, value: releaseSummary, step: step)
            case .watches: AccessDecisionLine(title: AccessDecisionTitle.watches, value: accessWatchesReviewSummary(watches), step: step)
            case .elicitation:
                AccessDecisionLine(title: AccessDecisionTitle.elicitation, value: accessMcpElicitationSummary(mcpElicitation), step: step)
            default: nil
            }
        }
    }
}

/// A source's name and its account, for lists that put each on its own line.
/// An account that is no longer connected says so in place of its address.
func accessSourceNameParts(_ source: AccessSourceInstance) -> (source: String, account: String?) {
    let pieces = source.name.components(separatedBy: " · ")
    let name = pieces[0]
    guard source.available else { return (name, String(localized: "no longer connected")) }
    if pieces.count > 1 { return (name, pieces.dropFirst().joined(separator: " · ")) }
    let account = sourceAccountOf(source.id)
    return (name, account.isEmpty || name.localizedCaseInsensitiveContains(account) ? nil : account)
}

/// "Source · account" on one line.
func accessAccountLineText(_ source: AccessSourceInstance) -> String {
    let name = accessSourceNameParts(source)
    return [name.source, name.account].compactMap { $0 }.joined(separator: " · ")
}

/// An account a level still names that the gateway no longer lists, named after its source.
func accessDisconnectedSource(_ id: String, overview: AccessOverview) -> AccessSourceInstance {
    let type = sourceTypeOf(id)
    let sibling = overview.sources.first { sourceTypeOf($0.id) == type }.map { accessSourceNameParts($0).source }
    let fallback = type.replacingOccurrences(of: "-", with: " ")
    var source = AccessSourceInstance(id: id, name: sibling ?? fallback.prefix(1).uppercased() + fallback.dropFirst(), available: false)
    source.sourceType = type
    return source
}

/// An existing level's decisions as an approval's review lists them: its data, new sources and release, each
/// without Change. Its permissions are the pills on the level's own row.
func accessLevelSummaryLines(_ level: AccessLevelSummary, overview: AccessOverview) -> [AccessDecisionLine] {
    let draft = AccessLevelDraft(level: level, overview: overview)
    return AccessDraftDecisions(draft: draft, overview: overview, original: draft).decisionLines
        .filter { $0.title != AccessDecisionTitle.permissions }
        .map { line in
            var fixed = line
            fixed.fixed = true
            return fixed
        }
}

extension AccessConnectionChoice {
    /// An existing grant may be returned without a named level. Show its filters even then,
    /// including when Lab no longer permits authoring.
    func approvalLines(overview: AccessOverview) -> [AccessDecisionLine] {
        let level = reviewedLevel(overview: overview)
        var lines = level.map { accessLevelSummaryLines($0, overview: overview) } ?? []
        let rules = level?.rules ?? existingRules(overview: overview) ?? []
        for rule in rules where !rule.scopePolicies.isEmpty {
            let title = rule.capability == "answer" ? String(localized: "Answer filters") : String(localized: "Direct filters")
            let entries = rule.scopePolicies.map { policy in
                let source = overview.sources.first { $0.id == policy.sourceId }
                let name = source.map(accessAccountLineText) ?? policy.sourceId
                return name + " · " + accessBoundaryStatus(policy)
            }
            lines.append(AccessDecisionLine(title: title, value: entries.joined(separator: "\n"), fixed: true))
        }
        return lines
    }
}
