// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The scheduled passes the Brain makes over the owner's data.
@available(iOS 17.0, *)
struct SweepsView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<SweepList>
    @State private var creating = false

    init(resource: GatewaySettingsResource<SweepList>? = nil) {
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        GatewaySettingsScaffold(
            title: "Sweeps",
            context: "load the sweeps",
            resource: resource,
            missing: "Sweeps run with the Brain, which is off on this gateway. Turn it on in Omnesis Lab.",
            read: { try await $0.sweeps() },
            content: sections
        )
        .toolbar {
            if resource.value != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button("New sweep", systemImage: "plus") { creating = true }
                }
            }
        }
        .sheet(isPresented: $creating) {
            SweepEditorView(draft: SweepDraft(), resource: resource).omnesisColorScheme()
        }
    }

    @ViewBuilder
    private func sections(_ value: SweepList) -> some View {
        Section {
            GatewaySettingsNote(text: String(localized:
                """
                Sweeps are scheduled passes the background agent makes over your corpus — each one a rhythm and a \
                paragraph saying what to look for.
                """))
            if value.laneEnabled == false {
                GatewaySettingsNote(
                    text: String(localized: """
                    Sweeps are switched off on this gateway, so nothing below runs. Turn them on in \
                    Configuration, under Brain.
                    """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            }
            ForEach(value.issues ?? [], id: \.file) { issue in
                GatewaySettingsNote(
                    text: String(localized: "\(issue.file) could not be loaded, so it is not running: \(issue.message)"),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.danger
                )
            }
            if let ids = value.digestWindowConflicts?.map(\.id), !ids.isEmpty {
                GatewaySettingsNote(
                    text: String(localized:
                        """
                        \(ids.joined(separator: ", ")) run while your morning brief is being written. It waits \
                        for the queue to go quiet, so it will arrive later and thinner. Give them a different \
                        time.
                        """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            }
        }
        .listRowBackground(Theme.bgSecondary)
        Section {
            ForEach(value.items) { sweep in
                NavigationLink {
                    SweepDetailView(id: sweep.id, resource: resource)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(sweep.name).foregroundStyle(sweep.enabled ? Theme.textPrimary : Theme.textSecondary)
                            Spacer()
                            if !sweep.enabled { Text(String(localized: "Off")).foregroundStyle(Theme.textSecondary) }
                        }
                        Text(verbatim: "\(sweep.origin) · \(sweep.schedule)").font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }
}

extension SweepList.Sweep {
    var origin: String {
        if hasSystemVersion != true { return String(localized: "Yours") }
        return modified == true ? String(localized: "Forked") : String(localized: "System")
    }

    var schedule: String {
        let every = days == 1 ? String(localized: "Every day") : String(localized: "Every \(days.formatted()) days")
        guard let at else { return every }
        return anchorExplicit == false
            ? String(localized: "\(every) at \(at) (auto)")
            : String(localized: "\(every) at \(at)")
    }
}

/// One sweep: what it looks for, what it has done, and changing it.
@available(iOS 17.0, *)
struct SweepDetailView: View {
    let id: String
    let resource: GatewaySettingsResource<SweepList>
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var editing: SweepDraft?
    @State private var confirming = false

    var body: some View {
        Form {
            if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
            if let sweep = resource.value?.items.first(where: { $0.id == id }) { sections(sweep) }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bgPrimary)
        .navigationTitle(resource.value?.items.first { $0.id == id }?.name ?? id)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { SweepEditorView(draft: $0, resource: resource).omnesisColorScheme() }
    }

    @ViewBuilder
    private func sections(_ sweep: SweepList.Sweep) -> some View {
        Section {
            Toggle("Enabled", isOn: Binding(get: { sweep.enabled }, set: { enabled in
                change { try await $0.setSweep(id: id, enabled: enabled) }
            }))
            .tint(Theme.accent)
            .disabled(resource.busy != nil)
            LabeledContent("Schedule", value: sweep.schedule)
            LabeledContent("Kind", value: sweep.origin)
        }
        .listRowBackground(Theme.bgSecondary)
        Section {
            Text(sweep.steeringPrompt ?? "").textSelection(.enabled)
            if sweep.editable {
                Button("Edit…") { editing = SweepDraft(sweep) }.disabled(resource.busy != nil)
            } else {
                Button("Fork to edit") {
                    change {
                        let next = try await $0.forkSweep(id: id)
                        editing = next.items.first { $0.id == id }.map(SweepDraft.init)
                        return next
                    }
                }
                .disabled(resource.busy != nil)
            }
        } header: {
            Text(String(localized: "What it looks for"))
        } footer: {
            if !sweep.editable {
                Text(String(localized: """
                This sweep ships with Omnesis, so its wording improves with each release. Fork it to make it \
                yours — from then on it keeps whatever you write, and a later release will not change it.
                """))
            }
        }
        .listRowBackground(Theme.bgSecondary)
        if let stats = sweep.stats { statistics(stats) }
        if sweep.editable { removal(sweep) }
    }

    private func statistics(_ stats: SweepList.Stats) -> some View {
        Section("So far") {
            LabeledContent("Runs", value: (stats.runs ?? 0).formatted())
            LabeledContent("Noted", value: (stats.observationsNoted ?? 0).formatted())
            LabeledContent("Opened", value: (stats.loopsCreated ?? 0).formatted())
            LabeledContent("Updated", value: (stats.loopsTouched ?? 0).formatted())
            LabeledContent("Notes", value: (stats.annotationsCreated ?? 0).formatted())
            LabeledContent("Tokens", value: ((stats.promptTokens ?? 0) + (stats.completionTokens ?? 0)).formatted())
            LabeledContent("Last run", value: gatewayTime(stats.lastRunAt) ?? String(localized: "never"))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func removal(_ sweep: SweepList.Sweep) -> some View {
        let reverts = sweep.hasSystemVersion == true
        return Section {
            Button(reverts ? "Revert to system" : "Delete", role: .destructive) { confirming = true }
                .disabled(resource.busy != nil)
                .confirmationDialog(
                    reverts ? "Revert to system?" : "Delete this sweep?", isPresented: $confirming, titleVisibility: .visible
                ) {
                    Button(reverts ? "Revert to system" : "Delete", role: .destructive) {
                        change {
                            try await $0.deleteSweepFile(id: id)
                        } then: {
                            if !reverts { dismiss() }
                        }
                    }
                } message: {
                    Text(reverts
                        ? "What you wrote is deleted, and the sweep Omnesis ships with this id runs again."
                        : "Its file is deleted and it stops running. This cannot be undone.")
                }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func change(_ action: @escaping (AdminClient) async throws -> SweepList, then: @escaping () -> Void = {}) {
        guard let admin = store.admin else { return }
        Task {
            if await resource.perform("sweep", { try await action(admin) }) { then() }
        }
    }
}

extension SweepDraft: Identifiable {}

/// Writes a new sweep, or changes one of the owner's.
@available(iOS 17.0, *)
struct SweepEditorView: View {
    @State var draft: SweepDraft
    let resource: GatewaySettingsResource<SweepList>
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var typedId = false
    @State private var showProblem = false

    var body: some View {
        NavigationStack {
            Form {
                if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
                Section {
                    TextField("Name", text: $draft.name)
                        .onChange(of: draft.name) { _, name in
                            if draft.isNew, !typedId { draft.id = SweepDraft.suggestedId(name) }
                        }
                    if draft.isNew {
                        TextField("Id", text: Binding(get: { draft.id }, set: {
                            draft.id = $0
                            typedId = true
                        }))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        if showProblem, draft.problem == .id {
                            GatewaySettingsNote(
                                text: String(localized: "Id must be lower-case letters, digits and hyphens, e.g. commitments-made."),
                                tint: Theme.danger
                            )
                        }
                    }
                    Toggle("Enabled", isOn: $draft.enabled).tint(Theme.accent)
                }
                .listRowBackground(Theme.bgSecondary)
                schedule
                Section("What to look for") {
                    TextEditor(text: $draft.steeringPrompt).frame(minHeight: 200)
                    if showProblem, draft.problem == .prompt {
                        GatewaySettingsNote(text: String(localized: "Say what this sweep should look for."), tint: Theme.danger)
                    }
                }
                .listRowBackground(Theme.bgSecondary)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bgPrimary)
            .navigationTitle(draft.isNew ? "New sweep" : "Sweep")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(resource.busy == nil ? "Save" : "Saving…") { save() }.disabled(resource.busy != nil)
                }
            }
            .interactiveDismissDisabled()
        }
    }

    private var schedule: some View {
        Section {
            Stepper(value: $draft.days, in: 1 ... 365) {
                Text(draft.days == 1
                    ? String(localized: "Every day")
                    : String(localized: "Every \(draft.days.formatted()) days"))
            }
            Toggle("Set the time", isOn: Binding(get: { draft.at != nil }, set: { draft.at = $0 ? "09:00" : nil }))
                .tint(Theme.accent)
            if draft.at != nil {
                DatePicker(
                    "At",
                    selection: Binding(get: { Self.time(draft.at) }, set: { draft.at = Self.text($0) }),
                    displayedComponents: .hourAndMinute
                )
            }
        } footer: {
            Text(String(localized: """
            Without a time Omnesis picks one, spread away from the other sweeps and clear of your morning brief. \
            Sweeps run one at a time, so sharing a time makes them queue.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func save() {
        showProblem = draft.problem != nil
        guard !showProblem, let admin = store.admin else { return }
        let sent = draft
        Task {
            if await resource.perform("sweep", { try await admin.saveSweep(sent) }) { dismiss() }
        }
    }

    /// The gateway's `HH:mm`, on an arbitrary day of this phone's calendar.
    static func time(_ at: String?) -> Date {
        let parts = (at ?? "09:00").split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 9, minute: parts.dropFirst().first ?? 0, second: 0, of: .now) ?? .now
    }

    static func text(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}
#endif
