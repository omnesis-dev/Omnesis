// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Filter one source for Answer or Direct, using the gateway's field declarations and counts.
struct DesktopSourceFilterEditor: View {
    fileprivate enum Step: Hashable { case mode, matches, selection, review }

    @Environment(\.dismiss) private var dismiss
    private let client: DesktopFilterClient
    private let authoringEnabled: Bool
    private let resync: () async throws -> Void
    private let changed: (ScopePolicy?) -> Void
    private let staged: Bool

    @State private var draft: DesktopSourceFilterDraft
    @State private var step: Step
    @State private var field = ""
    @State private var navigation = DesktopSourceFilterPickerNavigation()
    @State private var discard = false
    @State private var editorAttempt = 0
    @State private var editorProblem: String?
    @State private var confirmResync = false
    @State private var starting = false
    @State private var resyncProblem: String?
    @State private var hints: [ScopeItemHint] = []
    @State private var preview: ScopePreview?
    @State private var previewed: ScopePolicy?
    @State private var countProblem: String?
    @State private var countAttempt = 0

    init(
        source: AccessSourceInstance,
        levelId: String,
        capability: String,
        initialPolicy: ScopePolicy?,
        authoringEnabled: Bool,
        client: DesktopFilterClient,
        resync: @escaping () async throws -> Void,
        editor: SourceFilterEditor? = nil,
        preview: ScopePreview? = nil,
        options: ScopeOptions? = nil,
        changed: @escaping (ScopePolicy?) -> Void
    ) {
        let value = DesktopSourceFilterDraft(
            source: source,
            levelId: levelId,
            capability: capability,
            initialPolicy: initialPolicy,
            authoringEnabled: authoringEnabled,
            editor: editor
        )
        self.client = client
        self.resync = resync
        self.authoringEnabled = authoringEnabled
        self.changed = changed
        staged = editor != nil || preview != nil
        _draft = State(initialValue: value)
        if let options, options.sourceId == source.id, editor?.field(options.field) != nil {
            var navigation = DesktopSourceFilterPickerNavigation()
            navigation.history.record(options, at: .init(sourceId: source.id, field: options.field))
            _navigation = State(initialValue: navigation)
            _field = State(initialValue: options.field)
            _step = State(initialValue: .matches)
        } else {
            _step = State(initialValue: preview == nil ? .mode : .review)
        }
        if let preview, preview.sourceId == source.id {
            _preview = State(initialValue: preview)
            _previewed = State(initialValue: value.previewPolicy)
            _hints = State(initialValue: scopeItemHints(preview, fields: editor?.fields ?? []))
        }
    }

    private var shown: Step {
        if !draft.writable || draft.removalOnly { return .review }
        return draft.ready && !starting ? step : .mode
    }

    private var title: String {
        if !draft.writable { return "Saved source filter" }
        switch shown {
        case .mode: return "What should be shared?"
        case .matches: return "Choose matching content"
        case .selection: return "Selected filters"
        case .review: return "Review this filter"
        }
    }

    private var currentPreview: ScopePreview? {
        previewed == draft.previewPolicy && preview?.sourceId == draft.source.id ? preview : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(title).font(DesktopDesignTokens.Typography.section)
                Text("\(draft.policy.audience.capability == "answer" ? "Answer" : "Direct") · \(draft.source.name)")
                    .font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary).lineLimit(2)
            }
            Divider()
            if shown == .matches, let editor = draft.editor {
                matches(editor)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                        if shown == .mode { modeOptions } else { summary }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(4)
                }
                .id(shown)
            }
            Divider()
            footer
        }
        .padding(DesktopDesignTokens.Space.large)
        .frame(width: DesktopDesignTokens.Layout.formWidth, height: 520)
        .background(DesktopTheme.canvas)
        .interactiveDismissDisabled(draft.dirty)
        .alert("Discard filter changes?", isPresented: $discard) {
            Button("Discard Changes", role: .destructive) { dismiss() }
            Button("Keep Editing", role: .cancel) {}
        }
        .task(id: editorAttempt) { if !staged { await loadEditor() } }
        .task(id: countsRequest) {
            if !staged, let request = countsRequest { await loadCounts(request) }
        }
        .onChange(of: draft.ready) { _, ready in if !ready { step = .mode } }
    }

    @ViewBuilder private var modeOptions: some View {
        Picker("Content to share", selection: $draft.mode) {
            Text("All content").tag(ScopeFilterMode.all)
            if draft.ready {
                Text("Only matching content").tag(ScopeFilterMode.only)
                Text("Everything except matching content").tag(ScopeFilterMode.except)
            } else if draft.mode != .all {
                Text("Keep the saved filter").tag(draft.mode)
            }
        }
        .labelsHidden().pickerStyle(.radioGroup)
        .accessibilityIdentifier("source-filter-mode")
        if draft.initial != nil, draft.mode == .all {
            Text("This removes the saved filter. The entire account will be shared.").foregroundStyle(DesktopTheme.warning)
        }
        if !draft.ready { preparation }
    }

    @ViewBuilder private var preparation: some View {
        if let editorProblem {
            DesktopInlineFailure(message: editorProblem, retryTitle: "Try Again") { editorAttempt += 1 }
        } else if let editor = draft.editor {
            if let state = editor.preparationState {
                if let text = state.text { Text(text) }
                switch state {
                case .needsResync:
                    if starting {
                        ProgressView("Starting resync…")
                    } else {
                        Button("Resync Account") { confirmResync = true }
                            .buttonStyle(DesktopButtonStyle())
                            .alert("Resync this account?", isPresented: $confirmResync) {
                                Button("Start Resync") { Task { await startResync() } }
                                Button("Cancel", role: .cancel) {}
                            } message: {
                                Text("Rereading this account can take hours or days. Your sharing settings stay in effect.")
                            }
                    }
                    if let resyncProblem { DesktopInlineFailure(message: resyncProblem) }
                case .resyncing(let processed, let total?, _):
                    ProgressView(value: Double(max(0, min(processed, total))), total: Double(max(1, total)))
                case .resyncing, .listPending: ProgressView().controlSize(.small)
                default: EmptyView()
                }
            } else {
                Text(editor.profileText ?? "This account has no available filters.").foregroundStyle(DesktopTheme.secondary)
            }
        } else {
            ProgressView("Loading filters…").controlSize(.small)
        }
    }

    @ViewBuilder private func matches(_ editor: SourceFilterEditor) -> some View {
        if let active = editor.field(field) ?? editor.fields.first {
            HStack {
                Picker("Match", selection: Binding(get: { active.field }, set: { field = $0 })) {
                    ForEach(editor.fields, id: \.field) { Text($0.noun.many).tag($0.field) }
                }
                .fixedSize().accessibilityIdentifier("source-filter-field")
                Spacer()
                Button("Selected (\(draft.refs.count.formatted()))") { step = .selection }
                    .buttonStyle(DesktopButtonStyle())
                    .disabled(draft.refs.isEmpty)
            }
            DesktopSourceFilterPicker(
                client: client,
                source: draft.source,
                field: active,
                showDeviceLevel: editor.showDeviceLevel,
                navigation: $navigation,
                selectedRefs: draft.refs,
                learned: { items in
                    let page = ScopeOptions(sourceId: draft.source.id, field: active.field, items: items)
                    hints = mergingScopeLabelHints(hints, scopeItemHints(page, fields: editor.fields), preserveMissing: true)
                },
                selected: { group in draft.toggle(group) }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            selectionProblem
        }
    }

    @ViewBuilder private var selectionProblem: some View {
        if !draft.policy.withinLimits, draft.writable {
            Text("A filter can include at most \(scopeFilterMaxEntries) entries. Each address counts separately.")
                .foregroundStyle(DesktopTheme.danger)
        } else if draft.refs.isEmpty, draft.mode == .only {
            Text("Select at least one item to share.").foregroundStyle(DesktopTheme.secondary)
        } else if draft.refs.isEmpty, draft.mode == .except {
            Text("With nothing excluded, the entire account will be shared.").foregroundStyle(DesktopTheme.warning)
        }
    }

    @ViewBuilder private var summary: some View {
        if !draft.writable {
            Text(authoringEnabled
                ? "This filter uses settings this editor cannot change. Its saved rules stay in effect."
                : "Filter editing is off. This saved filter stays in effect.")
        } else if draft.removalOnly {
            Text(draft.editor?.profileText ?? "This account or a saved field is unavailable. You can only remove saved selections.")
        }
        if draft.policy.editable, draft.mode != .all {
            Text(draft.mode == .only ? "Only matching content" : "Everything except matching content")
                .font(DesktopDesignTokens.Typography.section)
        }
        if shown == .review, !draft.removalOnly, !draft.refs.isEmpty {
            if let preview = currentPreview {
                DesktopSourceFilterResult(client: client, policy: draft.previewPolicy, preview: preview)
            } else if let countProblem {
                DesktopInlineFailure(message: countProblem, retryTitle: "Try Again") { countAttempt += 1 }
            } else {
                ProgressView("Counting…").controlSize(.small)
            }
        }
        if draft.mode != .all { selectionProblem }
        ForEach(Array(draft.refs.enumerated()), id: \.offset) { _, ref in
            DesktopSourceFilterSelection(
                ref: ref,
                fields: draft.editor?.fields ?? [],
                hint: scopeLabelHint(for: ref, in: hints),
                item: currentPreview?.items.first { scopeRefIdentityMatches($0.ref, ref) },
                showCounts: !draft.removalOnly && currentPreview?.connected == true,
                removable: draft.writable && (draft.removalOnly || shown == .selection),
                remove: { draft.remove(ref) }
            )
        }
    }

    private var footer: some View {
        HStack {
            if draft.writable, !draft.removalOnly, shown != .mode {
                Button("Back") { step = shown == .matches ? .mode : .matches }
                    .buttonStyle(DesktopButtonStyle())
            }
            Spacer()
            Button(draft.writable ? "Cancel" : "Close") {
                if draft.dirty { discard = true } else { dismiss() }
            }
            .buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
            if draft.writable {
                switch shown {
                case .mode where draft.mode != .all:
                    Button("Continue") { step = .matches }.buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(!draft.ready || starting)
                case .matches:
                    Button("Review Filter") { step = .review }.buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(draft.commit == .blocked)
                case .selection:
                    Button("Done") { step = .matches }.buttonStyle(DesktopButtonStyle(primary: true))
                case .mode, .review:
                    Button(draft.mode == .all ? "Done" : "Apply Filter") { apply() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(draft.commit == .blocked)
                        .accessibilityIdentifier("source-filter-apply")
                }
            }
        }
    }

    private func apply() {
        guard client.isCurrent, case .apply(let policy) = draft.commit else { return }
        changed(policy)
        dismiss()
    }
}

private extension DesktopSourceFilterEditor {
    struct CountsRequest: Equatable {
        let policy: ScopePolicy
        let step: Step
        let attempt: Int
    }

    /// Resolve saved names before the picker opens. Always refresh counts on review, even for an unchanged selection.
    var countsRequest: CountsRequest? {
        guard draft.policy.sourceId == draft.source.id, !draft.refs.isEmpty, draft.mode != .all, shown != .matches else { return nil }
        return CountsRequest(policy: draft.previewPolicy, step: shown, attempt: countAttempt)
    }

    func loadCounts(_ request: CountsRequest) async {
        previewed = nil
        countProblem = nil
        var attempt = 0
        while !Task.isCancelled, client.isCurrent, countsRequest == request {
            attempt += 1
            do {
                let result = try await client.scopePreview(request.policy)
                guard !Task.isCancelled, client.isCurrent, countsRequest == request else { return }
                switch result {
                case .pending(let delay):
                    try await Task.sleep(for: scopeRetryDelay(retryAfterMs: delay, attempt: attempt))
                case .ready(let value):
                    guard value.sourceId == draft.source.id else {
                        countProblem = "Counts could not be verified for this account."
                        return
                    }
                    hints = mergingScopeLabelHints(hints, scopeItemHints(value, fields: draft.editor?.fields ?? []))
                    previewed = request.policy
                    preview = value
                    return
                }
            } catch {
                guard !Task.isCancelled, client.isCurrent, countsRequest == request else { return }
                countProblem = scopePreviewFailureMessage(error)
                guard shown == .review, scopePreviewCanRetry(error) else { return }
                try? await Task.sleep(for: scopeRetryDelay(retryAfterMs: nil, attempt: attempt))
            }
        }
    }

    func loadEditor() async {
        editorProblem = nil
        var attempt = 0
        while !Task.isCancelled, client.isCurrent {
            do {
                let value = try await client.filterEditor(sourceId: draft.source.id)
                guard !Task.isCancelled, client.isCurrent else { return }
                guard value.sourceId == draft.source.id else {
                    editorProblem = "Filters could not be verified for this account."
                    return
                }
                draft.accept(value)
                if draft.mode == .all { step = .mode }
                // The gateway may not see the requested resync yet.
                let waiting: Bool
                if case .needsResync? = value.preparationState { waiting = true } else { waiting = false }
                if !waiting { starting = false }
                guard value.settling || starting else { return }
                attempt += 1
                try await Task.sleep(for: scopeRetryDelay(retryAfterMs: value.retryAfterMs, attempt: attempt))
            } catch {
                guard !Task.isCancelled, client.isCurrent else { return }
                editorProblem = DesktopPlainFailure.message(error, fallback: "Couldn’t load filters for this account.")
                return
            }
        }
    }

    func startResync() async {
        guard !starting, client.isCurrent, case .needsResync? = draft.editor?.preparationState else { return }
        starting = true
        resyncProblem = nil
        do {
            try await resync()
            editorAttempt += 1
        } catch {
            starting = false
            resyncProblem = DesktopPlainFailure.message(error, fallback: "Couldn’t resync this account.")
        }
    }
}
