// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// How current one source, or one device's part of it, is known to be. Reading it never fails: a
/// field in a form this version does not know is treated as absent.
struct DesktopSourceCurrency: Decodable {
    /// "vouched": a read can prove that everything arrived; "read": it can only look; "clock": the
    /// device does not say.
    let standard: String?
    let checkedThrough: String?
    let vouchedThrough: String?
    /// The source has stopped moving while Omnesis still waits for it.
    let stopped: Bool
    /// Omnesis no longer waits for this device.
    let setAside: Bool

    private enum CodingKeys: String, CodingKey {
        case standard, checkedThrough, vouchedThrough, stopped, setAside
    }

    init(from decoder: Decoder) {
        let values = try? decoder.container(keyedBy: CodingKeys.self)
        func read<T: Decodable>(_ key: CodingKeys) -> T? {
            try? values?.decode(T.self, forKey: key)
        }
        standard = read(.standard)
        checkedThrough = read(.checkedThrough)
        vouchedThrough = read(.vouchedThrough)
        stopped = read(.stopped) ?? false
        setAside = read(.setAside) ?? false
    }

    /// Dates closer together than this read as the same moment.
    private static let sameMoment: TimeInterval = 60

    /// Its dates, strongest claim first, then a sentence where the dates alone would claim too much
    /// or say nothing.
    func facts(now: Date = Date()) -> (dates: [String], note: String?) {
        guard let standard else { return ([], nil) }
        if standard == "clock" { return ([], "The version of Omnesis on this device doesn’t report this yet.") }
        let vouched = standard == "vouched" ? vouchedThrough.flatMap(DesktopSourceText.date) : nil
        var dates: [String] = []
        if let vouched { dates.append("Everything through \(Self.moment(vouched, now: now))") }
        if let checked = checkedThrough.flatMap(DesktopSourceText.date),
           vouched.map({ checked.timeIntervalSince($0) >= Self.sameMoment }) ?? true {
            dates.append("Last looked \(Self.moment(checked, now: now))")
        }
        if setAside { return (dates, "Omnesis is not waiting for this device.") }
        if dates.isEmpty { return (dates, "No read has finished yet.") }
        if standard == "read" {
            return (dates, "Omnesis can look at this source, but it can’t prove that nothing is missing.")
        }
        return (dates, vouched == nil ? "No read has confirmed yet that everything arrived." : nil)
    }

    /// The time alone today, and the day with it otherwise.
    private static func moment(_ date: Date, now: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return date.formatted(date: .omitted, time: .shortened) }
        let day = Date.FormatStyle.dateTime.day().month(.abbreviated).hour().minute()
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? day : day.year())
    }
}

/// The owner's answer to a notice that asks whether Omnesis should go on waiting for a device.
enum DesktopWaitingDecision: String, CaseIterable, Identifiable {
    case keepWaiting = "keep-waiting"
    case stopWaiting = "stop-waiting"

    var id: String {
        rawValue
    }

    /// A device already set aside is not being waited for, so waiting starts again.
    func title(noticeKind: String) -> String {
        switch self {
        case .keepWaiting: noticeKind == "set-aside" ? "Wait for it again" : "Keep waiting"
        case .stopWaiting: "Stop waiting"
        }
    }
}

/// The answers a notice offers. One this version cannot give is left out, and reading never fails.
struct DesktopNoticeActions: Decodable {
    let decisions: [DesktopWaitingDecision]

    init(from decoder: Decoder) {
        let names = (try? decoder.singleValueContainer().decode([String].self)) ?? []
        decisions = names.compactMap(DesktopWaitingDecision.init(rawValue:))
    }
}

extension DesktopAPIContext {
    func decideWaiting(_ decision: DesktopWaitingDecision, sourceId: String, deviceId: String) async throws {
        try await mutate(
            "POST", "admin/sources/\(pathPart(sourceId))/devices/\(pathPart(deviceId))/waiting", body: ["decision": decision.rawValue]
        )
    }
}

/// How current a source is as a whole and on each device that collects it, with the notices that ask
/// the owner whether to go on waiting for a device.
struct DesktopSourceCurrencyView: View {
    struct Part: Identifiable {
        let id: String
        var device: String?
        let dates: [String]
        let note: String?
        var questions: [DesktopSourceHealth.Notice] = []
        var deviceId: String?
    }

    let parts: [Part]
    let decide: @MainActor (DesktopWaitingDecision, String) async throws -> Void

    /// What there is to say, or nothing when the library reports none of it. With several devices, a
    /// whole that has no date says nothing its parts do not.
    static func parts(source: DesktopSource, status: DesktopSourceHealth?, name: (String) -> String) -> [Part] {
        guard let status else { return [] }
        let members = status.members ?? []
        let several = members.count > 1
        // A report that names no device is the one device's, when only one collects the source.
        let only = DesktopSourceActionPolicy(source: source, devices: []).members
        let reports = (members.isEmpty ? [status] : members).compactMap { report -> Part? in
            guard let deviceId = report.deviceId ?? (only.count == 1 ? only.first : nil) else { return nil }
            let facts = report.currency?.facts()
            let part = Part(
                id: deviceId, device: several ? name(deviceId) : nil, dates: facts?.dates ?? [], note: facts?.note,
                questions: report.displayNotices.filter { !$0.decisions.isEmpty }, deviceId: deviceId
            )
            return part.dates.isEmpty && part.note == nil && part.questions.isEmpty ? nil : part
        }
        guard let whole = status.currency?.facts(), reports.isEmpty || several,
              !whole.dates.isEmpty || (reports.isEmpty && whole.note != nil) else { return reports }
        return [Part(id: "whole", dates: whole.dates, note: whole.note)] + reports
    }

    var body: some View {
        DesktopSection(title: "How current it is") {
            DesktopRowGroup {
                ForEach(parts) { part in
                    if part.id != parts.first?.id { DesktopRowSeparator() }
                    row(part)
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("source-settings-currency")
    }

    private func row(_ part: Part) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                if let device = part.device {
                    Text(device).font(DesktopDesignTokens.Typography.body.weight(.medium))
                }
                ForEach(part.dates, id: \.self) { Text($0).font(DesktopDesignTokens.Typography.body) }
                if let note = part.note {
                    Text(note).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("source-settings-currency-\(part.id)")
            if let deviceId = part.deviceId {
                ForEach(part.questions) { question($0, deviceId: deviceId) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
    }

    private func question(_ notice: DesktopSourceHealth.Notice, deviceId: String) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                ForEach([notice.detail].compactMap { $0 } + (notice.steps ?? []), id: \.self) { line in
                    Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
                ForEach(notice.decisions) { decision in
                    DesktopActionButton(
                        title: decision.title(noticeKind: notice.kind), workingTitle: "Saving…", doneTitle: "Saved",
                        identifier: "source-settings-\(decision.rawValue)-\(deviceId)"
                    ) { try await decide(decision, deviceId) }
                }
            }
        }
        .padding(.top, DesktopDesignTokens.Space.small)
    }
}
