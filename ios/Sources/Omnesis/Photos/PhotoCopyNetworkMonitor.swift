// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Network

/// The kind of network this iPhone is on, watched while small copies are on.
final class PhotoCopyNetworkMonitor: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    private var latest: PhotoCopyNetwork = .offline

    /// `onChange` runs once the first answer is in and at every change after.
    init(onChange: @escaping @Sendable (PhotoCopyNetwork) -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let network = Self.network(
                isUsable: path.status == .satisfied,
                isExpensive: path.isExpensive,
                isConstrained: path.isConstrained
            )
            if replaceLatest(with: network) { onChange(network) }
        }
        monitor.start(queue: DispatchQueue(label: "omnesis.photos.copies.network"))
    }

    deinit {
        monitor.cancel()
    }

    /// Whether `network` differs from what was known.
    private func replaceLatest(with network: PhotoCopyNetwork) -> Bool {
        lock.withLock {
            defer { latest = network }
            return latest != network
        }
    }

    var current: PhotoCopyNetwork {
        lock.withLock { latest }
    }

    static func network(isUsable: Bool, isExpensive: Bool, isConstrained: Bool) -> PhotoCopyNetwork {
        guard isUsable else { return .offline }
        return isExpensive || isConstrained ? .metered : .unmetered
    }
}
