// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Native MCP authorization. No request detail appears until the paired
/// owner submits the short code displayed by the initiating client, or opens
/// a request the gateway's overview already lists as waiting.
@available(iOS 17.0, *)
struct AccessAuthorizationSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var code = ""
    @State private var request: AccessAuthorizationRequest?
    /// The principal a gateway without connection proposals would reconnect
    /// the client to; only that gateway's flow reads it.
    @State private var reconnect: AccessReconnectProposal?
    /// The Connection step's choices; nil when the gateway offers no
    /// Connection step.
    @State private var choice: AccessConnectionChoice?
    /// The new access level this approval draws, over the overview read with the request; nil until a request is open.
    @State private var level: AccessDraftDecisions?
    @State private var loading = false
    @State private var lookupError: Error?
    @State private var actionError: Error?
    @State private var actionChoiceRefresh = AccessAuthorizationChoiceRefresh.notAttempted
    @State private var deciding = false
    @State private var generation = 0
    @State private var filter: AccessFilterRoute?
    @State private var scopeLabels: [String: [ScopeItemHint]] = [:]
    /// The screen the wizard is on: `.name` is the Connection step, the rest are the level editor's.
    @State private var step = AccessFlowStep.permissions
    @State private var policyText: AccessPolicyTextRoute?
    @State private var outcome: AccessAuthorizationOutcome?
    /// The approved agent on its way to being connected.
    @State private var signIn: AccessSignInFollower?
    /// The waiting request this sheet was opened for, when it was opened from
    /// the overview rather than from a code. Cleared when that request can no
    /// longer be read, so the sheet falls back to asking for a code.
    @State private var requestId: String?

    private let initialLookup: AccessAuthorizationLookupKey?
    private var hostsNavigation = true

    init(initialCode: String? = nil, automaticallyLookup: Bool = true) {
        initialLookup = automaticallyLookup ? initialCode.map { AccessAuthorizationLookupKey.code($0) } : nil
        _code = State(initialValue: initialCode ?? "")
        _loading = State(initialValue: initialCode != nil && !automaticallyLookup)
    }

    /// Open straight onto a request the overview lists as waiting.
    init(requestId: String) {
        initialLookup = .id(requestId)
        _requestId = State(initialValue: requestId)
        _loading = State(initialValue: true)
    }

    #if DEBUG
    /// `hostsNavigation: false` draws the sheet's content without its navigation stack, for a render
    /// taller than a screen: a navigation stack never lays its content out taller than the display.
    init(
        previewRequest: AccessAuthorizationRequest,
        overview: AccessOverview,
        mode: AccessAuthorizationPreviewMode,
        hostsNavigation: Bool = true
    ) {
        initialLookup = nil
        self.hostsNavigation = hostsNavigation
        _request = State(initialValue: previewRequest)
        let state = AccessAuthorizationPreviewState(request: previewRequest, overview: overview, mode: mode)
        _choice = State(initialValue: state.choice)
        _level = State(initialValue: state.level)
        _step = State(initialValue: state.step)
        _actionError = State(initialValue: state.actionError)
        _actionChoiceRefresh = State(initialValue: state.actionChoiceRefresh)
        _outcome = State(initialValue: state.outcome)
        _signIn = State(initialValue: mode == .success ? AccessSignInFollower(AccessApprovedAgent(before: overview)) : nil)
    }

    /// The code form as it stands once a lookup has failed: what a sheet
    /// opened from the home banner shows when its request cannot be read.
    init(previewLookupError: Error) {
        initialLookup = nil
        _lookupError = State(initialValue: previewLookupError)
    }

    #endif

    var body: some View {
        Group {
            if hostsNavigation { NavigationStack { content } } else { content }
        }
        .omnesisColorScheme()
        .onDisappear { generation += 1 }
        .task {
            guard initialLookup != nil else { return }
            await lookup()
        }
    }

    private var content: some View {
        Group {
            if let outcome {
                AccessAuthorizationOutcomeContent(
                    outcome: outcome,
                    clientName: request?.clientName,
                    signIn: signIn?.progress ?? .unconfirmed,
                    onDone: { dismiss() }
                )
                .rereadsWhileShown(every: .seconds(3), enabled: signIn.map { !$0.settled } ?? false) {
                    let overview = try? await store.access?.overview()
                    guard !Task.isCancelled else { return }
                    signIn?.receive(overview)
                }
            } else if let request, let level {
                decisionView(request: request, level: level)
            } else {
                AccessAuthorizationCodeEntry(
                    code: $code,
                    loading: loading,
                    errorMessage: lookupError.map(accessAuthorizationLookupMessage),
                    onLookup: { Task { await lookup() } }
                )
            }
        }
        .navigationTitle(navigationTitle)
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $policyText) { route in
            PrivacyPolicyScreen(familyId: route.familyId, name: route.name)
        }
        .toolbar {
            // The decision screens bring their own bar; the code form uses the navigation bar's.
            if outcome == nil, request == nil || level == nil {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                        .tint(Theme.accent)
                        .disabled(deciding)
                }
            }
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
    }

    private var navigationTitle: String {
        if let outcome {
            return outcome == .approved ? String(localized: "Access granted") : String(localized: "Request denied")
        }
        return request == nil ? AccessConnectionCopy.connectAgent : AccessConnectionCopy.reviewAccess
    }

    private func decisionView(request: AccessAuthorizationRequest, level: AccessDraftDecisions) -> some View {
        let flow = accessAuthorizationFlow(choice: choice, draft: level.draft)
        let current = flow.contains(step) ? step : flow[0]
        let decisions = Binding(get: { self.level ?? level }, set: { self.level = $0 })
        return AccessFrame {
            AccessTopBar(title: navigationTitle) { AccessBarButton(String(localized: "Close")) { dismiss() }.disabled(deciding) }
        } content: {
            VStack(spacing: 0) {
                requestHeader(request: request, flow: flow, current: current)
                AccessScroll {
                    // A taken level name is explained under the field it is about.
                    if let actionError, !accessAuthorizationIsLevelNameTaken(actionError) {
                        AccessBanner(message: accessAuthorizationDecisionMessage(
                            errorCode: accessAuthorizationErrorCode(actionError),
                            choiceRefresh: actionChoiceRefresh
                        ))
                    }
                    if current == flow[0], let code = request.userCode { AccessAuthorizationCodeComparison(code: code) }
                    stepContent(current, request: request, decisions: decisions, flow: flow)
                }
                .id(current)
            }
        } footer: {
            AccessFooter { wizardActions(request: request, level: level, flow: flow, current: current) }
        }
        .onChange(of: choice?.levelName) {
            if let actionError, accessAuthorizationIsLevelNameTaken(actionError) {
                self.actionError = nil
            }
        }
        .accessFilterEditor($filter, decisions: decisions, labels: $scopeLabels, client: store.access)
    }

    /// Who is asking and how long the request stands, above the wizard itself.
    ///
    /// This is the sheet's own furniture: it does not scroll away with a step's
    /// questions, so the numbered steps below it read as the progress through
    /// the whole screen.
    private func requestHeader(request: AccessAuthorizationRequest, flow: [AccessFlowStep], current: AccessFlowStep) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                // The name is whatever the client called itself, so it is
                // labelled as self-reported rather than presented as an
                // identity Omnesis verified.
                Text(String(localized: "Client name, self-reported")).accessText(.pill, color: AccessUI.muted).fontWeight(.regular)
                Text(request.clientName).accessText(.cardTitle)
                // The deadline is the only part of the page that moves, so it
                // alone is redrawn every second.
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let nowMillis = Int64(context.date.timeIntervalSince1970 * 1000)
                    Text(accessAuthorizationDeadlineText(expiresAt: request.expiresAt, nowMillis: nowMillis))
                        .accessText(.caption, color: nowMillis >= request.expiresAt ? Theme.warning : AccessUI.secondary)
                        .fontWeight(.regular)
                }
            }
            AccessAuthorizationStepIndicator(
                steps: accessAuthorizationIndicatorSteps(flow),
                current: AccessAuthorizationStep(current),
                compact: dynamicTypeSize.isAccessibilitySize,
                // A finished step reopens at its first screen.
                onSelect: { target in if let first = flow.first(where: { AccessAuthorizationStep($0) == target }) { step = first } }
            )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, AccessUI.inset)
        .padding(.top, 4)
        .padding(.bottom, 4)
        .background(Theme.bgPrimary)
    }

    @ViewBuilder
    private func stepContent(
        _ current: AccessFlowStep,
        request: AccessAuthorizationRequest,
        decisions: Binding<AccessDraftDecisions>,
        flow: [AccessFlowStep]
    )
        -> some View {
        let overview = decisions.wrappedValue.overview
        switch current {
        case .name:
            if let chosen = choice {
                AccessAuthorizationConnectionStep(
                    // Reads fall back to the choice this step was drawn with,
                    // so a frame that still shows the step after the choice
                    // is cleared has something to read.
                    choice: Binding(get: { choice ?? chosen }, set: { choice = $0 }),
                    request: request,
                    overview: overview,
                    levelNameRefused: levelNameTaken
                )
            }
        case .review:
            filtersUnavailableBanner(decisions.wrappedValue)
            AccessAuthorizationReviewSection(
                connection: choice?.review(overview: overview) ?? .legacy(request: request, reconnect: reconnect),
                decisions: decisions.wrappedValue,
                holdings: accessCapabilityHoldings(rules: choice?.existingRules(overview: overview) ?? []),
                levelLines: choice?.approvalLines(overview: overview) ?? [],
                // A decision is changed on its own screen, when this approval asks it.
                change: { decision in if flow.contains(decision) { step = decision } }
            )
        case .permissions:
            AccessHeader(title: AccessStepCopy.title(.permissions))
            decisionControls(current, decisions: decisions)
        default:
            filtersUnavailableBanner(decisions.wrappedValue)
            AccessHeader(title: AccessStepCopy.title(current), subtitle: AccessStepCopy.subtitle(current))
            decisionControls(current, decisions: decisions)
        }
    }

    /// One decision of the new level, drawn as the level editor draws it.
    private func decisionControls(_ step: AccessFlowStep, decisions: Binding<AccessDraftDecisions>) -> some View {
        AccessDecisionControls(
            decisions: decisions,
            step: step,
            isEditing: false,
            changeAccess: { self.step = $0 },
            editFilter: { filter = .init(source: $0, capability: $1) },
            readPolicy: { policyText = .init(familyId: $0.id, name: $0.name) }
        )
    }

    /// Says that the level this approval draws cannot be created, on a gateway that does not offer writing the
    /// filters it carries.
    @ViewBuilder
    private func filtersUnavailableBanner(_ level: AccessDraftDecisions) -> some View {
        if choice == nil || choice?.path == .newLevel, level.filtersNeedAuthoring {
            AccessBanner(message: accessNewFilteredLevelUnavailableMessage)
        }
    }
}

/// The policy family this grant would be judged against, pushed read-only so
/// the owner can read the rules before agreeing to them.
struct AccessPolicyTextRoute: Hashable {
    let familyId: String
    let name: String?
}

let accessNewFilteredLevelUnavailableMessage =
    String(localized: "New access with filters is unavailable. Choose an existing level or change the allowed capabilities.")

@available(iOS 17.0, *)
extension AccessAuthorizationSheet {
    /// Whether the last approval was refused for its access level name. The
    /// refusal stands until that name is edited.
    private var levelNameTaken: Bool {
        actionError.map(accessAuthorizationIsLevelNameTaken) ?? false
    }

    private func wizardActions(
        request: AccessAuthorizationRequest,
        level: AccessDraftDecisions,
        flow: [AccessFlowStep],
        current: AccessFlowStep
    )
        -> some View {
        let index = flow.firstIndex(of: current) ?? 0
        let first = index == 0
        let last = index == flow.count - 1
        return HStack(spacing: 12) {
            Button {
                if first {
                    Task { await decide(request: request, level: level, approve: false) }
                } else {
                    step = flow[index - 1]
                }
            } label: {
                Text(first ? String(localized: "Deny") : String(localized: "Back"))
                    .accessText(.button, color: first ? Theme.danger : Theme.accent)
                    .padding(.horizontal, 24)
                    .frame(minHeight: AccessUI.buttonHeight)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(deciding)
            // Of the actions, only this one depends on the clock: it stops
            // accepting once the request has expired.
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Button(last ? String(localized: "Allow access") : String(localized: "Continue")) {
                    if last {
                        Task { await decide(request: request, level: level, approve: true) }
                    } else {
                        step = flow[index + 1]
                    }
                }
                .buttonStyle(AccessPrimaryButtonStyle())
                .disabled(
                    deciding || Int64(context.date.timeIntervalSince1970 * 1000) >= request.expiresAt
                        || !canContinue(current, request: request, level: level, flow: flow)
                )
            }
        }
    }

    private func canContinue(
        _ current: AccessFlowStep,
        request: AccessAuthorizationRequest,
        level: AccessDraftDecisions,
        flow: [AccessFlowStep]
    )
        -> Bool {
        switch current {
        case .name:
            return choice.map {
                $0.isComplete(request: request, overview: level.overview) && !$0.levelNameRefusalApplies(levelNameTaken)
            } ?? true
        case .review:
            return selection(request: request, level: level) != nil
        case .permissions:
            return level.problem(current) == nil
        default:
            guard level.problem(current) == nil else { return false }
            // The last question about data is not left for a review that could not be approved.
            return flow.last { $0 != .review } != current || selection(request: request, level: level) != nil
        }
    }

    /// What approval sends: the Connection step's choice, or the `connect`
    /// selection a gateway without connection proposals accepts.
    private func selection(request: AccessAuthorizationRequest, level: AccessDraftDecisions) -> AccessAuthorizationSelection? {
        guard let choice else { return accessConnectSelection(rules: level.sendableRules, request: request) }
        // A level name the gateway refused is not sent again unedited.
        guard !choice.levelNameRefusalApplies(levelNameTaken) else { return nil }
        return choice.selection(request: request, overview: level.overview, newLevelRules: level.sendableRules)
    }

    @MainActor
    private func lookup() async {
        guard let client = store.access else {
            lookupError = URLError(.userAuthenticationRequired)
            return
        }
        generation += 1
        let ownedGeneration = generation
        let key = lookupKey
        loading = true
        lookupError = nil
        defer { if generation == ownedGeneration { loading = false } }
        do {
            let envelope = try await fetch(client, key: key)
            let loadedRequest = envelope.request
            switch accessAuthorizationLookupDisposition(
                status: loadedRequest.status,
                expiresAt: loadedRequest.expiresAt,
                nowMillis: Int64(Date().timeIntervalSince1970 * 1000)
            ) {
            case .approved:
                guard generation == ownedGeneration else { return }
                request = loadedRequest
                outcome = .approved
                return
            case .denied:
                guard generation == ownedGeneration else { return }
                request = loadedRequest
                outcome = .denied
                return
            case .expired:
                throw AccessAuthorizationLocalError.expired
            case .alreadyDecided:
                throw AccessAuthorizationLocalError.alreadyDecided
            case .pending:
                break
            }
            // The overview contains client-independent authority choices, but
            // is intentionally fetched only after the code resolved.
            let loadedOverview = try await client.overview()
            let watches = await offerWatchGrants(client)
            guard generation == ownedGeneration else { return }
            request = loadedRequest
            openChoices(request: loadedRequest, overview: loadedOverview, lookup: envelope, watches: watches)
        } catch {
            guard generation == ownedGeneration else { return }
            lookupError = accessAuthorizationLookupFailure(error, key: key)
            // A request that cannot be read by id has nothing left to retry;
            // the sheet becomes the code form, with the failure explained.
            if case .id = key { requestId = nil }
        }
    }

    @MainActor
    private func decide(
        request: AccessAuthorizationRequest,
        level: AccessDraftDecisions,
        approve: Bool
    ) async {
        let nowMillis = Int64(Date().timeIntervalSince1970 * 1000)
        guard accessAuthorizationMayBeginDecision(
            deciding: deciding,
            expiresAt: request.expiresAt,
            nowMillis: nowMillis
        ) else {
            if !deciding { actionError = AccessAuthorizationLocalError.expired }
            return
        }
        guard let client = store.access else {
            actionError = URLError(.userAuthenticationRequired)
            return
        }
        let decision: AccessAuthorizationDecision
        if approve {
            guard let selection = selection(request: request, level: level) else {
                return
            }
            decision = .approve(selection)
        } else {
            decision = .deny
        }
        deciding = true
        actionError = nil
        actionChoiceRefresh = .notAttempted
        do {
            try await client.decide(approvalId: request.approvalId, decision: decision)
            deciding = false
            finish(approve: approve, decision: decision, overview: level.overview)
        } catch {
            let current = await lookupAgain(client: client, requestId: request.id)
            if let current, accessAuthorizationDecisionWasRecorded(status: current.request.status, approve: approve) {
                deciding = false
                finish(approve: approve, decision: decision, overview: level.overview)
                return
            }
            if accessAuthorizationIsTerminalError(error) {
                deciding = false
                actionError = error
                return
            }
            if accessAuthorizationIsStaleSelectionError(error) {
                await reloadChoices(client: client, request: request, lookup: current)
            }
            if let next = accessAuthorizationRefusalStep(
                error: error,
                hasChoice: choice != nil,
                refreshed: actionChoiceRefresh == .refreshed
            ) {
                step = next
            }
            actionError = error
            deciding = false
        }
    }

    private func finish(approve: Bool, decision: AccessAuthorizationDecision, overview: AccessOverview) {
        if approve {
            var replaced: String?
            if case .approve(.replaceConnection(let id, _)) = decision { replaced = id }
            signIn = AccessSignInFollower(AccessApprovedAgent(before: overview, connectionId: replaced))
        }
        outcome = approve ? .approved : .denied
    }

    private var normalizedCode: String {
        code.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    /// A sheet opened for a listed request keeps reading it by id; every
    /// other sheet reads whatever the code names now.
    private var lookupKey: AccessAuthorizationLookupKey {
        requestId.map { AccessAuthorizationLookupKey.id($0) } ?? .code(normalizedCode)
    }

    /// One envelope whichever way the sheet was opened. Failures are thrown
    /// as the client raised them; `lookup()` reads them by key.
    private func fetch(
        _ client: AccessClient,
        key: AccessAuthorizationLookupKey
    ) async throws
        -> AccessAuthorizationLookupEnvelope {
        switch key {
        case .code(let code):
            try await client.lookup(code: code)
        case .id(let id):
            try await client.lookup(id: id)
        }
    }

    /// The request as the gateway holds it now, or nil when it cannot be read
    /// or the code has come to name a different request.
    @MainActor
    private func lookupAgain(
        client: AccessClient,
        requestId: String
    ) async
        -> AccessAuthorizationLookupEnvelope? {
        guard let envelope = try? await fetch(client, key: lookupKey),
              envelope.request.id == requestId else { return nil }
        return envelope
    }

    /// A refused selection means the access the wizard offered is no longer
    /// what the gateway has: a level or connection it offered may be gone or
    /// changed, and the sources or policies may have changed. The lookup and
    /// the overview are both taken fresh, so the wizard reopens on the
    /// Connection step describing what still exists. The names the owner
    /// typed are kept while the refreshed choice opens on the same path; the
    /// permissions are drawn again from the refreshed proposal.
    @MainActor
    private func reloadChoices(
        client: AccessClient,
        request: AccessAuthorizationRequest,
        lookup: AccessAuthorizationLookupEnvelope?
    ) async {
        guard let lookup, let refreshed = try? await client.overview() else {
            actionChoiceRefresh = .failed
            return
        }
        let watches = await offerWatchGrants(client)
        let previous = choice
        openChoices(request: request, overview: refreshed, lookup: lookup, watches: watches)
        choice = choice?.keepingNames(from: previous)
        actionChoiceRefresh = .refreshed
    }

    @MainActor
    private func offerWatchGrants(_ client: AccessClient) async -> Bool {
        await client.offerWatchGrants(
            enabled: store.watchesEnabled,
            nativeEditing: store.statusSnapshot?.capabilities.supportsAccessLevelEditing == true
        )
    }

    /// Open the wizard on what a lookup proposes, over the overview taken
    /// with it.
    @MainActor
    private func openChoices(
        request: AccessAuthorizationRequest,
        overview loaded: AccessOverview,
        lookup envelope: AccessAuthorizationLookupEnvelope,
        watches: Bool
    ) {
        let opening = AccessAuthorizationOpening(
            request: request,
            overview: loaded,
            connection: envelope.connection,
            reconnect: envelope.reconnect,
            nowMillis: Int64(Date().timeIntervalSince1970 * 1000),
            offerWatches: watches
        )
        reconnect = envelope.reconnect
        choice = opening.choice
        level = opening.level
        step = opening.step
    }
}

#if DEBUG
#Preview("Access permissions including Notes") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessCanonicalRequest,
        overview: PreviewMocks.accessCanonicalOverview,
        mode: .requestedPermissions
    )
    .environment(AppStore.preview())
}

#Preview("Answer sources") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessCanonicalRequest,
        overview: PreviewMocks.accessCanonicalOverview,
        mode: .requestedSources
    )
    .environment(AppStore.preview())
}

#Preview("Review before allowing access") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessCanonicalRequest,
        overview: PreviewMocks.accessCanonicalOverview,
        mode: .requestedReview
    )
    .environment(AppStore.preview())
}

#Preview("Review saved filters before connecting") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessCanonicalRequest,
        overview: PreviewMocks.accessCanonicalOverview,
        mode: .requestedExistingReview
    )
    .environment(AppStore.preview())
}

#Preview("Notes-only access review") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessAuthorizationRequest,
        overview: PreviewMocks.accessOverview,
        mode: .notesOnly
    )
    .environment(AppStore.preview())
}

#Preview("Request no longer waiting") {
    AccessAuthorizationSheet(previewLookupError: AccessAuthorizationLocalError.noLongerPending)
        .environment(AppStore.preview())
}

#Preview("Sources with filter editing unavailable") {
    AccessAuthorizationSheet(
        previewRequest: PreviewMocks.accessAuthorizationRequest,
        overview: PreviewMocks.scopeReadOnlyOverview,
        mode: .sharedSources
    ).environment(AppStore.preview())
}
#endif

#endif
