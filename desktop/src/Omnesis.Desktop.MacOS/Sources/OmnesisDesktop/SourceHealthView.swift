// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// How collection is going for one source: a badge and one line, a row per computer when several
/// collect it, and the collection notes on their own page.
struct DesktopSourceHealthView: View {
    let source: DesktopSource
    let status: DesktopSourceHealth?
    let current: Bool
    let devices: [DesktopDevice]
    let canSignIn: Bool
    var account: String?
    private var signInAccount: String {
        account ?? DesktopSourceText.account(source, among: []) ?? "this account"
    }

    /// This Mac's device, so its row reads "This Mac".
    var localId: String?
    var reviewAccess: (String?) -> Void = { _ in }
    let signIn: (String) -> Void
    @State private var showDetails = false

    private var reports: [DesktopSourceHealth] {
        status?.collectionReports ?? []
    }

    private var policy: DesktopSourceActionPolicy {
        DesktopSourceActionPolicy(source: source, devices: devices)
    }

    var body: some View {
        DesktopRowGroup {
            summary
            if current, reports.count > 1 {
                ForEach(reports) { report in
                    DesktopRowSeparator()
                    member(report)
                }
            } else if current, let report = reports.first, needsAction(report) {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    actions(report)
                    Spacer()
                }.padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, DesktopDesignTokens.Space.small)
            }
            if current, reports.contains(where: { !$0.collectionNotes.isEmpty }) {
                DesktopRowSeparator()
                DesktopListRow(title: "Collection notes", detail: notesSummary, action: { showDetails = true })
                    .accessibilityIdentifier("source-health-details-\(source.id)")
            }
        }
        .desktopPage(isPresented: $showDetails) { DesktopSourceNotesPage(source: source, reports: reports, name: deviceName) }
    }

    private var summary: some View {
        let state = DesktopSourceStatus.make(source: source, health: current ? status : nil, devices: devices)
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopStatusBadge(kind: state?.kind ?? .off, label: state?.label ?? "Waiting for news")
            Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary).lineLimit(2)
            Spacer(minLength: 0)
            if let progress = state?.progress, state?.kind == .working {
                ProgressView(value: progress).frame(width: 120).accessibilityLabel("Collection progress")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .accessibilityElement(children: .combine).accessibilityIdentifier("source-health-\(source.id)")
    }

    private var line: String {
        if policy.historical { return "What it collected stays searchable. Connect a computer to collect again." }
        if !source.enabled { return "Nothing new is collected until you resume it." }
        guard current, let status else { return "Omnesis hasn’t heard from the computer collecting it yet." }
        if reports.count == 1, let progress = reports.first?.collectionProgress { return progress }
        if let date = status.lastSyncDate { return "Last collected " + DesktopSourceText.relative(date) }
        if source.pushBased == true, status.state == "idle" { return "New items arrive automatically." }
        return status.title
    }

    /// The notes by name, so one that matters is seen without opening their page.
    private var notesSummary: String {
        var titles: [String] = []
        for title in reports.flatMap(\.collectionNotes).map(\.title) where !titles.contains(title) {
            titles.append(title)
        }
        let more = titles.count > 2 ? ["\(titles.count - 2) more"] : []
        return (titles.prefix(2) + more).joined(separator: " · ")
    }

    private func member(_ report: DesktopSourceHealth) -> some View {
        let state = DesktopSourceStatus.make(source: source, health: report, devices: devices)
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: deviceSymbol(report.deviceId)).foregroundStyle(DesktopTheme.secondary).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(deviceName(report.deviceId)).font(DesktopDesignTokens.Typography.body)
                if state?.kind == .working, let progress = report.collectionProgress {
                    Text(progress).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    if let fraction = report.progress?.fraction {
                        ProgressView(value: fraction).frame(maxWidth: 180).accessibilityLabel(progress)
                    }
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if let state { DesktopStatusBadge(kind: state.kind, label: state.label, compact: true) }
            actions(report)
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
        .accessibilityElement(children: .contain)
    }

    private func needsAction(_ report: DesktopSourceHealth) -> Bool {
        source.enabled && (report.needsAccessRecovery || (asksForSignIn(report) && canSignIn && repairDevice(report) != nil))
    }

    private func asksForSignIn(_ report: DesktopSourceHealth) -> Bool {
        report.needsSignIn || report.signInExpires
    }

    /// The one fix a computer's report asks for: access, or signing in again.
    @ViewBuilder private func actions(_ report: DesktopSourceHealth) -> some View {
        if report.needsAccessRecovery, source.enabled {
            Button("Give Access") { reviewAccess(report.deviceId) }
                .accessibilityLabel("Give Access on \(deviceName(report.deviceId))")
                .accessibilityIdentifier("source-access-\(source.id)-\(report.deviceId ?? "unknown")")
        } else if asksForSignIn(report), canSignIn, let deviceId = repairDevice(report) {
            Button("Sign In Again") { signIn(deviceId) }
                .accessibilityIdentifier("source-reauth-\(source.id)-\(deviceId)")
                .accessibilityLabel("Sign In Again for \(signInAccount) on \(deviceName(deviceId))")
        }
    }

    private func repairDevice(_ report: DesktopSourceHealth) -> String? {
        policy.signInDevice(report, reportCount: reports.count)
    }

    private func deviceSymbol(_ id: String?) -> String {
        let device = devices.first(where: { $0.id == id })
        return DesktopDeviceIcon.symbol(kind: device?.kind, name: device?.name ?? "")
    }

    private func deviceName(_ id: String?) -> String {
        DesktopSourceText.computer(id, devices: devices, localId: localId)
    }
}

/// The notes collection left for one source, one group per computer.
struct DesktopSourceNotesPage: View {
    let source: DesktopSource
    let reports: [DesktopSourceHealth]
    let name: (String?) -> String

    var body: some View {
        DesktopPage(title: "Collection notes", width: DesktopDesignTokens.Layout.formWidth) {
            ForEach(reports.filter { !$0.collectionNotes.isEmpty }) { report in
                DesktopSection(title: reports.count > 1 ? name(report.deviceId) : nil) {
                    ForEach(report.collectionNotes) { notice in
                        DesktopStatusCard(
                            kind: notice.severity == "error" ? .failed : .attention,
                            title: notice.title,
                            message: report.needsAccessRecovery ? notice.detail : [notice.detail, steps(notice)].compactMap { $0 }
                                .joined(separator: " ")
                        ).textSelection(.enabled)
                    }
                }
            }
        }
    }

    private func steps(_ notice: DesktopSourceHealth.Notice) -> String? {
        guard let steps = notice.steps, !steps.isEmpty else { return nil }
        return steps.joined(separator: " ")
    }
}

struct DesktopSourceRepair: Identifiable {
    let source: DesktopSource
    let deviceId: String
    var id: String {
        source.id + ":" + deviceId
    }
}
