// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

// MARK: - Recent items

/// The newest items one source collected, newest first. Each opens in the reader.
struct DesktopSourceRecentPage: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let source: DesktopSource
    let name: String
    @State private var documents: [RecentDocument]?
    /// The last read failed.
    @State private var unavailable = false
    @State private var reading: DesktopDocumentSelection?

    init(source: DesktopSource, name: String, documents: [RecentDocument]? = nil) {
        self.source = source
        self.name = name
        _documents = State(initialValue: documents)
    }

    var body: some View {
        DesktopPage(title: "Recent items", subtitle: name) {
            if let documents {
                if documents.isEmpty {
                    DesktopEmptyState(
                        symbol: "tray",
                        title: "Nothing collected yet",
                        message: "Items appear here as soon as Omnesis collects them."
                    ) {}.accessibilityIdentifier("source-recent-empty")
                } else {
                    DesktopRowList(items: documents) { document in
                        DesktopListRow(
                            title: document.title.isEmpty ? "Untitled" : document.title,
                            detail: DesktopSourceText.date(document.sourceUpdatedAt ?? document.sourceCreatedAt)
                                .map { DesktopSourceText.relative($0) },
                            action: {
                                let selection = DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil)
                                if let navigator { navigator.open(.document(selection)) } else { reading = selection }
                            }
                        ) {
                            DesktopPreviewThumbnail(preview: document.preview, context: store.apiContext) { EmptyView() }
                        }.accessibilityIdentifier("source-recent-\(document.id)")
                    }
                }
            } else if unavailable {
                DesktopStatusCard(
                    kind: .off,
                    title: "Can’t reach your library right now",
                    message: "Omnesis keeps trying and updates this page when it’s back."
                ).accessibilityIdentifier("source-recent-unavailable")
            } else {
                DesktopLoadingRows(count: 4)
            }
        }
        .task(id: store.api.map(ObjectIdentifier.init)) { await keepLoaded() }
        .desktopPage(item: $reading) { selection in
            DesktopDocumentView(selection: selection, context: store.apiContext).environment(store)
        }
    }

    /// Reads the list and keeps it current while the page is open.
    private func keepLoaded() async {
        guard let api = store.api else { return }
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
        while !Task.isCancelled {
            let page = try? await client.recentItems(sourceId: source.id, limit: 50)
            guard !Task.isCancelled, store.api === api else { return }
            if let page {
                if case .documents(let items) = page.content { documents = items } else { documents = [] }
            }
            unavailable = page == nil
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }
}

// MARK: - Import history

/// A source's one-time import of older history: the form its descriptor describes, then the import's
/// progress until it finishes.
struct DesktopHistoryImportPage: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let source: DesktopSource
    let descriptor: DesktopDescriptor
    let spec: DesktopDescriptor.HistoryImport
    let api: DesktopAPI
    @State private var values: [String: String] = [:]
    @State private var run = DesktopHistoryImport()

    private var visible: [DesktopDescriptor.HistoryImport.Field] {
        DesktopHistoryImport.visible(spec.fields, values: values)
    }

    private var onThisMac: Bool {
        source.deviceId == api.connection.collectorDeviceId
    }

    private var computer: String {
        DesktopSourceText.computer(source.deviceId, devices: store.devices, localId: api.connection.collectorDeviceId)
    }

    var body: some View {
        DesktopPage(
            title: spec.label,
            subtitle: spec.description,
            icon: AnyView(DesktopIdentityIcon(art: descriptor.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            switch run.phase {
            case .editing, .starting:
                if let failure = run.failure {
                    DesktopStatusCard(kind: .failed, title: "The import didn’t start", message: failure)
                        .accessibilityIdentifier("history-import-error")
                }
                SourceFieldGroup {
                    ForEach(visible) { field in
                        SourceParameterField(param: field.parameter, value: binding(field.key), allowsFilePicker: onThisMac)
                    }
                    if !onThisMac {
                        Text(
                            "Paths are on \(DesktopSourceText.inSentence(computer)), which collects \(descriptor.name)."
                        )
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack {
                        Spacer()
                        Button("Start Import") { start() }.buttonStyle(DesktopButtonStyle(primary: true))
                            .keyboardShortcut(.defaultAction)
                            .disabled(run.phase == .starting || DesktopHistoryImport.missingRequired(spec.fields, values: values))
                            .accessibilityIdentifier("history-import-start")
                    }
                }
            case .running:
                DesktopStatusCard(
                    kind: .working, title: "Importing…", message: run.progressText,
                    progress: run.fraction.map { DesktopStatusProgress(fraction: $0) }
                )
                .accessibilityIdentifier("history-import-running")
                Text("You can leave this page. The import keeps going.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            case .finished:
                DesktopStatusCard(kind: .ready, title: "Import finished", message: run.summary) {
                    Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                }.accessibilityIdentifier("history-import-finished")
            case .failed:
                DesktopStatusCard(kind: .failed, title: "The import stopped", message: run.failure) {
                    Button("Try Again") { run.reset() }.buttonStyle(DesktopButtonStyle(primary: true))
                }.accessibilityIdentifier("history-import-failed")
            }
        }
        .onAppear {
            for field in spec.fields where field.type == "select" && values[field.key] == nil {
                if let first = field.options?.first { values[field.key] = first.value }
            }
        }
        .onDisappear { run.leave() }
    }

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { values[key] ?? "" }, set: { values[key] = $0 })
    }

    private func start() {
        let submitted = DesktopHistoryImport.submission(spec.fields, values: values)
        run.start(sourceId: source.id, values: submitted, api: api)
    }
}

/// One history import: starting it and following its progress.
@MainActor @Observable
final class DesktopHistoryImport {
    enum Phase { case editing, starting, running, finished, failed }

    private(set) var phase = Phase.editing
    private(set) var failure: String?
    private(set) var processed: Int?
    private(set) var total: Int?
    private(set) var detail: String?
    private(set) var summary: String?
    private var following: Task<Void, Never>?

    var fraction: Double? {
        guard let processed, let total, total > 0 else { return nil }
        return min(Double(processed) / Double(total), 1)
    }

    var progressText: String {
        if let detail, !detail.isEmpty { return detail }
        if let processed, let total, total > 0 { return "\(processed.formatted()) of \(total.formatted())" }
        if let processed { return "\(processed.formatted()) so far" }
        return "Omnesis is reading the history you chose."
    }

    /// The fields to show, given what the person chose so far.
    static func visible(
        _ fields: [DesktopDescriptor.HistoryImport.Field],
        values: [String: String]
    )
        -> [DesktopDescriptor.HistoryImport.Field] {
        fields.filter { field in field.when.map { values[$0.field] == $0.equals } ?? true }
    }

    static func missingRequired(_ fields: [DesktopDescriptor.HistoryImport.Field], values: [String: String]) -> Bool {
        visible(fields, values: values)
            .contains { $0.required == true && (values[$0.key] ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
    }

    /// The values of the fields that are shown; hidden branches send nothing.
    static func submission(_ fields: [DesktopDescriptor.HistoryImport.Field], values: [String: String]) -> [String: String] {
        var result: [String: String] = [:]
        for field in visible(fields, values: values) {
            if let value = values[field.key], !value.isEmpty { result[field.key] = value }
        }
        return result
    }

    func start(sourceId: String, values: [String: String], api: DesktopAPI) {
        guard phase == .editing else { return }
        phase = .starting
        failure = nil
        following = Task {
            do {
                struct Started: Decodable { let flowId: String }
                let started: Started = try await api.request(
                    "POST", "admin/sources/\(pathPart(sourceId))/import-history", body: ["values": values]
                )
                phase = .running
                try await follow(
                    api: api,
                    path: "admin/sources/\(pathPart(sourceId))/import-history/events?flowId=\(pathPart(started.flowId))"
                )
            } catch {
                guard !Task.isCancelled else { return }
                desktopLibraryLog.info("History import failed: \(String(describing: error), privacy: .private)")
                failure = phase == .starting
                    ? DesktopSourceText.plain(
                        error,
                        fallback: "Check the details above and that the computer collecting this source is on."
                    )
                    : "Omnesis lost track of the import. What it already imported stays in your library."
                phase = phase == .starting ? .editing : .failed
            }
        }
    }

    func reset() {
        following?.cancel()
        phase = .editing
        failure = nil
        processed = nil
        total = nil
        detail = nil
    }

    /// The import keeps running on the computer; the page only stops following it.
    func leave() {
        following?.cancel()
    }

    private func follow(api: DesktopAPI, path: String) async throws {
        var request = try api.authorizedRequest(path, accept: "text/event-stream")
        request.timeoutInterval = 3600
        let (bytes, response) = try await api.session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        for try await line in bytes.lines {
            guard line.hasPrefix("data:"), let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces).data(using: .utf8),
                  let event = try? JSONDecoder().decode(Event.self, from: data) else { continue }
            if apply(event) { return }
        }
        if phase == .running { throw URLError(.networkConnectionLost) }
    }

    private struct Event: Decodable {
        let type: String?
        let state: String?
        let processed: Int?
        let total: Int?
        let detail: String?
        let ok: Bool?
        let imported: Int?
        let merged: Int?
        let skipped: Int?
        let error: String?
        let errorMessage: String?
    }

    /// Applies one event; true once the import has finished either way.
    private func apply(_ event: Event) -> Bool {
        processed = event.processed ?? processed
        total = event.total ?? total
        detail = event.detail ?? detail
        if event.type == "complete" || event.state == "completed" || event.state == "error" {
            if event.ok == false || event.state == "error" {
                desktopLibraryLog.info("History import stopped: \(event.error ?? event.errorMessage ?? "", privacy: .private)")
                failure = "Check the details you entered and try again. What it already imported stays in your library."
                phase = .failed
            } else {
                let parts = [(event.imported, "imported"), (event.merged, "already there"), (event.skipped, "skipped")]
                    .compactMap { count, label in count.map { "\($0.formatted()) \(label)" } }
                summary = parts.isEmpty ? "Your older history is in your library." : parts.joined(separator: " · ")
                phase = .finished
            }
            return true
        }
        return false
    }
}

extension DesktopDescriptor.HistoryImport.Field {
    /// The same field as a setup parameter, so it renders with the setup form's controls.
    var parameter: DesktopDescriptor.Param {
        DesktopDescriptor.Param(
            name: key,
            label: label,
            type: type == "file" || type == "directory" ? "path" : type,
            required: required,
            placeholder: nil,
            help: help,
            options: options?.map { DesktopDescriptor.Param.Option(value: $0.value, label: $0.label) },
            scope: nil,
            pattern: nil,
            patternHint: nil,
            validateWhenEmpty: nil,
            provesLocalAvailabilityForAccount: nil,
            mustExist: type == "file" ? "file" : type == "directory" ? "directory" : nil
        )
    }
}
