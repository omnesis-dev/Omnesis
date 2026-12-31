// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One direct-read session's transcript: every call the assistant made, oldest first, and each
/// call's recorded arguments and result on request.
@MainActor @Observable
final class DesktopDirectSessionModel {
    private(set) var events: [DirectAuditEventSummary] = []
    private(set) var loaded = false
    private(set) var failure: String?
    /// Each opened call's recorded payload, or why it could not be read.
    private(set) var payloads: [String: Result<DirectAuditEventDetail, DesktopAPIError>] = [:]
    private(set) var reading: Set<String> = []

    init(events: [DirectAuditEventSummary] = [], loaded: Bool = false) {
        self.events = events
        self.loaded = loaded
    }

    func load(sessionId: String, context: DesktopAPIContext) async {
        do {
            let events = try await context.perform {
                try await DesktopApprovalCenter.privacy($0).listDirectSessionEvents(
                    sessionId: sessionId,
                    limit: AuditTimelineModel.directLimit
                )
            }
            self.events = events.sorted { ($0.sequence, $0.createdAt) < ($1.sequence, $1.createdAt) }
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            failure = DesktopPlainFailure.message(error, fallback: "This session’s calls could not be read.")
        }
        loaded = true
    }

    /// Reads one call's recorded arguments and result, once.
    func readPayload(_ eventId: String, context: DesktopAPIContext) async {
        if case .success? = payloads[eventId] { return }
        guard !reading.contains(eventId) else { return }
        reading.insert(eventId)
        defer { reading.remove(eventId) }
        do {
            let detail = try await context.perform { try await DesktopApprovalCenter.privacy($0).getDirectEvent(id: eventId) }
            payloads[eventId] = .success(detail)
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            payloads[eventId] = .failure(.message(DesktopPlainFailure.message(error, fallback: "This call’s record could not be read.")))
        }
    }

    func delete(sessionId: String, context: DesktopAPIContext) async throws {
        do {
            try await context.perform { try await DesktopApprovalCenter.privacy($0).deleteDirectSession(id: sessionId) }
        } catch {
            throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "This transcript could not be deleted. Try again."))
        }
    }

    /// What a call's record says, as the raw view shows it.
    enum Record: Equatable {
        /// The record was larger than what is kept: only its size was recorded.
        case truncated(originalBytes: Int?)
        case call(arguments: String?, result: String?)
    }

    static func record(_ payload: JSONValue) -> Record {
        if directAuditPayloadIsTruncatedSentinel(payload) {
            guard case .object(let fields) = payload else { return .truncated(originalBytes: nil) }
            switch fields["originalBytes"] {
            case .int(let bytes)?: return .truncated(originalBytes: Int(bytes))
            case .double(let bytes)?: return .truncated(originalBytes: Int(bytes))
            default: return .truncated(originalBytes: nil)
            }
        }
        guard case .object(let fields) = payload else { return .call(arguments: directAuditPayloadText(payload), result: nil) }
        let arguments = fields["args"].map(directAuditPayloadText)
        let result = directRecordHasResult(payload) ? fields["result"].map(directAuditPayloadText) : nil
        return .call(arguments: arguments, result: result)
    }

    static func outcome(_ outcome: DirectAuditOutcome) -> (DesktopStatusKind, String) {
        switch outcome {
        case .ok: (.ready, "Answered")
        case .refused: (.off, "Refused")
        case .cancelled: (.off, "Canceled")
        case .timedOut: (.failed, "Timed out")
        case .failed: (.failed, "Failed")
        case .unknown: (.off, "Unknown")
        }
    }
}

struct DesktopDirectSessionView: View {
    let session: DirectAuditSessionSummary
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: DesktopDirectSessionModel
    @State private var expanded: Set<String> = []
    @State private var confirmingDelete = false
    @StateObject private var runner = DesktopActionRunner()

    @MainActor init(session: DirectAuditSessionSummary, model: DesktopDirectSessionModel? = nil) {
        self.session = session
        _model = State(initialValue: model ?? DesktopDirectSessionModel())
    }

    var body: some View {
        DesktopPage(
            title: "\(directAuditAgentName(session)) read your library",
            subtitle: [directAuditSessionLabel(session), directAuditCallCountLabel(session.eventCount)].joined(separator: " · "),
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            deleteButton
        } content: {
            Text("Direct reads return your data as it is, without a privacy check."
                + (directAuditSessionIsHeuristic(session) ? " The assistant didn’t name this session, so Omnesis grouped its calls by time." : ""))
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if case .failed(let message) = runner.phase("delete") { DesktopInlineFailure(message: message) }
            if let failure = model.failure, model.events.isEmpty {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { reload() }
            } else if !model.loaded {
                DesktopLoadingRows(count: 4)
            } else if model.events.isEmpty {
                DesktopEmptyState(symbol: "doc.text.magnifyingglass", title: "No calls recorded")
            } else {
                let now = Int64(Date().timeIntervalSince1970 * 1000)
                ForEach(directTranscriptDays(model.events, now: now), id: \.id) { day in
                    DesktopSection(title: day.heading) {
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                            ForEach(day.events) { event in call(event) }
                        }
                    }
                }
                if model.events.count >= AuditTimelineModel.directLimit {
                    Text("Only \(AuditTimelineModel.directLimit) calls show here.")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
        }
        .task(id: store.apiContextEpoch) {
            if let context = store.apiContext { await model.load(sessionId: session.id, context: context) }
        }
        .confirmationDialog("Delete this transcript?", isPresented: $confirmingDelete) {
            Button("Delete Transcript", role: .destructive) { delete() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(
                "Its record of every call and what each one returned is removed for good. What the assistant already read is not affected."
            )
        }
    }

    private var deleteButton: some View {
        Button(role: .destructive) { confirmingDelete = true } label: {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                if runner.isWorking("delete") { DesktopActivityIndicator().controlSize(.small) }
                Text(runner.isWorking("delete") ? "Deleting…" : "Delete Transcript…")
            }
        }
        .buttonStyle(DesktopButtonStyle()).disabled(runner.isWorking("delete"))
        .accessibilityIdentifier("direct-delete")
    }

    private func call(_ event: DirectAuditEventSummary) -> some View {
        let status = DesktopDirectSessionModel.outcome(event.outcome)
        let open = expanded.contains(event.id)
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
                Text(event.tool).font(.system(.callout, design: .monospaced).weight(.medium))
                DesktopStatusBadge(kind: status.0, label: status.1, compact: true)
                Spacer()
                Text(DesktopAuditFeed.time(event.createdAt)).font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(DesktopTheme.secondary)
            }
            if !event.display.title.isEmpty {
                Text(event.display.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if let text = event.display.text, !text.isEmpty {
                Text(text).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            Button(open ? "Hide Record" : "Show Record") { toggle(event) }
                .buttonStyle(.link).foregroundStyle(DesktopTheme.accent).accessibilityIdentifier("direct-raw-\(event.id)")
            if open { record(event) }
        }
        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityIdentifier("direct-call-\(event.id)")
    }

    @ViewBuilder
    private func record(_ event: DirectAuditEventSummary) -> some View {
        switch model.payloads[event.id] {
        case nil:
            DesktopLoadingRows(count: 3, style: .detail)
        case .failure(let error)?:
            DesktopInlineFailure(message: error.errorDescription ?? "This call’s record could not be read.")
        case .success(let detail)?:
            switch DesktopDirectSessionModel.record(detail.payload) {
            case .truncated(let bytes):
                Text(bytes
                    .map { "This record was \(ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file)), more than is kept." }
                    ?? "This record was larger than what is kept.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            case .call(let arguments, let result):
                payload("Arguments", arguments ?? "None recorded.")
                payload("Result", result ?? "No result recorded.")
            }
        }
    }

    private func payload(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            Text(title).font(DesktopDesignTokens.Typography.metadata.weight(.semibold)).foregroundStyle(DesktopTheme.secondary)
            ScrollView(.horizontal) {
                Text(text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: true).padding(DesktopDesignTokens.Space.small)
            }
            .frame(maxHeight: 320)
            .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        }
    }

    private func toggle(_ event: DirectAuditEventSummary) {
        if expanded.remove(event.id) != nil { return }
        expanded.insert(event.id)
        guard let context = store.apiContext else { return }
        Task { await model.readPayload(event.id, context: context) }
    }

    private func reload() {
        guard let context = store.apiContext else { return }
        Task { await model.load(sessionId: session.id, context: context) }
    }

    private func delete() {
        guard let context = store.apiContext else { return }
        runner.run("delete") {
            try await model.delete(sessionId: session.id, context: context)
            dismiss()
        }
    }
}
