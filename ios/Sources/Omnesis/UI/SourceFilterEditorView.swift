// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The filter of one account under one capability, in three steps: what to share, which items match, and a review
/// of what the filter leaves readable. The account's fields come from the gateway's filter editor, which also says
/// when a field cannot be used yet and why.
@available(iOS 17.0, *)
struct SourceFilterEditorView: View {
    @Environment(AppStore.self) var store
    @Environment(\.dismiss) private var dismiss
    let source: AccessSourceInstance
    let authoringEnabled: Bool
    let changed: (ScopePolicy?) -> Void
    let displayHints: [ScopeItemHint]
    let hintsChanged: ([ScopeItemHint]) -> Void
    let parentClient: AccessClient?
    @State var labelHints: [ScopeItemHint] = []
    @State var policy: ScopePolicy
    @State var preview: ScopePreview?
    @State var previewedPolicy: ScopePolicy?
    @State var openedClient: AccessClient?
    @State var error: Error?
    @State var editor: SourceFilterEditor?
    @State var editorError: Error?
    @State var editorGeneration = 0
    @State var countsGeneration = 0
    /// The owner asked for a resync and the gateway has not reported it running yet.
    @State var resyncStarting = false
    @State var resyncProblem: String?
    @State private var managing = false
    @State private var retainedRefs: [ScopeRef] = []
    var refs: [ScopeRef] {
        policy.rules.first?.match ?? []
    }

    private var writable: Bool {
        authoringEnabled && policy.editable
    }

    init(
        source: AccessSourceInstance,
        levelId: String,
        capability: String,
        initialPolicy: ScopePolicy?,
        authoringEnabled: Bool,
        editor: SourceFilterEditor? = nil,
        preview: ScopePreview? = nil,
        previewEditorError: Error? = nil,
        previewStep: ScopeFilterStep = .mode,
        previewSession: ScopePickerSession = .init(),
        client: AccessClient? = nil,
        displayHints: [ScopeItemHint] = [],
        hintsChanged: @escaping ([ScopeItemHint]) -> Void = { _ in },
        changed: @escaping (ScopePolicy?) -> Void
    ) {
        _openedClient = State(initialValue: client)
        _step = State(initialValue: previewStep)
        _pickerSession = State(initialValue: previewSession)
        _editor = State(initialValue: previewEditorError == nil ? editor : nil)
        _editorError = State(initialValue: previewEditorError)
        self.parentClient = client
        self.displayHints = displayHints
        self.hintsChanged = hintsChanged
        let previewHints = preview.map { scopeItemHints($0, fields: editor?.fields ?? []) } ?? []
        _labelHints = State(initialValue: mergingScopeLabelHints(displayHints, preview?.sourceId == source.id ? previewHints : []))
        self.initialPolicy = initialPolicy
        self.capability = capability
        _mode = State(initialValue: ScopeFilterMode(
            policy: initialPolicy ?? .empty(sourceId: source.id, levelId: levelId, capability: capability),
            hasSavedPolicy: initialPolicy != nil
        ))
        self.source = source
        self.authoringEnabled = authoringEnabled
        self.changed = changed
        var initial = initialPolicy ?? .empty(sourceId: source.id, levelId: levelId, capability: capability)
        initial.audience = .init(accessLevel: levelId, capability: capability)
        _policy = State(initialValue: initial)
        _previewedPolicy = State(initialValue: preview == nil ? nil : initial)
        _preview = State(initialValue: preview)
    }

    @State private var step: ScopeFilterStep
    @State private var mode: ScopeFilterMode
    @State var pickerSession: ScopePickerSession
    @State private var confirmExit = false
    private let initialPolicy: ScopePolicy?
    private let capability: String
    private var dirty: Bool {
        scopeFilterHasChanges(initial: initialPolicy, policy: policy, mode: mode)
    }

    /// The account is no longer connected: its saved filter can be reviewed and shortened, nothing else. The
    /// gateway's editor says so once loaded; the access overview says so before.
    private var disconnected: Bool {
        writable && (!source.available || editor?.connected == false)
    }

    private var commit: ScopeFilterCommit {
        if disconnected { return scopeDisconnectedFilterCommit(mode: mode, policy: policy, initial: initialPolicy) }
        return ScopeFilterCommitState(mode: mode, policy: policy, sourceId: source.id, authoringEnabled: authoringEnabled).decision
    }

    private var canApply: Bool {
        commit != .blocked
    }

    private var missingSelection: Bool {
        mode == .only && refs.isEmpty
    }

    /// A saved filter that cannot be edited still shows what it currently allows.
    private var previewing: Bool {
        mode != .all && (step == .review || !writable) && !disconnected
    }

    private var matchesReady: Bool {
        editor?.canChooseMatches == true && !resyncStarting
    }

    /// The list of items to choose from, which stands in for the page while matches are being chosen.
    private var showsPicker: Bool {
        step == .matches && writable && matchesReady && !disconnected && !managing
    }

    /// The selected items listed for removal, when asked for from the list of items to choose from.
    private var listsSelection: Bool {
        step == .matches && managing
    }

    private var title: String {
        if !writable { return String(localized: "Saved source filter") }
        if disconnected { return String(localized: "Review this filter") }
        switch step {
        case .mode: return String(localized: "What should be shared?")
        case .matches: return Self.selectedFiltersHeading
        case .review: return String(localized: "Review this filter")
        }
    }

    private static let selectedFiltersHeading = String(localized: "Selected filters")
    private static let applyTitle = String(localized: "Apply filter")

    /// The counts of the filter as it stands, once the gateway has worked them out.
    private var currentPreview: ScopePreview? {
        guard let preview, previewedPolicy == policy, preview.sourceId == source.id else { return nil }
        return preview
    }

    /// The review is waiting for the gateway to count what the filter leaves readable.
    private var counting: Bool {
        previewing && error == nil && currentPreview == nil
    }

    var body: some View {
        AccessFrame {
            AccessTopBar(title: String(localized: "\(accessCapabilityName(capability)) filter")) {
                if !writable {
                    AccessBarButton(String(localized: "Close")) { dismiss() }
                } else if step == .mode || disconnected {
                    AccessBarButton(String(localized: "Cancel")) { leave() }
                } else {
                    AccessBarButton(String(localized: "Back")) { back() }
                }
            } trailing: {
                if writable, step != .mode, !disconnected { AccessBarButton(String(localized: "Cancel")) { leave() } }
            }
        } content: {
            if showsPicker {
                SourceFilterPickerView(
                    source: source,
                    editor: editor,
                    client: openedClient,
                    selectedRefs: refs,
                    session: pickerSession,
                    sessionChanged: { adoptPickerSession($0) },
                    manageSelection: { managing = true },
                    resync: { Task { await resyncAccount() } },
                    resyncStarting: resyncStarting,
                    resyncProblem: resyncProblem,
                    selected: { group in
                        if policy.editable { policy.rules[0].match = scopeTogglingGroup(group, selected: policy.rules[0].match) }
                    }
                )
            } else {
                AccessScroll {
                    AccessHeader(title: title) { AccessAccountLine(source: source) }
                    if !writable {
                        Text(unwritableFilterNote(authoringEnabled: authoringEnabled))
                            .accessText(.rowSecondary, color: AccessUI.secondary)
                            .padding(.bottom, 16)
                        reviewContent
                    } else if disconnected {
                        disconnectedContent
                    } else if step == .mode || !matchesReady {
                        modeOptions
                    } else if step == .matches {
                        selectionContent
                    } else {
                        reviewContent
                    }
                }
            }
        } footer: {
            if writable { AccessFooter { footer } }
        }
        .onAppear { if openedClient == nil { openedClient = store.access } }
        .interactiveDismissDisabled(dirty)
        .alert("Discard filter changes?", isPresented: $confirmExit) {
            Button("Discard changes", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
        .onChange(of: store.access?.baseURL) { _, _ in forgetGatewayState() }
        .onChange(of: store.access?.token) { _, _ in forgetGatewayState() }
        .onChange(of: displayHints) { _, hints in
            if (try? openedClient?.authorized(for: store.access)) != nil { labelHints = mergingScopeLabelHints(labelHints, hints) }
        }
        .task(id: editorGeneration) { if authoringEnabled { await keepEditorCurrent() } }
        .task(id: step == .review ? nil : policy) { if step != .review { await resolveDisplayHints() } }
        .onChange(of: matchesReady) { _, ready in
            if !ready, writable, !disconnected {
                managing = false
                step = .mode
            }
        }
        .onChange(of: policy) { _, _ in previewedPolicy = nil }
        .id(step)
        .task(id: previewing ? ScopeCountsRequest(policy: policy, generation: countsGeneration) : nil) {
            if previewing { await keepCountsCurrent() }
        }
    }

    /// Asks for the filter's counts, and again while the gateway is still working them out, so they arrive without
    /// a refresh control.
    private func keepCountsCurrent() async {
        if openedClient == nil { openedClient = store.access }
        var attempt = 0
        while !Task.isCancelled {
            guard let client = openedClient, client.isCurrent(store.access) else {
                if openedClient != nil { error = GatewayClient.Error.unauthorized }
                return
            }
            let requested = policy
            attempt += 1
            do {
                let response = try await client.scopePreview(requested)
                try Task.checkCancellation()
                guard client.isCurrent(store.access), policy == requested else { return }
                switch response {
                case .ready(let value):
                    guard value.sourceId == source.id else {
                        error = GatewayClient.Error.invalidResponse
                        return
                    }
                    preview = value
                    previewedPolicy = requested
                    labelHints = mergingScopeLabelHints(labelHints, scopeItemHints(value, fields: editor?.fields ?? []))
                    error = nil
                    return
                case .pending(let retryAfterMs):
                    try await Task.sleep(for: scopeRetryDelay(retryAfterMs: retryAfterMs, attempt: attempt))
                }
            } catch is CancellationError { return } catch {
                guard !Task.isCancelled, policy == requested else { return }
                self.error = error
                guard scopePreviewCanRetry(error) else { return }
                try? await Task.sleep(for: scopeRetryDelay(retryAfterMs: nil, attempt: attempt))
            }
        }
    }

    /// What was loaded with one gateway credential says nothing about what another may read.
    private func forgetGatewayState() {
        pickerSession = .init()
        labelHints = []
        previewedPolicy = nil
        editor = nil
        editorGeneration += 1
        error = GatewayClient.Error.unauthorized
    }

    private func leave() {
        if dirty { confirmExit = true } else { dismiss() }
    }

    private func back() {
        if managing { managing = false } else { step = step == .review && mode != .all ? .matches : .mode }
    }

    @ViewBuilder private var footer: some View {
        if disconnected {
            Button(action: finish) { Text(Self.applyTitle) }.buttonStyle(AccessPrimaryButtonStyle()).disabled(!canApply)
        } else {
            if matchesReady || (step == .mode && mode == .all) { stepFooter }
        }
    }

    private var stepFooter: some View {
        Button(action: advance) { Text(primaryTitle) }
            .buttonStyle(AccessPrimaryButtonStyle())
            .disabled((step == .mode && mode == .all && commit == .blocked) || (step == .matches && !managing && missingSelection)
                || (step == .review && !canApply))
    }

    private var primaryTitle: String {
        if managing { return String(localized: "Done") }
        switch step {
        case .mode: return mode == .all ? String(localized: "Done") : String(localized: "Continue")
        case .matches: return String(localized: "Review filter")
        case .review: return Self.applyTitle
        }
    }

    private func advance() {
        guard matchesReady || (step == .mode && mode == .all) else { return }
        if managing {
            managing = false
        } else if step == .review {
            finish()
        } else if step == .mode {
            if mode == .all {
                retainedRefs = refs
            } else if refs.isEmpty, !retainedRefs.isEmpty {
                policy.rules[0].match = retainedRefs
            }
            policy = mode.applying(to: policy)
            if mode == .all { finish() } else { step = .matches }
        } else {
            step = .review
        }
    }

    @ViewBuilder private var modeOptions: some View {
        VStack(spacing: AccessUI.cardGap) {
            modeOption(.all, title: String(localized: "All content"), detail: String(localized: "Allow all content from this account."))
            if matchesReady {
                modeOption(
                    .only,
                    title: String(localized: "Only matching content"),
                    detail: String(localized: "Share only content that matches your selection.")
                )
                modeOption(
                    .except,
                    title: String(localized: "Everything except matching content"),
                    detail: String(localized: "Hide content that matches your selection.")
                )
            } else {
                if initialPolicy != nil, mode != .all {
                    Text(String(localized: "Your saved filter stays in effect unless you choose All content."))
                        .accessText(.rowSecondary, color: AccessUI.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                preparation
            }
        }
        if initialPolicy != nil, mode == .all {
            Text(String(localized: "This removes the saved filter for this account."))
                .accessText(.rowSecondary, color: AccessUI.secondary)
                .padding(.top, 12)
        }
    }

    private func modeOption(_ value: ScopeFilterMode, title: String, detail: String) -> some View {
        Button { mode = value } label: { AccessOptionCard(title: title, detail: detail, selected: mode == value) }
            .buttonStyle(.plain)
    }

    /// Everything selected so far, each removable.
    private var selectionContent: some View {
        selectedRows(removable: true)
    }

    /// The saved filter of an account that is no longer connected: what it does and what it names, each removable.
    @ViewBuilder private var disconnectedContent: some View {
        if let notice = editor?.profileText {
            Text(notice)
                .accessText(.rowSecondary, color: AccessUI.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(AccessUI.cardPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(AccessUI.surface, in: .rect(cornerRadius: AccessUI.cardRadius))
                .padding(.bottom, 16)
        }
        modePill
        AccessSectionHeading(Self.selectedFiltersHeading)
        VStack(spacing: 0) { selectedRows(removable: true) }.padding(.top, -AccessUI.rowPadding)
        if mode == .only, refs.isEmpty {
            Text(scopeFilterEmptySelectionMessage).accessText(.rowSecondary, color: AccessUI.secondary)
        }
    }

    private var modePill: some View {
        AccessPill(status: accessFilterModeStatus(policy.editable ? mode.applying(to: policy) : policy))
    }

    @ViewBuilder private func selectedRows(removable: Bool) -> some View {
        if refs.isEmpty {
            Text(String(localized: "No filters selected")).accessText(.rowSecondary, color: AccessUI.secondary).padding(.vertical, 8)
        }
        ForEach(Array(refs.enumerated()), id: \.offset) { index, ref in
            selectedRow(index, ref: ref, removable: removable && writable, last: index == refs.count - 1)
        }
    }

    /// The filter as it will be applied: what it does, what it names, and what that leaves shared.
    @ViewBuilder private var reviewContent: some View {
        modePill
        AccessSectionHeading(Self.selectedFiltersHeading)
        // The first row brings its own padding; without it the rows would start that much further under the heading.
        VStack(spacing: 0) { selectedRows(removable: false) }.padding(.top, -AccessUI.rowPadding)
        AccessProblemText(text: policy.withinLimits ? nil : scopeFilterLimitMessage)
        AccessSectionHeading(String(localized: "Result"))
        result
    }

    private func finish() {
        guard case .apply(let value) = commit else { return }
        guard let client = openedClient, client.isCurrent(store.access) else {
            error = GatewayClient.Error.unauthorized
            return
        }
        hintsChanged(namedHints)
        changed(value)
        dismiss()
    }

    private func selectedRow(_ index: Int, ref: ScopeRef, removable: Bool, last: Bool) -> some View {
        let item = previewItem(index)
        let unreadable = item?.unreadableIdentifiers ?? []
        let repairNote = unreadable.isEmpty ? nil
            : String(localized: "Cannot check saved identifiers: \(unreadable.joined(separator: ", "))")
        return AccessFilterItemRow(
            ref: ref,
            hint: hint(for: ref),
            note: repairNote,
            noun: scopeFieldNoun(ref, fields: editor?.fields ?? []),
            count: item?.missing == true || disconnected || currentPreview?.connected == false ? nil : item?.count,
            counting: counting,
            last: last
        ) {
            if removable {
                Button { policy.rules[0].match.remove(at: index) } label: {
                    Text(String(localized: "Remove")).accessText(.rowTitle, color: Theme.danger).fontWeight(.regular).frame(minHeight: 28)
                }.buttonStyle(.plain)
            }
        }
    }
}

@available(iOS 17.0, *)
extension SourceFilterEditorView {
    @ViewBuilder private var preparation: some View {
        if let editor {
            if let state = editor.preparationState {
                SourceFilterFieldStateView(
                    state: state,
                    sourceName: accessSourceNameParts(source).source,
                    starting: resyncStarting,
                    problem: resyncProblem,
                    resync: { Task { await resyncAccount() } }
                )
            } else if let text = editor.profileText {
                Text(text).accessText(.rowSecondary, color: AccessUI.secondary)
            }
        } else if let editorError {
            let message = editorError as? SourceResyncError == .notOffered
                ? String(localized: "This gateway can’t resync this account in place. No resync started.")
                : GatewayErrorView.classify(editorError).title
            SourceFilterRetryLine(message: message) {
                self.editorError = nil
                editorGeneration += 1
            }
        } else {
            SourceFilterLoadingLine()
        }
    }

    /// What the filter leaves shared: the count in progress, why it failed, or the two figures with the gateway's
    /// sentences for records it cannot decide.
    @ViewBuilder private var result: some View {
        if counting {
            HStack(spacing: 10) {
                AccessCountingSpinner()
                Text(scopeCountingText).accessText(.rowSecondary, color: AccessUI.secondary)
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        } else if let error {
            SourceFilterRetryLine(message: scopePreviewFailureMessage(error)) {
                self.error = nil
                countsGeneration += 1
            }
        } else if let preview = currentPreview, preview.connected {
            AccessStatPair(shared: preview.visible, hidden: preview.hidden)
            SourceFilterUncheckedSummary(policy: policy, preview: preview).padding(.top, 12)
        }
    }

    /// Resyncs the account in place, the remedy for a field its records predate, then asks the editor again at once
    /// so the field shows its progress.
    func resyncAccount() async {
        guard !resyncStarting, case .needsResync? = editor?.preparationState, openedClient?.isCurrent(store.access) == true else { return }
        guard let admin = store.admin else {
            resyncProblem = GatewayErrorView.classify(GatewayClient.Error.unauthorized).title
            return
        }
        resyncStarting = true
        resyncProblem = nil
        do {
            try await admin.resyncSource(sourceId: source.id, mode: .inPlace)
            editorGeneration += 1
        } catch SourceResyncError.notOffered {
            resyncStarting = false
            editor = nil
            editorError = SourceResyncError.notOffered
        } catch {
            resyncStarting = false
            resyncProblem = GatewayErrorView.classify(error).title
        }
    }

    /// Loads the account's fields, and again while one is settling or its counts are being worked out.
    func keepEditorCurrent() async {
        var attempt = 0
        while !Task.isCancelled {
            if openedClient == nil { openedClient = store.access }
            guard let client = try? openedClient?.authorized(for: store.access) else {
                if openedClient != nil, editor == nil { editorError = GatewayClient.Error.unauthorized }
                return
            }
            do {
                let value = try await client.filterEditor(sourceId: source.id)
                try Task.checkCancellation()
                guard client.isCurrent(store.access), value.sourceId == source.id else { return }
                editor = value
                editorError = nil
                let waiting = value.resync?.state == "needs-resync"
                    || value.fields.contains { if case .needsResync = $0.state { true } else { false } }
                if !waiting { resyncStarting = false }
                guard value.settling || (resyncStarting && waiting) else { return }
                attempt += 1
                try await Task.sleep(for: scopeRetryDelay(retryAfterMs: value.retryAfterMs, attempt: attempt))
            } catch is CancellationError { return } catch {
                guard !Task.isCancelled, client.isCurrent(store.access) else { return }
                if editor == nil { editorError = error }
                guard resyncStarting || editor?.settling == true else { return }
                attempt += 1
                try? await Task.sleep(for: scopeRetryDelay(retryAfterMs: nil, attempt: attempt))
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
extension PreviewMocks {
    /// The filter editor on one of the canonical accounts, opened at a step, its saved items named as the gateway
    /// names them.
    static func accessFilterEditor(
        _ source: AccessSourceInstance,
        policy: ScopePolicy?,
        editor: SourceFilterEditor? = nil,
        preview: ScopePreview? = nil,
        editorError: Error? = nil,
        step: ScopeFilterStep = .mode,
        session: ScopePickerSession = .init(),
        authoringEnabled: Bool = true
    )
        -> some View {
        SourceFilterEditorView(
            source: source,
            levelId: accessCanonicalLevelId,
            capability: "answer",
            initialPolicy: policy,
            authoringEnabled: authoringEnabled,
            editor: editor ?? accessEditors[source.id],
            preview: preview,
            previewEditorError: editorError,
            previewStep: step,
            previewSession: session,
            displayHints: accessCanonicalLabels["answer:" + source.id] ?? []
        ) { _ in }
    }
}

#Preview("Choose what is shared") {
    NavigationStack { PreviewMocks.accessFilterEditor(PreviewMocks.accessWhatsApp, policy: PreviewMocks.accessWhatsAppPolicy) }
        .environment(AppStore.preview())
}

#Preview("Choose folders") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessDrive,
            policy: PreviewMocks.accessDrivePolicy,
            step: .matches,
            session: PreviewMocks.accessFolderSession
        )
    }.environment(AppStore.preview())
}

#Preview("In-place resync unavailable") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(PreviewMocks.accessGmail, policy: nil, editorError: SourceResyncError.notOffered)
    }.environment(AppStore.preview())
}

#Preview("Labels need a resync") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessGmail,
            policy: nil
        )
    }.environment(AppStore.preview())
}

#Preview("Resync progress with a saved filter") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessDrive,
            policy: PreviewMocks.accessDrivePolicy,
            editor: PreviewMocks.accessDriveResyncingEditor
        )
    }.environment(AppStore.preview())
}

#Preview("Review a filter") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessWhatsApp,
            policy: PreviewMocks.accessWhatsAppPolicy,
            preview: PreviewMocks.accessWhatsAppPreview,
            step: .review
        )
    }.environment(AppStore.preview())
}

#Preview("Counting") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(PreviewMocks.accessWhatsApp, policy: PreviewMocks.accessWhatsAppPolicy, step: .review)
    }.environment(AppStore.preview())
}

#Preview("Account no longer connected") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessDisconnectedWhatsApp,
            policy: PreviewMocks.accessWhatsAppPolicy,
            editor: PreviewMocks.accessDisconnectedWhatsAppEditor
        )
    }.environment(AppStore.preview())
}

#Preview("Read-only filter") {
    NavigationStack {
        PreviewMocks.accessFilterEditor(
            PreviewMocks.accessWhatsApp,
            policy: PreviewMocks.accessWhatsAppPolicy,
            preview: PreviewMocks.accessWhatsAppPreview,
            authoringEnabled: false
        )
    }.environment(AppStore.preview())
}
#endif

/// Why the editor shows a saved filter without letting it be changed.
private func unwritableFilterNote(authoringEnabled: Bool) -> String {
    authoringEnabled
        ? String(localized: "This filter uses settings this editor cannot change. It stays in force as saved.")
        : String(
            localized: "Source filter editing is turned off in Omnesis Lab. This saved filter stays in force and is shown here."
        )
}

#endif
