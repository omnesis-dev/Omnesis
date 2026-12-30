// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// Browsing and searching a ready field changes only the editor's draft.
struct DesktopSourceFilterPicker: View {
    let client: DesktopFilterClient
    let source: AccessSourceInstance
    let field: FilterEditorField
    let showDeviceLevel: Bool
    @Binding var navigation: DesktopSourceFilterPickerNavigation
    let selectedRefs: [ScopeRef]
    let learned: ([ScopeOption]) -> Void
    let selected: ([ScopeRef]) -> Void

    @FocusState private var searchFocused: Bool

    private var trail: [ScopeOption] { navigation.trails[field.field] ?? [] }
    private var query: String { navigation.searches[field.field] ?? "" }
    private var deviceLevel: Bool { showDeviceLevel && field.perDevice }
    private var location: DesktopSourceFilterPickerLocation {
        .init(sourceId: source.id, field: field.field, query: query, trail: trail.map(\.ref))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack {
                DesktopSearchField(
                    prompt: scopeSearchPrompt(field),
                    text: Binding(get: { query }, set: { navigation.searches[field.field] = $0 }),
                    focused: $searchFocused,
                    identifier: "filter-picker-search"
                ) {}
                if let types = field.identifiers, !types.isEmpty {
                    DesktopFilterIdentifierEntry(picker: self, types: types).id([field.field] + types)
                }
            }
            if (field.isTree || deviceLevel) && query.isEmpty {
                breadcrumbs
                if let inside = field.insideText {
                    Text(inside).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                if let current = trail.last {
                    let noun = scopeFieldNoun(current.ref, fields: [field], depth: current.depth) ?? field.noun.one
                    check("Select this \(noun)", item: current)
                }
            }
            DesktopFilterResults(picker: self, location: location, history: $navigation.history) { item in
                navigation.trails[field.field, default: []].append(item)
            }
            .id(location)
        }
        .task(id: location) { await refreshOpenCount() }
    }

    private var breadcrumbs: some View {
        let root = deviceLevel ? "All devices" : "All \(field.levels?.first?.many ?? field.noun.many)"
        let titles = [root] + trail.map(\.shortLabel)
        return ScrollView(.horizontal) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                ForEach(titles.indices, id: \.self) { depth in
                    let title = titles[depth]
                    if depth > 0 {
                        Image(systemName: "chevron.right").foregroundStyle(DesktopTheme.secondary).accessibilityHidden(true)
                    }
                    if depth < trail.count {
                        Button(title) { navigation.trails[field.field] = Array(trail.prefix(depth)) }
                            .buttonStyle(.link).accessibilityLabel("Go up to \(title)")
                    } else {
                        Text(title).fontWeight(.medium)
                    }
                }
            }
            .font(DesktopDesignTokens.Typography.secondary)
        }
        .scrollIndicators(.hidden)
        .defaultScrollAnchor(.trailing)
    }

    /// This row's count belongs to the parent page, which stopped polling when we entered the folder.
    private func refreshOpenCount() async {
        guard query.isEmpty, let item = trail.last, item.count == nil else { return }
        let parent = location.ancestor(trail.count - 1)
        var previous = navigation.history.page(at: parent)
        var attempt = 1
        do {
            while !Task.isCancelled {
                try await Task.sleep(for: scopeRetryDelay(retryAfterMs: previous?.retryAfterMs, attempt: attempt))
                let page = try await client.loadScopePickerPages(
                    request: parent.request, previous: nil, cursor: nil, restoreCount: previous?.items.count ?? 0
                )
                try Task.checkCancellation()
                guard client.isCurrent, let fresh = page.items.first(where: { scopeRefIdentityMatches(item.ref, $0.ref) }),
                      let current = trail.last, scopeRefIdentityMatches(current.ref, item.ref) else { return }
                navigation.history.record(page, at: parent)
                if fresh.count != nil {
                    navigation.trails[field.field] = Array(trail.dropLast()) + [fresh]
                    return
                }
                guard page.retryAfterMs != nil else { return }
                previous = page
                attempt += 1
            }
        } catch {
            // The parent listing has its own retry control when opened.
        }
    }

    fileprivate func check(_ title: String, item: ScopeOption, path: String? = nil) -> some View {
        let refs = scopeOptionReferences(item)
        let state = scopeGroupSelection(refs, selected: selectedRefs)
        let selection = Binding(get: { state == .all }, set: { _ in
            learned([item])
            selected(refs)
        })
        return Toggle(isOn: selection) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(DesktopDesignTokens.Typography.body).lineLimit(2)
                    if let path { Text(path).lineLimit(2) }
                    if let addresses = scopePickerAddressLine(item.ref) {
                        Text(addresses).lineLimit(2).help(item.ref.identifiers?.map(\.value).joined(separator: "\n") ?? addresses)
                    }
                    if state == .partial { Text("Partially selected").foregroundStyle(DesktopTheme.accent) }
                }
                .font(DesktopDesignTokens.Typography.metadata)
                Spacer(minLength: 0)
                if let count = item.count {
                    Text(count.formatted()).monospacedDigit().accessibilityLabel("\(count) matching records")
                } else {
                    Text("Counting…")
                }
            }
            .font(DesktopDesignTokens.Typography.secondary)
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .toggleStyle(.desktopCheckbox)
        .help(item.label)
    }
}

private extension ScopeOption {
    var pickerIdentity: ScopePickerItemIdentity { ScopePickerItemIdentity(ref) }
}

private struct DesktopFilterResults: View {
    let picker: DesktopSourceFilterPicker
    let location: DesktopSourceFilterPickerLocation
    @Binding var history: DesktopSourceFilterPickerHistory
    let open: (ScopeOption) -> Void
    @State private var loading = false
    @State private var problem: String?
    @State private var generation = 0
    @State private var cursor: String?

    private var page: ScopeOptions? { history.page(at: location) }
    private var searching: Bool { !location.query.isEmpty }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(page?.items ?? [], id: \.pickerIdentity) { item in row(item) }
            }
            .scrollTargetLayout()
            if let problem {
                DesktopInlineFailure(message: problem, retryTitle: "Try Again") { generation += 1 }
            } else if loading || page == nil {
                DesktopLoadingRows(count: 3, style: .compact).accessibilityLabel("Loading matches").padding()
            } else if let next = page?.nextCursor {
                Button("Load More") {
                    cursor = next
                    generation += 1
                }
                .buttonStyle(DesktopButtonStyle()).padding(.vertical, DesktopDesignTokens.Space.small)
                .accessibilityIdentifier("filter-picker-more")
            } else if page?.items.isEmpty == true {
                Text(scopePickerEmptyText(picker.field.noun.many, searching: searching))
                    .foregroundStyle(DesktopTheme.secondary).padding()
            }
        }
        .scrollPosition(id: Binding(
            get: { history.position(at: location) },
            set: { history.remember($0, at: location) }
        ), anchor: .top)
        .frame(minHeight: 80, maxHeight: 260)
        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .accessibilityIdentifier("filter-picker-results")
        .task(id: generation) { await load(generation) }
    }

    private func row(_ item: ScopeOption) -> some View {
        let title = scopePickerRowTitle(item, inTree: picker.field.isTree, searching: searching)
        return VStack(spacing: 0) {
            HStack {
                picker.check(title, item: item, path: searching ? scopeOptionPathHint(item) : nil)
                if item.hasChildren == true, !searching {
                    Button { open(item) } label: { Image(systemName: "chevron.right") }
                        .buttonStyle(DesktopButtonStyle(iconOnly: true))
                        .accessibilityLabel("Browse inside \(title)")
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, DesktopDesignTokens.Space.small)
            DesktopRowSeparator()
        }
    }

    private func load(_ revision: Int) async {
        loading = true
        problem = nil
        do {
            if searching, page == nil { try await Task.sleep(for: .milliseconds(180)) }
            var attempt = 1
            while !Task.isCancelled {
                let result = try await picker.client.loadScopePickerPages(
                    request: location.request, previous: page, cursor: cursor, restoreCount: page?.items.count ?? 0
                )
                try Task.checkCancellation()
                guard revision == generation, picker.client.isCurrent else { return }
                history.record(result, at: location)
                cursor = nil
                loading = false
                guard let wait = result.retryAfterMs else { return }
                try await Task.sleep(for: scopeRetryDelay(retryAfterMs: wait, attempt: attempt))
                attempt += 1
            }
        } catch {
            guard !Task.isCancelled, revision == generation else { return }
            problem = DesktopPlainFailure.message(error, fallback: "Couldn’t load matches.")
            loading = false
        }
    }
}

private struct DesktopFilterIdentifierEntry: View {
    let picker: DesktopSourceFilterPicker
    let types: [String]
    @State private var presented = false
    @State private var type = ""
    @State private var value = ""
    @State private var problem: String?
    @State private var pending: UUID?
    @State private var currentSelection: [ScopeRef] = []

    private var kind: String { types.contains(type) ? type : types.first ?? "" }

    private var placeholder: String {
        switch kind {
        case "phone": "International phone number"
        case "domain": "example.org"
        default: "person@example.org"
        }
    }

    var body: some View {
        Button(scopeAddIdentifierTitle(types).asButtonTitle) { presented = true }
            .buttonStyle(DesktopButtonStyle())
            .accessibilityIdentifier("filter-picker-add-identifier")
            .onChange(of: picker.selectedRefs, initial: true) { _, refs in currentSelection = refs }
            .popover(isPresented: $presented) {
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
                    if types.count > 1 {
                        Picker("Match", selection: Binding(get: { kind }, set: { type = $0 })) {
                            ForEach(types, id: \.self) { Text(scopeIdentifierTypeName($0)).tag($0) }
                        }
                        .disabled(pending != nil)
                    } else {
                        Text(scopeIdentifierTypeName(kind)).font(DesktopDesignTokens.Typography.section)
                    }
                    TextField(placeholder, text: $value)
                        .accessibilityLabel(scopeIdentifierTypeName(kind))
                        .accessibilityIdentifier("filter-picker-identifier")
                        .desktopField().autocorrectionDisabled()
                        .disabled(pending != nil)
                        .onSubmit(submit)
                    if let problem { DesktopInlineNotice(tone: .error, text: problem) }
                    Text("This matches only the value you enter. Choosing a person includes all their known identifiers for this source.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack {
                        if pending != nil { DesktopActivityIndicator().controlSize(.small) }
                        Spacer()
                        Button("Cancel") { presented = false }.keyboardShortcut(.cancelAction)
                        Button("Add", action: submit).buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                            .disabled(pending != nil || value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(DesktopDesignTokens.Space.regular).frame(width: 340)
                .onChange(of: kind) { problem = nil }
                .onChange(of: value) { problem = nil }
                .onDisappear { pending = nil }
                .task(id: pending) {
                    if let pending { await check(pending) }
                }
            }
    }

    private func submit() {
        guard pending == nil, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        problem = nil
        pending = UUID()
    }

    private func check(_ request: UUID) async {
        defer { if pending == request { pending = nil } }
        do {
            let result = try await picker.client.checkIdentifier(type: kind, value: value)
            guard !Task.isCancelled, picker.client.isCurrent, presented, pending == request else { return }
            switch result {
            case .identifier(let identifier):
                let ref = ScopeRef.person(label: identifier.value, identifiers: [identifier])
                if !currentSelection.contains(where: { scopeRefIdentityMatches($0, ref) }) {
                    picker.selected([ref])
                }
                value = ""
                presented = false
            case .problem(let message):
                problem = message
            }
        } catch {
            guard !Task.isCancelled, pending == request else { return }
            problem = DesktopPlainFailure.message(error, fallback: "Couldn’t check this value. Try again.")
        }
    }
}
