// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The bare hostname in what the owner typed: a pasted address, a host, or a
/// host with a leading dot. Nil when there is none, or for a single-label
/// host, which is not a public domain. The gateway reads the same input the
/// same way.
func captureDomain(_ input: String) -> String? {
    var typed = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while typed.hasPrefix(".") {
        typed.removeFirst()
    }
    if typed.range(of: "^[a-z][a-z0-9+.-]*://", options: .regularExpression) == nil {
        typed = "https://\(typed)"
    }
    guard var host = URLComponents(string: typed)?.encodedHost?.lowercased() else { return nil }
    while host.hasSuffix(".") {
        host.removeLast()
    }
    guard !host.isEmpty, host.count <= 253 else { return nil }
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    if host.range(of: #"^\d+(\.\d+){3}$"#, options: .regularExpression) != nil {
        return labels.allSatisfy { (Int($0) ?? 256) <= 255 } ? host : nil
    }
    let valid = labels.count >= 2 && labels.allSatisfy { label in
        label.count <= 63 && label.range(of: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", options: .regularExpression) != nil
    }
    return valid ? host : nil
}
