// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the app is doing while it starts, in words a person can follow.
public enum DesktopStartupStep: Equatable, Sendable, CustomStringConvertible {
    case checkingSignature
    case installingComponents
    case checkingFiles(checked: Int, total: Int)
    case startingBackground
    case connecting

    public var description: String {
        switch self {
        case .checkingSignature: "Checking that this copy of Omnesis is intact…"
        case .installingComponents: "Installing Omnesis’s components on this Mac (first launch only)…"
        case .checkingFiles(let checked, let total): "Checking app files · \(checked.formatted()) of \(total.formatted())"
        case .startingBackground: "Starting Omnesis’s background service…"
        case .connecting: "Connecting to Omnesis…"
        }
    }

    public typealias Report = @Sendable (DesktopStartupStep) -> Void
}

/// Counts finished items from many threads and reports every `stride` items and at the end.
final class DesktopStartupCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var checked = 0
    private let total: Int
    private let stride: Int
    private let report: DesktopStartupStep.Report

    init(total: Int, stride: Int = 500, report: @escaping DesktopStartupStep.Report) {
        self.total = total
        self.stride = max(1, stride)
        self.report = report
        report(.checkingFiles(checked: 0, total: total))
    }

    func finished() {
        // Reporting under the lock keeps the counts a reader sees in increasing order.
        lock.lock()
        defer { lock.unlock() }
        checked += 1
        if checked % stride == 0 || checked == total { report(.checkingFiles(checked: checked, total: total)) }
    }
}
