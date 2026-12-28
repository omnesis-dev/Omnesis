// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import Foundation
import XCTest

final class StartupStepTests: XCTestCase {
    func testEveryStepReadsAsPlainWords() {
        XCTAssertEqual(DesktopStartupStep.checkingFiles(checked: 1500, total: 51000).description, "Checking app files · \(1500.formatted()) of \(51000.formatted())")
        for step: DesktopStartupStep in [.checkingSignature, .installingComponents, .startingBackground, .connecting] {
            XCTAssertFalse(step.description.localizedCaseInsensitiveContains("prepar"), step.description)
        }
    }

    func testCounterReportsInIncreasingOrderFromManyThreads() {
        let lock = NSLock()
        var seen: [Int] = []
        let counter = DesktopStartupCounter(total: 10000, stride: 100) { step in
            guard case .checkingFiles(let checked, _) = step else { return }
            lock.lock()
            seen.append(checked)
            lock.unlock()
        }
        DispatchQueue.concurrentPerform(iterations: 10000) { _ in counter.finished() }
        XCTAssertEqual(seen, Array(stride(from: 0, through: 10000, by: 100)))
    }
}
