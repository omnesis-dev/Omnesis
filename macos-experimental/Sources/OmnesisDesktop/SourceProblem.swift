// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What went wrong with one source, in the words its device reported, and which device must act:
/// the gateway's notice (its title, detail and steps) or the structured remedy a collector sent
/// with its error, as the web portal shows them on its Sources page.
struct DesktopSourceProblem: Equatable {
    let deviceId: String?
    let title: String
    let detail: String?
    let steps: [String]
    /// The program the person lists in a privacy setting, when the remedy names one.
    let executable: String?

    /// The first failing report of `health`: a member's when several devices collect the source.
    static func of(_ health: DesktopSourceHealth?, source: DesktopSource) -> Self? {
        guard let health else { return nil }
        let reports = health.members?.isEmpty == false ? health.members ?? [] : [health]
        let failing = reports.first { $0.failed || $0.needsAccessRecovery }
            ?? reports.first { $0.displayNotices.contains { $0.severity == "error" } }
        guard let report = failing else { return nil }
        let device = report.deviceId ?? (reports.count == 1 ? source.deviceId : nil)
        if let remediation = report.remediation {
            let title = DesktopSourceHealth.safeText(remediation.summary)
            var steps = remediation.steps.map(DesktopSourceHealth.safeText)
            if remediation.restartRequired == true { steps.append("Then restart Omnesis on that computer.") }
            // A composed notice repeats the remedy's summary; one that says something else is its detail.
            var detail: String?
            if let notice = report.displayNotices.first {
                detail = notice.title == title ? notice.detail : (notice.detail ?? notice.title)
            }
            return Self(
                deviceId: device,
                title: title,
                detail: detail,
                steps: steps,
                executable: remediation.executable
            )
        }
        let notice = report.displayNotices.first { $0.severity == "error" } ?? report.displayNotices.first
        guard let notice else {
            return Self(deviceId: device, title: report.title, detail: report.displayError, steps: [], executable: nil)
        }
        return Self(deviceId: device, title: notice.title, detail: notice.detail, steps: notice.steps ?? [], executable: nil)
    }

    /// One line for a card: what failed and where, e.g. "On Maya’s iPhone: Health access was turned off."
    func summary(device: String?) -> String {
        let what = [title, detail].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " ")
        guard let device else { return what }
        return "On \(device): \(what)"
    }
}

extension DesktopDevice {
    /// Whether this device runs the Mac collector, the only kind the Mac's access flow can fix.
    var collects: Bool {
        kind == "collector"
    }
}
