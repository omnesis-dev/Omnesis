// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Contacts
import Foundation

/// Sharing a card is not permission to read Contacts. Parse only the supplied
/// vCard in memory and send checked fields as quoted text. Photos, notes,
/// birthdays and private labels are never part of the upload.
struct ShareContactField: Sendable, Identifiable, Equatable {
    let id = UUID()
    let value: String
    var selected = false

    static func read(_ url: URL) throws -> [SharePart] {
        guard try ShareProviderLoader.size(url, budget: 2 * 1024 * 1024) > 0 else { throw ShareError.empty }
        let cards = try CNContactVCardSerialization.contacts(with: Data(contentsOf: url))
        guard !cards.isEmpty else { throw ShareError.unsupported }
        guard cards.count <= ShareCapture.maxItems else { throw ShareError.tooLarge }
        return cards.map { person in
            let name = [person.givenName, person.familyName].filter { !$0.isEmpty }.joined(separator: " ")
            var values = [person.organizationName]
            values.append(contentsOf: person.emailAddresses.map { $0.value as String })
            values.append(contentsOf: person.phoneNumbers.map(\.value.stringValue))
            values.append(contentsOf: person.postalAddresses.map {
                CNPostalAddressFormatter.string(from: $0.value, style: .mailingAddress)
            })
            var part = SharePart(kind: .text, value: name.isEmpty ? "Contact" : name)
            if !name.isEmpty { part.fields.append(Self(value: name, selected: true)) }
            for field in values where !field.isEmpty {
                part.fields.append(Self(value: field))
            }
            return part
        }
    }
}
