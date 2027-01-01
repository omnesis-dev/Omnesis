// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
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
    private var revision = 0
    private var pageDepth = 1
    private(set) var refreshing = false
    private(set) var loadingMore = false
    private(set) var olderFailure: String?
    var canLoadMore: Bool { nextCursor != nil }
    var editing: String? {
        didSet { editFailure = nil }
    }
    /// Why the note being edited was not saved.
    private(set) var editFailure: String?
    var editText = ""
    var draft = "" {
        didSet { if !draft.isEmpty { justSaved = false } }
    }

    var trimmedDraft: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// How many characters the library takes in one note, counted as it counts them.
    static let limit = 8192

    /// Says that a note is longer than the library takes, and by how much; nil when it fits.
    static func tooLong(_ text: String) -> String? {
        let length = text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
        guard length > limit else { return nil }
        return "A note can have \(limit.formatted()) characters. This one has \(length.formatted())."
    }

    /// Preserve both identity and capture time when the reply to a write was lost.
    struct Submission {
        let text: String
        let id = UUID().uuidString
        let capturedAt = Date()
        let zone = TimeZone.current
    }
    private var pending: Submission?
    var previousFailure: Submission? {
        guard !saving, let pending, pending.text != trimmedDraft else { return nil }
        return pending
    }

    fileprivate func discardPrevious(id: String) {
        guard previousFailure?.id == id else { return }
        pending = nil
        saveFailure = nil
    }

    /// What was written here and is not known to be saved.
    struct Unsent {
        fileprivate let draft: String
        fileprivate let pending: Submission?
        fileprivate let editing: String?
        fileprivate let editText: String
    }

    var unsent: Unsent? {
        guard !trimmedDraft.isEmpty || pending != nil || editing != nil else { return nil }
        return Unsent(draft: draft, pending: pending, editing: editing, editText: editText)
    }

    /// Goes on with what was being written on an earlier connection to the same library. A note whose
    /// reply was lost keeps its identity, so saving it again cannot store it twice.
    func resume(_ unsent: Unsent) {
        draft = unsent.draft
        pending = unsent.pending
        editing = unsent.editing
        editText = unsent.editText
    }

    func retire() {
        revision += 1
        draft = ""
        justSaved = false
        pending = nil
        editing = nil
        editText = ""
        notes = []
        nextCursor = nil
        saveFailure = nil
        olderFailure = nil
        failure = nil
    }

    enum Change: Equatable { case editing, deleting }

    init(notes: [NoteEntry] = [], loaded: Bool = false, nextCursor: String? = nil) {
        self.notes = notes
        self.loaded = loaded
        self.nextCursor = nextCursor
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
        NotesClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
    }

    /// A missing first page must offer a retry instead of leaving the composer above placeholders.
    private static func firstPage(_ client: NotesClient, timeout: Duration) async throws -> NotesHistoryPage {
        try await withThrowingTaskGroup(of: NotesHistoryPage.self) { group in
            group.addTask { try await client.history() }
            group.addTask {
                try await Task.sleep(for: timeout)
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            guard let page = try await group.next() else { throw CancellationError() }
            return page
        }
    }

    func load(context: DesktopAPIContext, refreshOlder: Bool = false, firstPageTimeout: Duration = .seconds(12)) async {
        guard context.notes === self, context.isCurrent, !refreshing, !loadingMore else { return }
        refreshing = true
        defer { refreshing = false }
        let started = revision
        do {
            let awaitingFirstPage = !loaded || failure != nil
            var page = try await context.perform { api in
                let client = Self.client(api)
                if awaitingFirstPage { return try await Self.firstPage(client, timeout: firstPageTimeout) }
                return try await client.history()
            }
            guard started == revision, context.isCurrent, !Task.isCancelled else { return }
            var entries = page.entries
            var seen = Set(entries.map(\.id))
            // Poll just the head while reading. After returning, reconcile remote edits and
            // removals through the same depth the person opened, never the entire archive.
            var pages = 1
            while page.pageInfo.hasMore, let cursor = page.pageInfo.nextCursor, pages < pageDepth {
                if !refreshOlder, let boundary = page.entries.last, notes.contains(where: { $0.id == boundary.id }) { break }
                page = try await context.perform { try await Self.client($0).history(cursor: cursor) }
                guard started == revision, context.isCurrent, !Task.isCancelled else { return }
                entries += page.entries.filter { seen.insert($0.id).inserted }
                pages += 1
            }
            // Keep the tail and its cursor when new notes push older ones off a page.
            if page.pageInfo.hasMore, let boundary = page.entries.last,
               let index = notes.firstIndex(where: { $0.id == boundary.id }), index + 1 < notes.count {
                entries += notes.dropFirst(index + 1).filter { !seen.contains($0.id) }
            } else {
                nextCursor = page.pageInfo.nextCursor
                pageDepth = pages
                olderFailure = nil
            }
            if let editing, !entries.contains(where: { $0.id == editing }), let original = notes.first(where: { $0.id == editing }) {
                // Keep the in-progress edit available to copy or cancel after remote removal.
                entries.append(original)
            }
            notes = entries
            failure = nil
        } catch {
            guard started == revision, context.isCurrent, !Task.isCancelled else { return }
            if notes.isEmpty { failure = DesktopPlainFailure.message(error, fallback: "Your notes could not be loaded.") }
        }
        loaded = true
    }

    func loadMore(context: DesktopAPIContext) async {
        guard context.notes === self, context.isCurrent, let cursor = nextCursor, !loadingMore else { return }
        // The user asking for history takes precedence over an older poll.
        revision += 1
        loadingMore = true
        olderFailure = nil
        defer { loadingMore = false }
        do {
            let page = try await context.perform { try await Self.client($0).history(cursor: cursor) }
            guard context.isCurrent, !Task.isCancelled else { return }
            var known = Set(notes.map(\.id))
            let additions = page.entries.filter { known.insert($0.id).inserted }
            notes += additions
            pageDepth += 1
            nextCursor = page.pageInfo.nextCursor == cursor ? nil : page.pageInfo.nextCursor
        } catch {
            guard context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            olderFailure = "Older notes couldn’t be loaded. Try again."
        }
    }

    func save(text submittedText: String? = nil, context: DesktopAPIContext) async {
        let text = submittedText ?? trimmedDraft
        guard context.notes === self, context.isCurrent, !text.isEmpty, Self.tooLong(text) == nil, !saving else { return }
        // Typing while a request is in flight must never let the new draft evict a failed write.
        guard pending == nil || pending?.text == text else { return }
        let submitted = pending ?? Submission(text: text)
        pending = submitted
        saving = true
        saveFailure = nil
        defer { saving = false }
        do {
            let entry = try await context.perform { api in
                try await Self.client(api).createNote(
                    id: submitted.id,
                    text: text,
                    capturedAt: submitted.capturedAt,
                    capturedTimeZoneId: submitted.zone.identifier,
                    capturedUtcOffsetSeconds: submitted.zone.secondsFromGMT(for: submitted.capturedAt),
                    surface: DesktopNotesView.surface,
                    deviceId: api.connection.collectorDeviceId
                )
            }
            guard context.isCurrent else { return }
            revision += 1
            pending = nil
            loaded = true
            notes.removeAll { $0.id == entry.id }
            notes.insert(entry, at: 0)
            if trimmedDraft == text {
                draft = ""
                justSaved = true
            }
        } catch {
            guard context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            saveFailure = DesktopPlainFailure.message(error, fallback: "Your note was not saved. Try again.")
        }
    }

    func edit(_ note: NoteEntry, text: String, context: DesktopAPIContext) async -> Bool {
        guard context.notes === self, context.isCurrent, changing[note.id] == nil else { return false }
        changing[note.id] = .editing
        editFailure = nil
        defer { changing[note.id] = nil }
        do {
            let updated = try await context.perform { try await Self.client($0).editNote(id: note.id, text: text) }
            guard context.isCurrent else { return false }
            revision += 1
            if let index = notes.firstIndex(where: { $0.id == note.id }) { notes[index] = updated }
            return true
        } catch {
            guard context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return false }
            editFailure = DesktopPlainFailure.message(error, fallback: "Your change was not saved. Try again.")
            return false
        }
    }

    func delete(_ note: NoteEntry, context: DesktopAPIContext) async {
        guard context.notes === self, context.isCurrent, changing[note.id] == nil else { return }
        changing[note.id] = .deleting
        defer { changing[note.id] = nil }
        do {
            try await context.perform { try await Self.client($0).deleteNote(id: note.id) }
            guard context.isCurrent else { return }
            revision += 1
            notes.removeAll { $0.id == note.id }
            failure = nil
        } catch {
            guard context.isCurrent, !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This note could not be deleted. Try again.")
        }
    }
}

/// Tell Omnesis: write or dictate something to remember, and see what Omnesis did with recent notes.
struct DesktopNotesView: View {
    static let surface = "macos-app"
    @Environment(\.scenePhase) private var scenePhase
    @Bindable private var model: DesktopNotesModel
    private let context: DesktopAPIContext?
    @State private var deleting: NoteEntry?
    @State private var discardingID: String?
    @FocusState private var composerFocused: Bool

    @MainActor init(context: DesktopAPIContext? = nil, model: DesktopNotesModel? = nil) {
        self.context = context
        self.model = context?.notes ?? model ?? DesktopNotesModel()
    }

    var body: some View {
        DesktopPage(title: "Tell Omnesis", subtitle: "Write down anything you want Omnesis to remember. It becomes part of your library.") {
            composer
            if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(context: scope, refreshOlder: true) }
                }
                .disabled(context == nil || model.refreshing || model.loadingMore)
            }
            if !model.loaded || (model.refreshing && model.notes.isEmpty && model.failure != nil) {
                DesktopLoadingRows(count: 3, style: .cards)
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
            if let failure = model.olderFailure { DesktopInlineFailure(message: failure) }
            if model.loadingMore { DesktopLoadingRows(count: 1, style: .cards) }
            if model.canLoadMore {
                Button(model.loadingMore ? "Loading older notes…" : "Show Older Notes") {
                    context?.run { scope in await model.loadMore(context: scope) }
                }
                .buttonStyle(DesktopButtonStyle())
                .disabled(model.loadingMore)
                .accessibilityIdentifier("notes-load-more")
            }
        }
        .confirmationDialog("Delete this note?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { note in
            Button("Delete", role: .destructive) { context?.run { scope in await model.delete(note, context: scope) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Omnesis forgets what this note told it.")
        }
        .task(id: context?.id) {
            guard let context else { return }
            // The first read belongs to the library. Navigating away and back while it's
            // in flight must not cancel it and leave the new view waiting for the next poll.
            await context.run { scope in await model.load(context: scope, refreshOlder: true) }?.value
            while !Task.isCancelled, context.isCurrent {
                do { try await Task.sleep(for: model.refreshInterval) } catch { break }
                await model.load(context: context)
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active { context?.run { scope in await model.load(context: scope, refreshOlder: true) } }
        }
        .onAppear { composerFocused = model.editing == nil }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topLeading) {
                if model.draft.isEmpty {
                    Text("What should Omnesis remember?").font(.system(size: 15)).foregroundStyle(DesktopTheme.tertiary)
                        .padding(.horizontal, 5).padding(.top, 1).allowsHitTesting(false).accessibilityHidden(true)
                }
                TextEditor(text: $model.draft).font(.system(size: 15)).scrollContentBackground(.hidden)
                    .focused($composerFocused).frame(minHeight: 72, maxHeight: 180)
                    .accessibilityLabel("What should Omnesis remember?").accessibilityIdentifier("notes-composer")
            }
            .padding(DesktopDesignTokens.Space.medium)
            if let problem = DesktopNotesModel.tooLong(model.draft) {
                tooLong(problem).padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, DesktopDesignTokens.Space.small)
            }
            if let previous = model.previousFailure {
                previousNote(previous)
            }
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Button {
                    composerFocused = true
                    // Starts macOS dictation in the focused field; the person's speech becomes text there.
                    DispatchQueue.main.async {
                        guard context?.isCurrent == true, composerFocused else { return }
                        NSApp.sendAction(Selector(("startDictation:")), to: nil, from: nil)
                    }
                } label: { Label("Dictate", systemImage: "mic") }
                    .buttonStyle(DesktopButtonStyle()).help("Speak your note")
                    .accessibilityIdentifier("notes-dictate")
                if model.justSaved, model.draft.isEmpty {
                    Label("Saved", systemImage: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success)
                        .font(DesktopDesignTokens.Typography.secondary.weight(.medium)).transition(.opacity)
                } else if model.previousFailure == nil, let failure = model.saveFailure {
                    Label(failure, systemImage: DesktopStatusKind.failed.symbol).foregroundStyle(DesktopTheme.danger)
                        .font(DesktopDesignTokens.Typography.secondary).lineLimit(2)
                }
                Spacer()
                Button {
                    let text = model.trimmedDraft
                    context?.run { scope in await model.save(text: text, context: scope) }
                } label: {
                    if model.saving {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            DesktopActivityIndicator().controlSize(.small)
                            Text("Saving…")
                        }
                    } else {
                        Text(model.saveFailure == nil || model.previousFailure != nil ? "Save Note" : "Try Again")
                    }
                }
                .buttonStyle(DesktopButtonStyle(primary: true))
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(model.trimmedDraft.isEmpty || DesktopNotesModel.tooLong(model.draft) != nil || model.saving
                    || model.previousFailure != nil || context == nil)
                .accessibilityIdentifier("notes-save")
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
            .background(DesktopTheme.surface)
        }
        .background(DesktopTheme.elevated)
        .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
            .strokeBorder(composerFocused ? DesktopTheme.accent.opacity(0.6) : DesktopTheme.border))
    }

    private func tooLong(_ problem: String) -> some View {
        Label(problem, systemImage: DesktopStatusKind.failed.symbol).foregroundStyle(DesktopTheme.danger)
            .font(DesktopDesignTokens.Typography.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func previousNote(_ previous: DesktopNotesModel.Submission) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            VStack(alignment: .leading, spacing: 2) {
                Text("The previous note may not have saved").font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text(previous.text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(1).privacySensitive()
            }
            Spacer()
            Button("Discard…") { discardingID = previous.id }
                .buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("notes-discard-previous")
            Button("Retry Previous Note") {
                context?.run { scope in
                    guard model.previousFailure?.id == previous.id else { return }
                    await model.save(text: previous.text, context: scope)
                }
            }
            .buttonStyle(DesktopButtonStyle(primary: true))
            .accessibilityIdentifier("notes-retry-previous")
        }
        .padding(DesktopDesignTokens.Space.medium)
        .background(DesktopTheme.surface)
        .confirmationDialog(
            "Discard the previous note from this Mac?",
            isPresented: Binding(get: { discardingID != nil }, set: { if !$0 { discardingID = nil } }),
            titleVisibility: .visible,
            presenting: discardingID
        ) { id in
            Button("Discard Previous Note", role: .destructive) { model.discardPrevious(id: id) }
                .accessibilityIdentifier("notes-confirm-discard")
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("You’ll keep your current draft. If the previous note reached your library, it will stay there.")
        }
    }

    @ViewBuilder
    private func noteRow(_ note: NoteEntry) -> some View {
        if model.editing == note.id {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                TextEditor(text: $model.editText).font(DesktopDesignTokens.Typography.body).scrollContentBackground(.hidden)
                    .frame(minHeight: 60, maxHeight: 160).padding(6)
                    .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                if let problem = DesktopNotesModel.tooLong(model.editText) { tooLong(problem) }
                if let failure = model.editFailure { DesktopInlineFailure(message: failure).accessibilityIdentifier("notes-change-failed") }
                HStack {
                    Spacer()
                    let saving = model.changing[note.id] == .editing
                    Button("Cancel") {
                        model.editing = nil
                        model.editText = ""
                    }
                    .disabled(saving).buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
                    Button {
                        let text = model.editText.trimmingCharacters(in: .whitespacesAndNewlines)
                        context?.run { scope in
                            if await model.edit(note, text: text, context: scope), model.editing == note.id,
                               model.editText.trimmingCharacters(in: .whitespacesAndNewlines) == text {
                                model.editing = nil
                                model.editText = ""
                            }
                        }
                    } label: {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            if saving { DesktopActivityIndicator().controlSize(.small) }
                            Text(saving ? "Saving…" : "Save")
                        }
                    }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(saving || model.editText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        || DesktopNotesModel.tooLong(model.editText) != nil)
                    .accessibilityIdentifier("notes-edit-save")
                }
            }.padding(DesktopDesignTokens.Space.medium)
        } else {
            DesktopNoteRow(note: note, context: context, deleting: model.changing[note.id] == .deleting, canEdit: model.editing == nil) {
                model.editText = note.text
                model.editing = note.id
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
    var context: DesktopAPIContext?
    var deleting = false
    let canEdit: Bool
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

    /// The Mac app a note was told to is "This Mac" only for the device this one signs in or collects as.
    static func origin(_ note: NoteEntry, connection: DesktopConnection?) -> String? {
        guard note.surface != nil else { return nil }
        let ours = [connection?.deviceId, connection?.collectorDeviceId].compactMap { $0 }
        if note.surface == DesktopNotesView.surface, let device = note.deviceId, ours.contains(device) { return "This Mac" }
        return note.surfaceLabel
    }

    /// A voice note has no words of its own until they are written down.
    private var transcribing: Bool { note.transcription == "pending" }

    @ViewBuilder private var actions: some View {
        Button("Edit…", action: edit).disabled(!canEdit || transcribing)
        Button("Copy") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(note.text, forType: .string)
        }
        .disabled(note.annotation?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false || transcribing)
        Button("Delete…", role: .destructive, action: delete)
    }

    var body: some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            VStack(alignment: .leading, spacing: 6) {
                if transcribing {
                    Text("Voice note").font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
                } else if let text = note.annotation {
                    DesktopNoteText(id: note.id, text: text)
                }
                if note.cameFromShareSheet { DesktopSharedItems(noteID: note.id, context: context) }
                if let receipt = note.agent?.receipt, !receipt.text.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "sparkles").foregroundStyle(DesktopTheme.accent).font(.system(size: 11)).padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(receipt.text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Text([DesktopFriendlyDate.parse(note.capturedAt).map { $0.formatted(date: .omitted, time: .shortened) },
                      Self.origin(note, connection: context?.api.connection)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
            }
            Spacer(minLength: DesktopDesignTokens.Space.small)
            if deleting {
                DesktopActivityIndicator().controlSize(.small).accessibilityLabel("Deleting")
            } else {
                if let status { DesktopStatusBadge(kind: status.0, label: status.1, compact: true) }
                DesktopRowMenu(label: "Note actions") { actions }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .contextMenu {
            if !deleting { actions }
        }
    }
}

/// What a note says, folded after four lines when it goes on, with a way to read the rest.
private struct DesktopNoteText: View {
    let id: String
    let text: String
    @State private var open = false
    @State private var folded: CGFloat = 0
    @State private var whole: CGFloat = 0

    private var words: some View {
        Text(text).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
            .fixedSize(horizontal: false, vertical: true)
    }

    var body: some View {
        words.lineLimit(open ? nil : 4).textSelection(.enabled)
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { if !open { folded = $0 } }
            .background(alignment: .topLeading) {
                words.hidden().onGeometryChange(for: CGFloat.self, of: \.size.height) { whole = $0 }
            }
        if whole > folded + 1 {
            Button(open ? "Show Less" : "Show More") { open.toggle() }
                .buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("notes-note-" + id)
        }
    }
}
