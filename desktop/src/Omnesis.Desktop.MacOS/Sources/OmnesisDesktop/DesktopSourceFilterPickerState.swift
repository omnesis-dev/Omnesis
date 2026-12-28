// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// Navigation lives with the open draft, so the selected-items and review steps preserve it.
struct DesktopSourceFilterPickerNavigation {
    var history = DesktopSourceFilterPickerHistory()
    var trails: [String: [ScopeOption]] = [:]
    var searches: [String: String] = [:]
}

/// The trail distinguishes two ways to reach the same item. Search spans the open device,
/// independent of the current folder. Clearing search returns to that exact folder.
struct DesktopSourceFilterPickerLocation: Hashable {
    let sourceId: String
    let field: String
    var query = ""
    var trail: [ScopeRef] = []

    var request: ScopePickerRequest {
        ScopePickerRequest(
            sourceId: sourceId,
            field: field,
            query: query,
            parentId: query.isEmpty && trail.last?.isDevice == false ? trail.last?.id : nil,
            device: trail.first(where: \.isDevice)?.device
        )
    }

    func ancestor(_ depth: Int) -> Self {
        Self(sourceId: sourceId, field: field, trail: Array(trail.prefix(depth)))
    }
}

/// A small history of lists and their scroll positions, owned by a single editor session.
/// Keeping the full page lets a returning picker refresh through the same number of rows.
struct DesktopSourceFilterPickerHistory {
    typealias Location = DesktopSourceFilterPickerLocation
    private var locations: [Location] = []
    private var pages: [Location: ScopeOptions] = [:]
    private var anchors: [Location: ScopePickerItemIdentity] = [:]

    func page(at location: Location) -> ScopeOptions? {
        pages[location]
    }

    func position(at location: Location) -> ScopePickerItemIdentity? {
        anchors[location]
    }

    mutating func remember(_ position: ScopePickerItemIdentity?, at location: Location) {
        guard let position, pages[location] != nil else { return }
        anchors[location] = position
    }

    mutating func record(_ page: ScopeOptions, at location: Location) {
        guard page.sourceId == location.sourceId, page.field == location.field else { return }
        pages[location] = page
        locations.removeAll { $0 == location }
        locations.append(location)
        if let anchor = anchors[location], !page.items.contains(where: { ScopePickerItemIdentity($0.ref) == anchor }) {
            anchors.removeValue(forKey: location)
        }
        // Match the portal's limit on retained searches and folders.
        if locations.count > 16 {
            let expired = locations.removeFirst()
            pages.removeValue(forKey: expired)
            anchors.removeValue(forKey: expired)
        }
    }
}
