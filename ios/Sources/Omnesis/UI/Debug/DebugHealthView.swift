// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The gateway's checks of itself, and of the owner's other computers.
struct DebugHealthView: View {
    @Environment(AppStore.self) private var store
    @State var doctor = DebugLoader<DoctorReport>()
    @State var fleet = DebugLoader<[DeviceDoctorEntry]>()
    @State private var asking = DebugAction()
    var previewOwnerActions: Bool?

    private var ownerActions: Bool {
        store.offersOwnerActions(previewOwnerActions)
    }

    private var devices: [DeviceDoctorEntry] {
        fleet.value ?? []
    }

    private var awaitingDevice: Bool {
        devices.contains(where: \.waiting)
    }

    var body: some View {
        DebugScreen(title: DebugText.health, refresh: refresh) {
            SectionTitle(DebugText.gatewaySection)
            DebugLoaded(load: doctor, what: "load the gateway's health", retry: refresh, content: {
                if let report = doctor.value { DebugCard { DoctorReportBody(report: report) } }
                // A gateway that cannot check its other computers has no such list to show.
                if !fleet.unsupported { otherComputers }
            })
        }
        .task { await refresh() }
        .pollWhileVisible(every: .seconds(3), key: awaitingDevice) {
            if awaitingDevice { await loadFleet() }
        }
    }

    @ViewBuilder
    private var otherComputers: some View {
        SectionTitle(DebugText.otherComputers)
        DebugLoaded(load: fleet, what: "load the other computers", retry: loadFleet, content: {
            let runnable = devices.filter { $0.state != .notApplicable }
            ActionFailure(error: asking.error)
            if runnable.isEmpty { EmptyNote(DebugText.noComputers) }
            if ownerActions, runnable.count > 1 {
                Button(DebugText.checkAll) { check(nil) }.disabled(awaitingDevice || asking.running)
            }
            ForEach(devices) { device in
                DebugCard {
                    CardTitle(device.name?.filled ?? device.deviceId)
                    if let state = device.stateText {
                        Secondary(state, tint: device.state == .failed ? Theme.danger : Theme.textSecondary)
                    }
                    if let detail = device.detail?.filled { Secondary(detail) }
                    if let report = device.report { DoctorReportBody(report: report) }
                    if let completed = device.completedAt.flatMap(WireInstant.parse) {
                        Secondary(DebugFormat.instant(WireInstant(completed)))
                    }
                    if ownerActions, device.state != .notApplicable {
                        Button(device.actionText) { check([device.deviceId]) }
                            .disabled(device.waiting || asking.running)
                    }
                }
            }
        })
    }

    private func refresh() async {
        async let gateway: Void = doctor.load { try await store.debug { try await $0.gatewayDoctor() } }
        async let others: Void = loadFleet()
        _ = await (gateway, others)
    }

    private func loadFleet() async {
        await fleet.load { try await store.debug { try await $0.admin.fleetDoctor() } }
    }

    /// Asks `deviceIds`, or every computer when nil, for a new check.
    private func check(_ deviceIds: [String]?) {
        Task {
            await asking.run {
                let asked = try await store.debug { try await $0.admin.runFleetDoctor(deviceIds: deviceIds) }
                await fleet.load { asked }
            }
        }
    }
}

extension DeviceDoctorEntry {
    fileprivate var waiting: Bool {
        state == .pending || state == .running
    }

    fileprivate var stateText: String? {
        switch state {
        case .notRun: DebugText.deviceNotRun
        case .pending: DebugText.devicePending
        case .running: DebugText.deviceRunning
        case .failed: DebugText.deviceFailed
        case .notApplicable: DebugText.na
        case .complete, .unknown: nil
        }
    }

    fileprivate var actionText: String {
        if waiting { return DebugText.runningChecks }
        return state == .notRun ? DebugText.run : DebugText.runAgain
    }
}

/// What needs attention first and in full; the rest one tap away, under its own headings.
private struct DoctorReportBody: View {
    let report: DoctorReport

    var body: some View {
        let attention = report.checks.filter { $0.status == .fail } + report.checks.filter { $0.status == .warn }
        HStack(spacing: Theme.Spacing.sm) {
            if report.summary.errors > 0 {
                TonePill(DebugText.failingN(DebugFormat.number(report.summary.errors)), .bad)
            }
            if report.summary.warnings > 0 {
                TonePill(DebugText.warningsN(DebugFormat.number(report.summary.warnings)), .warn)
            }
            if report.checks.isEmpty {
                Secondary(DebugText.noChecks)
            } else if attention.isEmpty {
                TonePill(DebugText.healthy, .good)
            }
        }
        ForEach(attention) { row($0) }
        if !report.checks.isEmpty {
            Disclosure(DebugText.checksN(DebugFormat.number(report.checks.count))) {
                ForEach(report.sections, id: \.section) { section, checks in
                    if let title = section.filled { SectionTitle(title) }
                    ForEach(checks) { row($0) }
                }
            }
        }
    }

    private func row(_ check: DoctorCheck) -> some View {
        let look = check.status.look
        return HStack(alignment: .top, spacing: Theme.Spacing.md) {
            Image(systemName: look.symbol)
                .scaledFont(size: 16)
                .foregroundStyle(look.tint)
                .frame(width: 20)
                .accessibilityLabel(look.word)
            VStack(alignment: .leading, spacing: 2) {
                BodyText(check.message.filled ?? check.id)
                if let hint = check.hint?.filled { Secondary(hint) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

extension DoctorCheckStatus {
    fileprivate struct Look {
        let symbol: String
        let tint: Color
        let word: String
    }

    fileprivate var look: Look {
        switch self {
        case .pass: Look(symbol: "checkmark.circle", tint: Theme.success, word: DebugText.pass)
        case .warn: Look(symbol: "exclamationmark.triangle", tint: Theme.warning, word: DebugText.warning)
        case .fail: Look(symbol: "xmark.octagon", tint: Theme.danger, word: DebugText.failure)
        case .notApplicable: Look(symbol: "minus.circle", tint: Theme.textMuted, word: DebugText.na)
        case .unknown: Look(symbol: "questionmark.circle", tint: Theme.textMuted, word: DebugText.unknown)
        }
    }
}
#endif
