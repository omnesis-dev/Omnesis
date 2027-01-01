// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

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
        let reports = health.collectionReports
        let failing = reports.first { $0.needsAccessRecovery } ?? reports.first { $0.failed }
            ?? reports.first { $0.displayNotices.contains { $0.severity == "error" } }
        guard let report = failing else { return nil }
        let device = report.deviceId ?? (reports.count == 1 ? source.deviceId : nil)
        if let remediation = report.remediation {
            let title = DesktopSourceHealth.safeText(remediation.summary)
            var steps = DesktopSourceHealth.ownerSteps(remediation.steps)
            if remediation.restartRequired == true { steps.append("Then restart Omnesis on that computer.") }
            // A composed notice repeats the remedy's summary; one that says something else is its detail.
            var detail: String?
            if let notice = report.displayNotices.first(where: { $0.severity == "error" }) {
                detail = notice.title == title ? notice.detail : (notice.detail ?? notice.title)
            }
            return Self(
                deviceId: device,
                title: title,
                detail: detail ?? report.displayError,
                steps: steps,
                executable: remediation.executable
            )
        }
        let notice = report.displayNotices.first { $0.severity == "error" } ?? report.displayNotices.first
        guard let notice else {
            return Self(deviceId: device, title: report.title, detail: report.displayError, steps: [], executable: nil)
        }
        // These titles say only that something failed. The reason says more, when it is fit to read.
        if ["The last sync failed", "Collection needs attention"].contains(notice.title), let reason = notice.detail,
           reason != report.rawReason || DesktopFailureNotice.isPlain(reason) {
            return Self(deviceId: device, title: reason, detail: nil, steps: notice.steps ?? [], executable: nil)
        }
        return Self(deviceId: device, title: notice.title, detail: notice.detail, steps: notice.steps ?? [], executable: nil)
    }

    /// Never promote a collector's diagnostic dump into the headline.
    func summary(device: String?) -> String {
        guard let device else { return title }
        return "On \(DesktopSourceText.collectorInSentence(device)): \(title)"
    }

    struct Remedy: Hashable {
        let device: String
        let title: String
        let steps: [String]
        let executable: String?
    }

    var remedy: Remedy? {
        guard let deviceId, !steps.isEmpty else { return nil }
        return Remedy(device: deviceId, title: title, steps: steps, executable: executable)
    }
}

/// Several sources stop with the one device that collects them, and go on once it is connected again.
struct DesktopSourceReconnectCard: View {
    let device: String
    let name: String
    let icon: AnyView
    let identifier: String
    let reconnect: () -> Void

    var body: some View {
        DesktopStatusCard(
            kind: .attention,
            title: "Reconnect \(DesktopSourceText.collectorInSentence(device))",
            message: "Omnesis can’t collect \(name) there until you do.",
            icon: icon
        ) {
            Button("Reconnect", action: reconnect).buttonStyle(DesktopButtonStyle(primary: true)).accessibilityIdentifier(identifier)
        }
    }
}

/// Signs in to the account of `name` again: collection stopped without it, or will soon.
struct DesktopSourceSignInCard: View {
    /// The sources it stops, as a sentence names them.
    let name: String
    /// Whose sources they are, when it is about one.
    let account: String?
    /// The computer whose sign-in stopped, as a sentence names it, when others collect them too.
    let computer: String?
    let expiring: Bool
    let icon: AnyView
    let identifier: String
    /// Nil when this Mac can't open the sign-in.
    let signIn: (() -> Void)?

    var body: some View {
        let who = account ?? name
        DesktopStatusCard(
            kind: .attention,
            title: expiring ? "Sign in to \(name) again soon" : "Sign in to \(name) again",
            message: expiring
                ? "Omnesis still collects \(who), and stops when the sign-in runs out."
                : "Omnesis can’t collect \(who)\(computer.map { " on \($0)" } ?? "") until you do.",
            icon: icon
        ) {
            if let signIn {
                Button("Sign In Again", action: signIn).buttonStyle(DesktopButtonStyle(primary: !expiring))
                    .accessibilityIdentifier(identifier)
            }
        }
    }
}

/// Sources that one remedy brings back share a card: signing in to their account, reconnecting their
/// device, or the same steps on one computer. Different accounts keep their own.
struct DesktopSourceProblemGroup: Identifiable {
    let first: DesktopSourceRow
    let problem: DesktopSourceProblem?
    var others: [DesktopSourceRow] = []
    var id: String { first.id }

    /// The sources it is about, as a sentence names them.
    var name: String {
        var names: [String] = []
        for row in [first] + others where !names.contains(row.name) { names.append(row.name) }
        return names.count > 2 ? "\(names.count) sources" : names.joined(separator: " and ")
    }

    static func groups(_ rows: [DesktopSourceRow]) -> [Self] {
        var result: [Self] = []
        var index: [DesktopSourceProblem.Remedy: Int] = [:]
        var disconnected: [String: Int] = [:]
        var signIns: [SignIn: Int] = [:]
        for row in rows where row.status?.problem != nil {
            if case .reconnect(let device) = row.status?.problem {
                if let match = disconnected[device] {
                    result[match].others.append(row)
                } else {
                    disconnected[device] = result.count
                    result.append(Self(first: row, problem: nil))
                }
                continue
            }
            if let signIn = SignIn(row) {
                if let match = signIns[signIn] {
                    result[match].others.append(row)
                    continue
                }
                signIns[signIn] = result.count
            }
            let problem = DesktopSourceProblem.of(row.health, source: row.source)
            if row.status?.problem == .failed, let remedy = problem?.remedy {
                if let match = index[remedy] {
                    result[match].others.append(row)
                    continue
                }
                index[remedy] = result.count
            }
            result.append(Self(first: row, problem: problem))
        }
        // What still works can wait below what stopped.
        return result.filter { !$0.expires } + result.filter(\.expires)
    }

    private var expires: Bool {
        if case .expiring = first.status?.problem { return true }
        return false
    }

    /// One sign-in to renew: an account on the computer that keeps it. Nil when the library doesn't say which account.
    private struct SignIn: Hashable {
        let account: String
        let device: String
        let expires: Bool

        init?(_ row: DesktopSourceRow) {
            let computer: String
            switch row.status?.problem {
            case .signIn(let id), .expiring(let id): computer = id
            default: return nil
            }
            let reports = row.health?.collectionReports ?? []
            guard let account = reports.first(where: { ($0.deviceId ?? computer) == computer })?.providerId else { return nil }
            self.account = account
            device = computer
            expires = row.status?.problem == .expiring(deviceId: computer)
        }
    }
}

struct DesktopSourceProblemCard<Actions: View>: View {
    let problem: DesktopSourceProblem?
    let device: String?
    let name: String
    let icon: AnyView
    let attention: Bool
    let overview: Bool
    /// Collects again now; nil where that can't be asked of the device.
    var tryNow: (() -> Void)?
    var trying = false
    @ViewBuilder var actions: () -> Actions

    @State private var expanded = false

    private var heading: String {
        let summary = problem?.summary(device: device) ?? "Omnesis will keep trying on its own."
        return overview ? "\(name) — \(summary)" : summary
    }

    var body: some View {
        let kind: DesktopStatusKind = attention ? .attention : .failed
        HStack(alignment: overview && !expanded ? .center : .top, spacing: overview ? 8 : DesktopDesignTokens.Space.medium) {
            icon.frame(width: overview ? 20 : 28, height: overview ? 20 : 28).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                if overview {
                    Button { expanded.toggle() } label: {
                        HStack(spacing: 5) {
                            Image(systemName: expanded ? "chevron.down" : "chevron.right")
                                .font(.system(size: 10, weight: .semibold)).frame(width: 12).accessibilityHidden(true)
                            headline
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(heading)
                    .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                    .accessibilityIdentifier("source-problem-toggle")
                    if expanded {
                        guidance
                        actions()
                        if !triesAtOnce { tryButton }
                    }
                } else {
                    headline
                    guidance
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if triesAtOnce { tryButton }
        }
        .padding(.horizontal, overview ? 12 : DesktopDesignTokens.Space.regular)
        .padding(.vertical, overview ? 8 : DesktopDesignTokens.Space.regular)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(kind.color.opacity(0.45)))
        .accessibilityElement(children: .contain)
    }

    /// With steps to follow first, trying again waits below them.
    private var triesAtOnce: Bool {
        problem?.steps.isEmpty != false
    }

    @ViewBuilder private var tryButton: some View {
        if let tryNow {
            Button(trying ? "Collecting…" : "Try Now", action: tryNow).disabled(trying)
                .accessibilityIdentifier("source-problem-try")
        }
    }

    private var headline: some View {
        Text(heading).font(DesktopDesignTokens.Typography.body.weight(.semibold))
            .fixedSize(horizontal: false, vertical: true)
            .frame(minHeight: overview ? 24 : 28)
    }

    @ViewBuilder private var guidance: some View {
        if let problem {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                ForEach(Array(problem.steps.enumerated()), id: \.offset) { index, step in
                    Text("\(index + 1). \(step)").fixedSize(horizontal: false, vertical: true)
                }
                if let executable = problem.executable {
                    Text("Program to allow: \(executable)").font(DesktopDesignTokens.Typography.secondary.monospaced())
                }
                if !overview, let detail = problem.detail, !detail.isEmpty, detail != problem.title {
                    DisclosureGroup("Technical details") {
                        Text(detail).foregroundStyle(DesktopTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .font(DesktopDesignTokens.Typography.secondary)
            .textSelection(.enabled)
            .accessibilityIdentifier("source-settings-steps")
        }
    }
}

extension DesktopDevice {
    /// Whether this device runs the Mac collector, the only kind the Mac's access flow can fix.
    var collects: Bool {
        kind == "collector"
    }
}
