// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Every setting in the gateway's configuration that no other screen owns, drawn from the gateway's
/// own description of them. Edits are held until they are reviewed and saved together.
@available(iOS 17.0, *)
struct ConfigurationView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: ConfigurationModel
    @State private var search = ""
    @State private var setOnly = false
    @State private var reviewing = false
    @State private var leaving = false

    init(model: ConfigurationModel? = nil) {
        _model = State(initialValue: model ?? ConfigurationModel())
    }

    var body: some View {
        Group {
            if let schema = model.schema, let draft = model.draft {
                Form {
                    ConfigurationNotices(model: model) { Task { await model.load(store.admin) } }
                    Section {
                        Picker("Show", selection: $setOnly) {
                            Text(String(localized: "All settings")).tag(false)
                            Text(String(localized: "Set in config (\(draft.overrides(schema, at: []).formatted()))")).tag(true)
                        }
                    }
                    .groupedRows()
                    if search.isEmpty, !setOnly { groups(schema) } else { matches(schema, draft) }
                }
                .groupedPage()
                .searchable(text: $search, prompt: "Name, description, or config path")
            } else if let error = model.loadError {
                if case .notFound? = error as? GatewayClient.Error {
                    ContentUnavailableView(
                        "Advanced configuration",
                        systemImage: "slider.horizontal.3",
                        description: Text(String(localized: """
                        This gateway doesn't have this setting. Update Omnesis on the computer running it.
                        """))
                    )
                } else {
                    GatewayErrorView(context: "load the configuration", error: error) { Task { await model.load(store.admin) } }
                }
            } else {
                LoadingSkeleton(style: .cards, label: String(localized: "Loading config…")).page
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary)
        .navigationTitle("Advanced configuration")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(model.draft?.dirty == true)
        .toolbar {
            if model.draft?.dirty == true {
                ToolbarItem(placement: .cancellationAction) {
                    Button { leaving = true } label: { Label("Back", systemImage: "chevron.left") }.disabled(model.saving)
                }
            }
        }
        .safeAreaInset(edge: .bottom) { ConfigurationSaveBar(model: model) { review() } }
        .task { if model.schema == nil { await model.load(store.admin) } }
        .confirmationDialog("Discard changes?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Discard changes", role: .destructive) {
                model.discard()
                dismiss()
            }
            Button("Keep editing", role: .cancel) {}
        }
        .sheet(isPresented: $reviewing) { ConfigurationReviewView(model: model).omnesisColorScheme() }
    }

    private func review() {
        Task { reviewing = await model.prepareReview(store.admin) }
    }

    private func groups(_ schema: ConfigNode) -> some View {
        Section {
            ForEach(schema.editableChildren, id: \.key) { ConfigNodeRow(node: $0, path: [$0.key ?? ""], model: model, review: review) }
        }
        .groupedRows()
    }

    @ViewBuilder
    private func matches(_ schema: ConfigNode, _ draft: ConfigDraft) -> some View {
        let found = schema.settings(at: [], matching: search).filter { !setOnly || draft.overrides($0.node, at: $0.path) > 0 }
        if found.isEmpty {
            Section { GatewaySettingsNote(text: String(localized: "No settings match this view.")) }
                .groupedRows()
        }
        let grouped = Dictionary(grouping: found) { Array($0.path.dropLast()) }
        let order = found.map { Array($0.path.dropLast()) }.reduce(into: [ConfigDraft.Path]()) { if !$0.contains($1) { $0.append($1) } }
        ForEach(order, id: \.self) { group in
            Section {
                ForEach(grouped[group] ?? [], id: \.path) { ConfigNodeRow(node: $0.node, path: $0.path, model: model, review: review) }
            } header: {
                Text(verbatim: group.map(ConfigNode.humanize).joined(separator: " › "))
            }
            .groupedRows()
        }
    }
}

/// What the last read, save or change elsewhere means for the edits on screen.
@available(iOS 17.0, *)
private struct ConfigurationNotices: View {
    let model: ConfigurationModel
    let reload: () -> Void

    var body: some View {
        if let error = model.loadError { GatewaySettingsStaleNotice(error: error, retry: reload) }
        if let failure = model.failure { GatewaySettingsFailureRow(error: failure) }
        if !model.problems.isEmpty || model.changedElsewhere || model.savedCount != nil {
            Section {
                ForEach(model.problems.sorted { $0.key.lexicographicallyPrecedes($1.key) }, id: \.key) { path, message in
                    GatewaySettingsNote(
                        text: path.isEmpty ? message : "\(path.joined(separator: ".")): \(message)",
                        symbol: "exclamationmark.triangle.fill",
                        tint: Theme.danger
                    )
                }
                if model.changedElsewhere {
                    GatewaySettingsNote(
                        text: String(localized:
                            """
                            The configuration changed elsewhere while you had unsaved edits. Your edits were \
                            kept: review them against the latest version before saving.
                            """),
                        symbol: "exclamationmark.triangle.fill",
                        tint: Theme.warning
                    )
                }
                if model.savedCount != nil, model.draft?.dirty != true {
                    GatewaySettingsNote(text: String(localized: "Saved."), symbol: "checkmark.circle.fill", tint: Theme.success)
                }
            }
            .groupedRows()
        }
    }
}

/// The unsaved edits, and the way to save them, on every level of the editor.
@available(iOS 17.0, *)
private struct ConfigurationSaveBar: View {
    let model: ConfigurationModel
    let review: () -> Void

    var body: some View {
        if let draft = model.draft, draft.dirty {
            HStack {
                Text(draft.rejected.isEmpty
                    ? String(localized: "Unsaved changes: \(draft.changes.count.formatted())")
                    : String(localized: "Correct the highlighted settings first."))
                    .font(.footnote)
                    .foregroundStyle(draft.rejected.isEmpty ? Theme.textPrimary : Theme.danger)
                Spacer()
                Button("Review and save", action: review)
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.accent)
                    .disabled(!draft.canSave || model.saving)
            }
            .padding(Theme.Spacing.md)
            .background(Theme.bgPrimary)
        }
    }
}

/// One level of the configuration.
@available(iOS 17.0, *)
private struct ConfigGroupView: View {
    let node: ConfigNode
    let path: ConfigDraft.Path
    let model: ConfigurationModel
    let review: () -> Void
    @State private var newKey = ""

    var body: some View {
        Form {
            if let description = node.description { GatewaySettingsNote(text: description).listRowBackground(Color.clear) }
            if let entry = node.value?.first {
                record(entry)
            } else {
                Section {
                    ForEach(node.editableChildren, id: \.key) { child in
                        ConfigNodeRow(node: child, path: path + [child.key ?? ""], model: model, review: review)
                    }
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .navigationTitle(node.key == "*" ? path.last ?? "" : node.title)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) { ConfigurationSaveBar(model: model, review: review) }
    }

    @ViewBuilder
    private func record(_ entry: ConfigNode) -> some View {
        let keys = model.draft?.keys(at: path) ?? []
        if keys.isEmpty {
            Section { GatewaySettingsNote(text: String(localized: "No entries.")) }.groupedRows()
        }
        ForEach(keys, id: \.self) { key in
            Section {
                ConfigNodeRow(node: entry, path: path + [key], model: model, review: review)
                Button("Remove entry", role: .destructive) { model.draft?.clear(path + [key]) }
            } header: {
                Text(verbatim: key)
            }
            .groupedRows()
        }
        Section {
            HStack {
                TextField("New name", text: $newKey).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Add") {
                    model.draft?.set(entry.emptyValue, at: path + [newKey.trimmingCharacters(in: .whitespaces)])
                    newKey = ""
                }
                .buttonStyle(.borderless)
                .disabled(newKey.trimmingCharacters(in: .whitespaces).isEmpty
                    || keys.contains(newKey.trimmingCharacters(in: .whitespaces)))
            }
        }
        .groupedRows()
    }
}

/// One node: a link to its settings, or the setting itself.
@available(iOS 17.0, *)
private struct ConfigNodeRow: View {
    let node: ConfigNode
    let path: ConfigDraft.Path
    let model: ConfigurationModel
    let review: () -> Void

    var body: some View {
        if node.isGroup {
            NavigationLink {
                ConfigGroupView(node: node, path: path, model: model, review: review)
            } label: {
                let count = model.draft?.overrides(node, at: path) ?? 0
                HStack {
                    Text(node.key == "*" ? path.last ?? "" : node.title)
                    Spacer()
                    if model.problem(at: path) != nil {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.danger)
                    }
                    if count > 0 { Text(count.formatted()).foregroundStyle(Theme.textSecondary) }
                }
            }
        } else {
            ConfigSettingRow(node: node, path: path, model: model)
        }
    }
}

/// One setting: its value or the default it falls back to, and what it does.
@available(iOS 17.0, *)
private struct ConfigSettingRow: View {
    let node: ConfigNode
    let path: ConfigDraft.Path
    let model: ConfigurationModel
    @State private var text = ""

    private var value: JSONValue? {
        model.draft?.value(at: path)
    }

    private var title: String {
        node.key == "*" ? path.last ?? "" : node.title
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if node.sensitive {
                LabeledContent(title, value: value == nil ? String(localized: "Unset") : String(localized: "Kept on the gateway"))
            } else {
                switch node.kind {
                case "boolean": choice(["true", "false"])
                case "enum": choice(node.options ?? [])
                default: field
                }
            }
            if let description = node.description {
                Text(description).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            if value == nil, node.defaultValue == nil, let unset = node.unsetDescription {
                Text(unset).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            if let limits = node.limits { Text(limits).font(.footnote).foregroundStyle(Theme.textSecondary) }
            if model.draft?.rejected[path] != nil {
                Text(String(localized: "This setting does not take that value."))
                    .font(.footnote).foregroundStyle(Theme.danger)
            }
            if let problem = model.problem(at: path) { Text(problem).font(.footnote).foregroundStyle(Theme.danger) }
            if value != nil, node.key != "*", !node.sensitive {
                Button("Reset to default") {
                    model.draft?.clear(path)
                    text = ""
                }
                .font(.footnote)
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 2)
        .onAppear(perform: reset)
        .onChange(of: model.generation) { reset() }
    }

    private func reset() {
        text = model.draft?.rejected[path] ?? ConfigNode.text(value)
    }

    private func choice(_ options: [String]) -> some View {
        Picker(title, selection: Binding<String?>(
            get: { value.map(ConfigNode.text) },
            set: { picked in
                if let picked, let parsed = node.parse(picked) { model.draft?.set(parsed, at: path) } else { model.draft?.clear(path) }
            }
        )) {
            if node.key != "*" { Text(String(localized: "Default (\(name(ConfigNode.text(node.defaultValue))))")).tag(String?.none) }
            ForEach(options, id: \.self) { Text(verbatim: name($0)).tag(String?.some($0)) }
        }
    }

    private func name(_ option: String) -> String {
        guard node.kind == "boolean" else { return option.isEmpty ? "–" : option }
        return option == "true" ? String(localized: "On") : option == "false" ? String(localized: "Off") : "–"
    }

    private var field: some View {
        let list = node.kind == "stringArray"
        let fallback = ConfigNode.text(node.defaultValue)
        return VStack(alignment: .leading, spacing: 4) {
            Text(title)
            TextField(
                fallback.isEmpty ? String(localized: "Unset") : String(localized: "Default: \(fallback)"),
                text: $text,
                axis: list ? .vertical : .horizontal
            )
            .font(Theme.monospace(size: 14))
            .keyboardType(node.kind == "number" ? .numbersAndPunctuation : .default)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityLabel(title)
            .onChange(of: text) { _, typed in
                // Only what the owner typed: text put there from the draft is not an edit.
                if typed != (model.draft?.rejected[path] ?? ConfigNode.text(value)) { model.draft?.type(typed, for: node, at: path) }
            }
            if list { Text(String(localized: "one per line")).font(.caption).foregroundStyle(Theme.textSecondary) }
        }
    }
}

/// What saving will change, before it is written.
@available(iOS 17.0, *)
private struct ConfigurationReviewView: View {
    let model: ConfigurationModel
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ConfigurationReviewList(changes: model.draft?.changes ?? [])
                .navigationTitle("Review changes")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(model.saving ? "Saving…" : "Save") {
                            Task {
                                await model.save(store.admin)
                                dismiss()
                            }
                        }
                        .disabled(model.saving)
                    }
                }
        }
    }
}

@available(iOS 17.0, *)
struct ConfigurationReviewList: View {
    let changes: [ConfigDraft.Change]

    var body: some View {
        Form {
            ForEach(changes) { change in
                Section {
                    LabeledContent("Now", value: text(change.before))
                    LabeledContent("After saving", value: text(change.after))
                } header: {
                    Text(verbatim: change.path.map(ConfigNode.humanize).joined(separator: " › "))
                }
                .groupedRows()
            }
        }
        .groupedPage()
    }

    private func text(_ value: JSONValue?) -> String {
        guard let value else { return String(localized: "Default") }
        let text = ConfigNode.text(value)
        return text.isEmpty ? String(localized: "empty") : text
    }
}
#endif
