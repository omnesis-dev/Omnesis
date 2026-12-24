// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What a paired device's card says and offers beyond its name: its build, its
// health, its trust in the gateway, how it is notified, and what revoking it
// stops. The gateway judges; these only put its verdicts into words.

/// One thing to know about a device. `title` shows on the closed card,
/// `detail` once it is open.
struct DeviceNotice: Equatable, Identifiable {
    enum Tone: Equatable {
        case muted, active, warning, danger
    }

    let title: String
    let tone: Tone
    var detail: [String] = []
    /// Updating the device resolves it.
    var updateResolves = false

    var id: String {
        title
    }
}

extension DeviceRecord {
    /// The gateway would command this device to update.
    var acceptsUpdate: Bool {
        !isRevoked && updateDisposition?.kind == "update"
    }

    /// An update asked of the device has not come back yet.
    var updateOutstanding: Bool {
        !isRevoked && (updateState == "pending" || updateState == "dispatched")
    }

    var isPhone: Bool {
        kind == "ios" || kind == "android"
    }

    var notices: [DeviceNotice] {
        if isRevoked {
            guard needsPairing == true else { return [] }
            return [DeviceNotice(title: DeviceCareCopy.needsRepair, tone: .warning, detail: [DeviceCareCopy.repairHint])]
        }
        var notices: [DeviceNotice] = []
        if versionState == "unsupported" {
            notices.append(DeviceNotice(title: DeviceCareCopy.versionUnsupported, tone: .danger))
        }
        if let update = updateNotice { notices.append(update) }
        if agentAuthorization?.status == "needs-reauthorization" {
            notices.append(DeviceNotice(title: DeviceCareCopy.needsReauth, tone: .danger))
        }
        if let trust = trustNotice { notices.append(trust) }
        return notices
    }

    /// Where an update asked of the device stands; nil when none is
    /// outstanding and none failed.
    private var updateNotice: DeviceNotice? {
        let version = desiredVersion.map(Self.buildName) ?? DeviceCareCopy.updateUnknown
        let said = [updateDetail].spokenLines
        return switch updateState {
        case "pending": DeviceNotice(title: DeviceCareCopy.statePending(version), tone: .muted, detail: said)
        case "dispatched": DeviceNotice(title: DeviceCareCopy.stateUpdating(version), tone: .active, detail: said)
        case "restart-pending": DeviceNotice(title: DeviceCareCopy.stateRestart, tone: .warning, detail: said)
        case "failed": DeviceNotice(title: DeviceCareCopy.stateFailed, tone: .danger, detail: said)
        case "unsupported":
            DeviceNotice(title: DeviceCareCopy.stateUnsupported, tone: .warning, detail: [selfUpdateRefusal].spokenLines)
        default: nil
        }
    }

    /// The gateway's own words on a build that cannot be told to update.
    private var selfUpdateRefusal: String? {
        guard let updateDisposition, updateDisposition.kind == "refused",
              updateDisposition.code == "command-unsupported" else { return nil }
        return updateDisposition.reason
    }

    /// An update to an exact commit is named by its short hash.
    private static func buildName(_ desired: String) -> String {
        let commit = "commit:"
        return desired.hasPrefix(commit) ? String(desired.dropFirst(commit.count).prefix(7)) : desired
    }

    /// A device that trusts one exact certificate cannot follow the
    /// gateway's renewal of it.
    private var trustNotice: DeviceNotice? {
        guard let tlsTrust else { return nil }
        switch tlsTrust.status {
        case "stranded":
            return DeviceNotice(
                title: DeviceCareCopy.certChanged,
                tone: .warning,
                detail: [DeviceCareCopy.tlsStranded(calendarDate(tlsTrust.rotatedAt)), tlsTrust.remedy].spokenLines
            )
        case "pinned-renews":
            return DeviceNotice(
                title: DeviceCareCopy.pinnedCert,
                tone: .danger,
                detail: [DeviceCareCopy.tlsPinned(calendarDate(tlsTrust.renewsAt)), tlsTrust.remedy].spokenLines,
                updateResolves: tlsTrust.updateFollows == true
            )
        default: return nil
        }
    }

    /// How the gateway reaches a phone with a notification.
    var notificationTransport: String {
        switch pushTransport {
        case "direct-apns": DeviceCareCopy.transportApns
        case "direct-fcm": DeviceCareCopy.transportFcm
        case "relay": DeviceCareCopy.transportRelay
        case "socket": DeviceCareCopy.transportSocket
        default: DeviceCareCopy.transportNone
        }
    }
}

extension DeviceCareCopy {
    /// The exact version change of every device, one line each.
    static func updateDiff(_ devices: [DeviceRecord], target: String) -> String {
        let lines = devices.map { device in
            let change = "\(device.name): \(device.version ?? updateUnknown) → \(target)"
            return device.online == true ? change : "\(change) \(updateOffline)"
        }
        return lines.joined(separator: "\n")
    }
}

extension [String?] {
    /// What was said, without the blanks.
    fileprivate var spokenLines: [String] {
        compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    }
}

func isoDate(_ iso: String?) -> Date? {
    guard let iso else { return nil }
    let formatter = ISO8601DateFormatter()
    if let date = formatter.date(from: iso) { return date }
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: iso)
}

/// The day of a certificate change, in UTC as the gateway counts it.
private func calendarDate(_ iso: String?) -> String {
    guard let date = isoDate(iso) else { return iso ?? "" }
    var style = Date.FormatStyle(date: .abbreviated, time: .omitted)
    style.timeZone = .gmt
    return date.formatted(style)
}

extension DeviceDoctorEntry {
    var canRun: Bool {
        state == .notRun || state == .complete || state == .failed
    }

    var outstanding: Bool {
        state == .pending || state == .running
    }

    /// What a health check that has no report to show says about itself.
    var line: String? {
        let said = [detail].spokenLines.first
        return switch state {
        case .notRun: DeviceCareCopy.healthNotChecked
        case .pending: online == true ? DeviceCareCopy.healthPendingOnline : DeviceCareCopy.healthPendingOffline
        case .running: DeviceCareCopy.healthRunning
        case .failed: said ?? DeviceCareCopy.healthFailed
        case .notApplicable: said ?? DeviceCareCopy.healthNa
        case .complete: report == nil ? DeviceCareCopy.healthUnavailable : nil
        case .unknown: said
        }
    }
}

extension ManagedInstallation {
    /// The sentence beside a control the managing program keeps from
    /// changing.
    var reason: String {
        managerId == "omnesis-desktop" ? DeviceCareCopy.managedDesktop : DeviceCareCopy.managed(by)
    }
}

/// What revoking a device stops.
struct RevocationReview: Equatable {
    /// The connections signed in from an agent installation, which stop with
    /// it.
    var connections: [String] = []
    /// False when the gateway cannot name every connection the revoke would
    /// stop.
    var complete = true
    /// Binds the revoke to this review.
    var fingerprint: String?

    init(_ device: DeviceRecord) {
        guard device.kind == "agent" else { return }
        let named = device.revocationImpact?.corpusCredentials
        connections = (named ?? []).map { credential in
            var parts = [credential.principalName].spokenLines
            parts += [credential.credentialLabel].spokenLines.filter { !parts.contains($0) }
            return parts.joined(separator: " — ")
        }
        if named != nil, let print = device.revocationImpact?.fingerprint,
           print.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil {
            fingerprint = print
        }
        complete = fingerprint != nil
    }
}

/// The sign-in a device joined with, when the gateway can be told to stop
/// trusting it.
struct TrustedSignIn: Equatable {
    let id: String
    let label: String

    init?(_ enrollment: DeviceEnrollmentInfo?) {
        guard let id = enrollment?.signInId, !id.isEmpty else { return nil }
        self.id = id
        switch enrollment?.signIn {
        case "passkey": label = DeviceCareCopy.signInPasskey
        case "apple": label = DeviceCareCopy.signInApple
        case "google": label = DeviceCareCopy.signInGoogle
        default: return nil
        }
    }
}
