// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A source's own setup guide, for one that is fed by a companion app instead
/// of a computer. The text and links are the source's; a guide of a shape or
/// size this app does not know is not shown at all.
struct SourceSetupGuide: Equatable {
    struct Link: Equatable {
        let label: String
        let url: URL
    }

    struct Pairing: Equatable {
        let deviceKind: String
        let label: String
    }

    var title: String
    var paragraphs: [String]
    var links: [Link]
    var note: String?
    var pairing: Pairing?

    /// The guide in the phone's language when the source translated it.
    init?(marker: String?, content: JSONValue?, languages: [String] = Bundle.main.preferredLocalizations) {
        guard let marker, Self.isText(marker, limit: 128),
              case .object(let fields)? = content, fields["version"] == .int(1),
              let title = Self.text(fields["title"], limit: 160),
              let paragraphs = Self.texts(fields["paragraphs"], count: 1 ... 8, limit: 2000),
              case .array(let rawLinks)? = fields["links"], rawLinks.count <= 4 else { return nil }
        var links: [Link] = []
        for value in rawLinks {
            guard case .object(let link) = value, let label = Self.text(link["label"], limit: 120),
                  case .string(let address)? = link["url"], let url = Self.webAddress(address) else { return nil }
            links.append(Link(label: label, url: url))
        }
        var note: String?
        if let value = fields["note"], value != .null {
            guard let text = Self.text(value, limit: 2000) else { return nil }
            note = text
        }
        var pairing: Pairing?
        if let value = fields["pairing"], value != .null {
            guard case .object(let pair) = value, let kind = Self.text(pair["deviceKind"], limit: 32),
                  let label = Self.text(pair["label"], limit: 120) else { return nil }
            pairing = Pairing(deviceKind: kind, label: label)
        }
        self.title = title
        self.paragraphs = paragraphs
        self.links = links
        self.note = note
        self.pairing = pairing
        if case .object(let translations)? = fields["translations"] {
            translate(from: translations, languages: languages)
        }
    }

    /// Replaces the texts with a translation that matches the guide's shape;
    /// one that does not is left alone rather than mixed in.
    private mutating func translate(from translations: [String: JSONValue], languages: [String]) {
        guard let language = languages.first.map({ String($0.prefix(2)).lowercased() }),
              case .object(let entry)? = translations[language],
              let title = Self.text(entry["title"], limit: 160),
              let paragraphs = Self.texts(entry["paragraphs"], count: 1 ... 8, limit: 2000),
              let labels = Self.texts(entry["linkLabels"], count: links.count ... links.count, limit: 120)
        else { return }
        let note = Self.text(entry["note"], limit: 2000)
        let pairingLabel = Self.text(entry["pairingLabel"], limit: 120)
        guard (note == nil) == (self.note == nil), (pairingLabel == nil) == (pairing == nil) else { return }
        self.title = title
        self.paragraphs = paragraphs
        links = zip(links, labels).map { Link(label: $1, url: $0.url) }
        self.note = note
        if let pairing, let pairingLabel {
            self.pairing = Pairing(deviceKind: pairing.deviceKind, label: pairingLabel)
        }
    }

    private static func isText(_ value: String, limit: Int) -> Bool {
        value.utf8.count <= limit && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func text(_ value: JSONValue?, limit: Int) -> String? {
        guard case .string(let text)? = value, isText(text, limit: limit) else { return nil }
        return text
    }

    private static func texts(_ value: JSONValue?, count: ClosedRange<Int>, limit: Int) -> [String]? {
        guard case .array(let values)? = value, count.contains(values.count) else { return nil }
        let texts = values.compactMap { text($0, limit: limit) }
        return texts.count == values.count ? texts : nil
    }

    /// An `https` address without credentials or control characters.
    static func webAddress(_ value: String) -> URL? {
        guard isText(value, limit: 2048), !value.contains("\\"),
              !value.unicodeScalars.contains(where: { $0.value <= 32 || $0.value == 127 }),
              let parts = URLComponents(string: value), parts.scheme?.lowercased() == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else { return nil }
        return parts.url
    }
}
