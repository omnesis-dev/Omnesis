// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What `POST /search` is asked. A field left nil is not sent.
struct SearchRequestBody: Encodable {
    let text: String
    let limit: Int?
    let verbose: Bool?
    let includeGraphContext: Bool?
    let imagesOnly: Bool?
    let timeZone: String?
}

extension SearchClient {
    /// The zone's name as a search may send it. The gateway refuses a whole
    /// search over a zone it cannot name, and a bare offset such as
    /// "GMT+0200" is one, so only place names and UTC are sent.
    public static func searchTimeZone(_ zone: TimeZone) -> String? {
        let name = zone.identifier
        return name.contains("/") || name == "UTC" || name == "GMT" ? name : nil
    }
}
