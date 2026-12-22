// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import UserNotifications

/// What waits for the owner's decision, by the kind of decision it is.
enum DesktopApprovalKind: String, CaseIterable, Sendable {
    /// An answer held for review before an assistant receives it.
    case answer
    /// An assistant asking to connect to the library.
    case connection
    /// A device asking to join through the owner's Omnesis account.
    case device
    /// A computer on the owner's Tailscale network asking to join.
    case tailscaleJoin = "tailscale-join"
    /// An assistant asking for a new watch.
    case watchRequest = "watch-request"
    /// An assistant asking to change what one of its watches does when it fires.
    case watchChange = "watch-change"

    /// The gateway's signal topic that says this kind's list changed.
    var topic: DesktopApprovalTopic {
        switch self {
        case .answer: .answers
        case .connection: .access
        case .device, .tailscaleJoin: .devices
        case .watchRequest, .watchChange: .watches
        }
    }

    /// The sidebar place where items of this kind are decided.
    var destination: DesktopStore.Destination {
        topic == .devices ? .devices : .assistants
    }

    /// The notification's text. It says what kind of decision waits and never what was asked, who
    /// asked or what it would see: a notification can show on a locked screen.
    var notice: String {
        switch self {
        case .answer: "An assistant is waiting for your approval to receive an answer."
        case .connection: "An assistant is asking to connect to your library."
        case .device, .tailscaleJoin: "A device is asking to use your library."
        case .watchRequest: "An assistant is asking to watch for something in your library."
        case .watchChange: "An assistant is asking to change what one of its watches does."
        }
    }
}

/// The gateway's signal topics (`GET /portal/api/signals`): each names a list whose waiting items
/// were created or decided.
enum DesktopApprovalTopic: String, CaseIterable, Sendable {
    case answers, access, devices, watches
}

/// One waiting item, as a notification and a deep link name it.
struct DesktopApprovalTarget: Hashable, Sendable {
    let kind: DesktopApprovalKind
    let id: String

    static let notificationPrefix = "omnesis.approval."

    /// Stable across launches and Macs: the same item always has the same notification, so
    /// whichever Mac sees it decided can withdraw it.
    var notificationIdentifier: String {
        "\(Self.notificationPrefix)\(kind.rawValue).\(id)"
    }

    init(kind: DesktopApprovalKind, id: String) {
        self.kind = kind
        self.id = id
    }

    init?(notificationIdentifier identifier: String) {
        guard identifier.hasPrefix(Self.notificationPrefix) else { return nil }
        let rest = identifier.dropFirst(Self.notificationPrefix.count)
        guard let dot = rest.firstIndex(of: "."), let kind = DesktopApprovalKind(rawValue: String(rest[..<dot])) else { return nil }
        let id = String(rest[rest.index(after: dot)...])
        guard !id.isEmpty else { return nil }
        self.init(kind: kind, id: id)
    }
}

/// Posts and withdraws the approval notifications. Tests record instead.
@MainActor
protocol DesktopApprovalNotifying: AnyObject {
    /// Requests notification authorization when the library first opens.
    func requestAuthorizationIfNeeded()
    /// Shows that `target` waits.
    func post(_ target: DesktopApprovalTarget)
    /// Withdraws every approval notification of `kinds` that is not about one of `waiting`: the
    /// item was decided here or on another device, or ran out of time.
    func withdraw(kinds: Set<DesktopApprovalKind>, keeping waiting: Set<DesktopApprovalTarget>)
}

/// The system's notification centre for approvals. Clicking a notification opens the app at the
/// item it names. Assistant sign-ins and held answers also show banners while the app is in front.
@MainActor
final class DesktopApprovalNotifications: NSObject, DesktopApprovalNotifying, UNUserNotificationCenterDelegate {
    static let shared = DesktopApprovalNotifications()

    /// Opens a clicked item. Set once the app's store exists; a click that arrives first waits.
    var open: ((DesktopApprovalTarget) -> Void)? {
        didSet {
            guard let open, let waiting = clicked else { return }
            clicked = nil
            open(waiting)
        }
    }

    private var clicked: DesktopApprovalTarget?
    private var waitingTargets: Set<DesktopApprovalTarget> = []

    /// Notifications belong to the installed app; tests and unbundled runs have no notification centre.
    private var available: Bool {
        Bundle.main.bundleIdentifier != nil && Bundle.main.bundleURL.pathExtension == "app"
    }

    /// Becomes the system centre's delegate, before launch finishes so a click that launched the
    /// app is delivered here.
    func install() {
        guard available else { return }
        UNUserNotificationCenter.current().delegate = self
    }

    /// Asks once whether Omnesis may notify, when the library has opened in front of the person: the
    /// question then has its context. Later calls change nothing; the answer stays in System Settings.
    func requestAuthorizationIfNeeded() {
        guard available else { return }
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined else { return }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
    }

    /// Whether the person turned notifications off for Omnesis; nil before an answer is known.
    func authorizationDenied() async -> Bool? {
        guard available else { return nil }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        return settings.authorizationStatus == .denied
    }

    func post(_ target: DesktopApprovalTarget) {
        guard available else { return }
        let content = UNMutableNotificationContent()
        content.title = "Omnesis"
        content.body = target.kind.notice
        content.sound = .default
        content.threadIdentifier = "omnesis.approvals"
        // Without a trigger the request is delivered at once; denied permission drops it quietly.
        UNUserNotificationCenter.current().add(UNNotificationRequest(
            identifier: target.notificationIdentifier,
            content: content,
            trigger: nil
        ))
    }

    func withdraw(kinds: Set<DesktopApprovalKind>, keeping waiting: Set<DesktopApprovalTarget>) {
        guard available, !kinds.isEmpty else { return }
        waitingTargets = waitingTargets.filter { !kinds.contains($0.kind) }.union(waiting)
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let identifiers = delivered.map(\.request.identifier)
            Task { @MainActor in
                // Another signal may have arrived while macOS was fetching the delivered notices.
                let stale = identifiers.filter { identifier in
                    guard let target = DesktopApprovalTarget(notificationIdentifier: identifier) else { return false }
                    return kinds.contains(target.kind) && !self.waitingTargets.contains(target)
                }
                if !stale.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: stale) }
            }
        }
    }

    /// Clicking a notification: the app opens at the item it names.
    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let identifier = response.notification.request.identifier
        Task { @MainActor in
            if let target = DesktopApprovalTarget(notificationIdentifier: identifier) { self.deliver(target) }
            completionHandler()
        }
    }

    /// How a notification shows while Omnesis is in front: see ``presentation(for:)``.
    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler(Self.presentation(for: DesktopApprovalTarget(notificationIdentifier: notification.request.identifier)?.kind))
    }

    /// Keep time-sensitive assistant requests visible even when the window is focused on another
    /// page or a sheet. Other approvals already have a strip and stay in Notification Centre.
    nonisolated static func presentation(for kind: DesktopApprovalKind?) -> UNNotificationPresentationOptions {
        switch kind {
        case .answer, .connection: [.banner, .list, .sound]
        case .device, .tailscaleJoin, .watchRequest, .watchChange, nil: [.list]
        }
    }

    private func deliver(_ target: DesktopApprovalTarget) {
        if let open { open(target) } else { clicked = target }
    }

    /// Opens Omnesis's notification settings, for someone who turned notifications off.
    static func openSystemSettings() {
        let bundle = Bundle.main.bundleIdentifier ?? ""
        if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(bundle)") {
            NSWorkspace.shared.open(url)
        }
    }
}
