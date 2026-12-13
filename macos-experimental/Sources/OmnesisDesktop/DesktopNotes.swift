// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

@MainActor @Observable
final class DesktopNotesModel {
    var notes: [NoteEntry] = []
    var loaded = false
    var failure: String?
    var saving = false
    var saveFailure: String?
    var justSaved = false
    /// Notes with an edit or a deletion on its way to the library.
    private(set) var changing: [String: Change] = [:]
    private var nextCursor: String?

    enum Change: Equatable { case editing, deleting }

    init(notes: [NoteEntry] = [], loaded: Bool = false) {
        self.notes = notes
        self.loaded = loaded
    }

    /// Notes still being transcribed or read refresh quickly; otherwise the list is calm.
    var refreshInterval: Duration {
        notes.contains { $0.shouldRefreshReceipt() } ? .seconds(4) : .seconds(30)
    }

    /// Notes grouped by the day they were told, newest first.
    var days: [(day: String, notes: [NoteEntry])] {
        var order: [String] = []
        var grouped: [String: [NoteEntry]] = [:]
        for note in notes {
            if grouped[note.day] == nil { order.append(note.day) }
            grouped[note.day, default: []].append(note)
        }
        return order.map { ($0, grouped[$0] ?? []) }
    }

    private static func client(_ api: DesktopAPI) -> NotesClient {
        NotesClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
    }

    func load(context: DesktopAPIContext) async {
        do {
            let page = try await context.perform { try await Self.client($0).history() }
            guard !Task.isCancelled else { return }
            notes = page.entries
            nextCursor = page.pageInfo.nextCursor
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            if notes.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "Your notes could not be loaded.") }
        }
        loaded = true
    }

    func loadMore(context: DesktopAPIContext) async {
        guard let cursor = nextCursor else { return }
        nextCursor = nil
        do {
            let page = try await context.perform { try await Self.client($0).history(cursor: cursor) }
            let known = Set(notes.map(\.id))
            notes += page.entries.filter { !known.contains($0.id) }
            nextCursor = page.pageInfo.nextCursor
        } catch {
            nextCursor = cursor
            desktopLibraryLog.error("Older notes could not be loaded: \(String(describing: error), privacy: .private)")
        }
    }

    /// Saves one note. The id makes a retry of the same note safe.
    func save(text: String, id: String, deviceId: String?, context: DesktopAPIContext) async -> Bool {
        saving = true
        saveFailure = nil
        defer { saving = false }
        do {
            let now = Date()
            let zone = TimeZone.current
            let entry = try await context.perform { api in
                try await Self.client(api).createNote(
                    id: id,
                    text: text,
                    capturedAt: now,
                    capturedTimeZoneId: zone.identifier,
                    capturedUtcOffsetSeconds: zone.secondsFromGMT(for: now),
                    surface: DesktopNotesView.surface,
                    deviceId: deviceId
                )
            }
            notes.removeAll { $0.id == entry.id }
            notes.insert(entry, at: 0)
            justSaved = true
            return true
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return false }
            saveFailure = DesktopPlainFailure.message(error, fallback: "Your note was not saved. Try again.")
            return false
        }
    }

    func edit(_ note: NoteEntry, text: String, context: DesktopAPIContext) async -> Bool {
        guard changing[note.id] == nil else { return false }
        changing[note.id] = .editing
        defer { changing[note.id] = nil }
        do {
            let updated = try await context.perform { try await Self.client($0).editNote(id: note.id, text: text) }
            if let index = notes.firstIndex(where: { $0.id == note.id }) { notes[index] = updated }
            failure = nil
            return true
        } catch {
            failure = DesktopPlainFailure.message(error, fallback: "Your change was not saved. Try again.")
            return false
        }
    }

    func delete(_ note: NoteEntry, context: DesktopAPIContext) async {
        guard changing[note.id] == nil else { return }
        changing[note.id] = .deleting
        defer { changing[note.id] = nil }
        do {
            try await context.perform { try await Self.client($0).deleteNote(id: note.id) }
            notes.removeAll { $0.id == note.id }
            failure = nil
        } catch {
            failure = DesktopPlainFailure.message(error, fallback: "This note could not be deleted. Try again.")
        }
    }
}

/// Tell Omnesis: write or dictate something to remember, and see what Omnesis did with recent notes.
struct DesktopNotesView: View {
    static let surface = "macos-app"
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var model: DesktopNotesModel
    @State private var draft = ""
    @State private var draftID = UUID().uuidString
    /// The text last sent under `draftID` without a confirmed save; retrying it reuses the id.
    @State private var unconfirmedText: String?
    @State private var editing: String?
    @State private var editText = ""
    @State private var deleting: NoteEntry?
    @FocusState private var composerFocused: Bool

    @MainActor init(model: DesktopNotesModel? = nil) {
        _model = State(initialValue: model ?? DesktopNotesModel())
    }

    private var context: DesktopAPIContext? {
        store.apiContext
    }

    private var trimmedDraft: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        DesktopPage(title: "Tell Omnesis", subtitle: "Write down anything you want Omnesis to remember. It becomes part of your library.") {
            composer
            if let failure = model.failure { DesktopInlineFailure(message: failure) }
            if !model.loaded {
                DesktopLoadingRows(count: 3)
            } else if model.notes.isEmpty, model.failure == nil {
                DesktopEmptyState(
                    symbol: "text.bubble",
                    title: "No notes yet",
                    message: "Try “Maya’s flight lands Friday at 6” or “The spare key is in the blue drawer”."
                )
            } else {
                ForEach(model.days, id: \.day) { group in
                    DesktopSection(title: dayTitle(group.day)) {
                        DesktopRowList(items: group.notes) { note in noteRow(note) }
                    }
                }
            }
        }
        .confirmationDialog("Delete this note?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { note in
            Button("Delete", role: .destructive) { context?.run { scope in await model.delete(note, context: scope) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Omnesis forgets what this note told it.")
        }
        .task(id: store.apiContextEpoch) {
            guard let context else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.load(context: context)
                do { try await Task.sleep(for: model.refreshInterval) } catch { break }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { context?.run { scope in await model.load(context: scope) } } }
        .onAppear { composerFocused = true }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topLeading) {
                if draft.isEmpty {
                    Text("What should Omnesis remember?").font(.system(size: 15)).foregroundStyle(DesktopTheme.tertiary)
                        .padding(.horizontal, 5).padding(.top, 1).allowsHitTesting(false).accessibilityHidden(true)
                }
                TextEditor(text: $draft).font(.system(size: 15)).scrollContentBackground(.hidden)
                    .focused($composerFocused).frame(minHeight: 72, maxHeight: 180)
                    .accessibilityLabel("What should Omnesis remember?").accessibilityIdentifier("notes-composer")
            }
            .padding(DesktopDesignTokens.Space.medium)
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Button {
                    composerFocused = true
                    // Starts macOS dictation in the focused field; the person's speech becomes text there.
                    DispatchQueue.main.async { NSApp.sendAction(Selector(("startDictation:")), to: nil, from: nil) }
                } label: { Label("Dictate", systemImage: "mic") }
                    .buttonStyle(DesktopButtonStyle()).help("Speak your note")
                    .accessibilityIdentifier("notes-dictate")
                if model.justSaved, draft.isEmpty {
                    Label("Saved", systemImage: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success)
                        .font(DesktopDesignTokens.Typography.secondary.weight(.medium)).transition(.opacity)
                } else if let failure = model.saveFailure {
                    Label(failure, systemImage: DesktopStatusKind.failed.symbol).foregroundStyle(DesktopTheme.danger)
                        .font(DesktopDesignTokens.Typography.secondary).lineLimit(2)
                }
                Spacer()
                Button(action: save) {
                    if model.saving {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            ProgressView().controlSize(.small)
                            Text("Saving…")
                        }
                    } else {
                        Text(model.saveFailure == nil ? "Save note" : "Try again")
                    }
                }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(trimmedDraft.isEmpty || model.saving || context == nil)
                    .accessibilityIdentifier("notes-save")
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
            .background(DesktopTheme.surface)
        }
        .background(DesktopTheme.elevated)
        .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
            .strokeBorder(composerFocused ? DesktopTheme.accent.opacity(0.6) : DesktopTheme.border))
        .onChange(of: draft) {
            if !draft.isEmpty { model.justSaved = false }
            // Different words make a different note: the id sent with the earlier text stays with it.
            if let unconfirmedText, trimmedDraft != unconfirmedText {
                self.unconfirmedText = nil
                draftID = UUID().uuidString
            }
        }
    }

    private func save() {
        guard let context, !trimmedDraft.isEmpty, !model.saving else { return }
        let text = trimmedDraft, id = draftID
        let deviceId = store.api?.connection.collectorDeviceId
        context.run { scope in
            let saved = await model.save(text: text, id: id, deviceId: deviceId, context: scope)
            guard draftID == id else { return }
            if saved {
                // Words typed while the note was saving stay in the composer as the next note.
                if trimmedDraft == text { draft = "" }
                unconfirmedText = nil
                draftID = UUID().uuidString
            } else if trimmedDraft == text {
                unconfirmedText = text
            } else {
                draftID = UUID().uuidString
            }
        }
    }

    @ViewBuilder
    private func noteRow(_ note: NoteEntry) -> some View {
        if editing == note.id {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                TextEditor(text: $editText).font(DesktopDesignTokens.Typography.body).scrollContentBackground(.hidden)
                    .frame(minHeight: 60, maxHeight: 160).padding(6)
                    .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                HStack {
                    Spacer()
                    Button("Cancel") { editing = nil }.buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
                    let saving = model.changing[note.id] == .editing
                    Button {
                        let text = editText.trimmingCharacters(in: .whitespacesAndNewlines)
                        context?.run { scope in if await model.edit(note, text: text, context: scope) { editing = nil } }
                    } label: {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            if saving { ProgressView().controlSize(.small) }
                            Text(saving ? "Saving…" : "Save")
                        }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(saving || editText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("notes-edit-save")
                }
            }.padding(DesktopDesignTokens.Space.medium)
        } else {
            DesktopNoteRow(note: note, deleting: model.changing[note.id] == .deleting) {
                editText = note.text
                editing = note.id
            } delete: { deleting = note }
        }
    }

    private func dayTitle(_ day: String) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.calendar = Calendar(identifier: .gregorian)
        guard let date = formatter.date(from: day) else { return day }
        return DesktopFriendlyDate.day(date)
    }
}

struct DesktopNoteRow: View {
    let note: NoteEntry
    var deleting = false
    let edit: () -> Void
    let delete: () -> Void

    private var status: (DesktopStatusKind, String)? {
        if note.transcription == "pending" { return (.working, "Transcribing") }
        guard let agent = note.agent else { return nil }
        switch agent.state {
        case "pending": return (.working, "Waiting")
        case "running": return (.working, "Reading")
        case "done": return (.ready, "Read")
        case "failed": return (.failed, "Not read")
        default: return nil
        }
    }

    private var origin: String? {
        if note.surface == DesktopNotesView.surface { return "This Mac" }
        return note.surface == nil ? nil : note.surfaceLabel
    }

    var body: some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            VStack(alignment: .leading, spacing: 6) {
                Text(note.text).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
                    .lineLimit(4).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                if let receipt = note.agent?.receipt, !receipt.text.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "sparkles").foregroundStyle(DesktopTheme.accent).font(.system(size: 11)).padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(receipt.text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Text([DesktopFriendlyDate.parse(note.capturedAt).map { $0.formatted(date: .omitted, time: .shortened) }, origin]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
            }
            Spacer(minLength: DesktopDesignTokens.Space.small)
            if deleting {
                ProgressView().controlSize(.small).accessibilityLabel("Deleting")
            } else {
                if let status { DesktopStatusBadge(kind: status.0, label: status.1, compact: true) }
                DesktopRowMenu(label: "Note actions") {
                    Button("Edit…", action: edit)
                    Button("Delete…", role: .destructive, action: delete)
                }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .contextMenu {
            if !deleting {
                Button("Edit…", action: edit)
                Button("Delete…", role: .destructive, action: delete)
            }
        }
    }
}
