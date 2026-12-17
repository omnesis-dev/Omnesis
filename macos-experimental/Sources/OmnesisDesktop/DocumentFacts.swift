// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// `GET /documents/:id`: the document itself and the computer it was collected on, which the
/// shared `DocumentDetail` leaves out.
struct DesktopDocumentRecord: Decodable {
    let document: DocumentDetail
    let streamId: String?
    let deviceName: String?

    private enum CodingKeys: String, CodingKey {
        case streamId = "stream_id"
        case deviceName = "device_name"
    }

    init(from decoder: Decoder) throws {
        document = try DocumentDetail(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        streamId = try container.decodeIfPresent(String.self, forKey: .streamId).flatMap {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0
        }
        deviceName = try container.decodeIfPresent(String.self, forKey: .deviceName).flatMap {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0
        }
    }
}

/// A date Omnesis found in a document's text, resolved against the day it was written
/// (`GET /documents/:id/dates`).
struct DesktopExtractedDate: Decodable, Hashable {
    let kind: String
    let resolvedStart: String?
    let resolvedEnd: String?
    let mod: String?
    let text: String

    /// "Aug 4, 2026", "Aug 2026 – Sep 2026", "before Aug 2026", at the granularity it was written in.
    var resolvedLabel: String {
        if kind == "range" {
            let modifier = mod.map { ["before": "before", "after": "after", "since": "since", "until": "until"][$0] ?? $0 }
            if let modifier, let end = resolvedEnd, resolvedStart == nil { return "\(modifier) \(Self.format(end))" }
            if let modifier, let start = resolvedStart, resolvedEnd == nil { return "\(modifier) \(Self.format(start))" }
            if let start = resolvedStart, let end = resolvedEnd { return "\(Self.format(start)) – \(Self.format(end))" }
            return Self.format(resolvedStart ?? resolvedEnd ?? "")
        }
        return Self.format(resolvedStart ?? "")
    }

    /// Formats "YYYY", "YYYY-MM" or "YYYY-MM-DD" at its own granularity; anything else unchanged.
    static func format(_ value: String) -> String {
        let parts = value.split(separator: "-").map(String.init)
        guard let year = parts.first, year.count == 4, Int(year) != nil, parts.count <= 3 else { return value }
        var components = DateComponents(year: Int(year))
        if parts.count >= 2 { components.month = Int(parts[1]) }
        if parts.count == 3 { components.day = Int(parts[2]) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
        guard let date = calendar.date(from: components) else { return value }
        var style = Date.FormatStyle(timeZone: calendar.timeZone).year()
        if parts.count >= 2 { style = style.month(.abbreviated) }
        if parts.count == 3 { style = style.day() }
        return date.formatted(style)
    }
}

/// One file a document lists in its metadata, with whether Omnesis could read it.
struct DesktopAttachmentInfo: Hashable {
    let filename: String
    let mimeType: String?
    let size: Int64?
    let extracted: Bool
    let reason: String?
    let attachmentId: String?
    let url: String?

    /// "Indexed", "Too large", "Link only"…, as the portal labels an attachment's state.
    func status(hasDocument: Bool) -> String {
        if extracted { return hasDocument ? "Indexed" : "Extracted" }
        switch reason ?? "skipped" {
        case "type-excluded": return "Type not indexed"
        case "size-unknown": return "Size unknown"
        case "too-large": return "Too large"
        case "encrypted": return "Encrypted"
        case "no-text": return "No text found"
        case "extraction-failed": return "Extraction failed"
        case "download-failed": return "Download failed"
        case "reference-only": return "Link only"
        case "unsupported-type": return "Unsupported type"
        case "skipped": return "Skipped"
        default: return "Not indexed"
        }
    }
}

/// A person as the source itself lists them on the document, before Omnesis matched them.
struct DesktopListedPerson: Hashable {
    let role: String
    let name: String?
    let emails: [String]
    let phones: [String]

    var label: String {
        var parts: [String] = []
        if let name, !name.isEmpty { parts.append(name) }
        if !emails.isEmpty { parts.append("<" + emails.joined(separator: ", ") + ">") }
        if !phones.isEmpty { parts.append(phones.joined(separator: ", ")) }
        return parts.isEmpty ? "Unknown" : parts.joined(separator: " ")
    }
}

/// A person Omnesis linked to the document, with every role they have on it, strongest first.
struct DesktopDocumentPerson: Identifiable, Hashable {
    var id: String { person.personId }
    let person: PersonMention
    let roles: [String]
}

/// The roles a person can have on a document, named the way the portal names them.
enum DesktopPersonRole {
    static let order = ["sender", "author", "organizer", "from", "recipient", "to", "cc", "attendee", "participant", "owner", "contact", "mentioned"]

    /// The role on one person: "Sender", "Recipient", "Attendee"…
    static func label(_ role: String) -> String {
        switch role {
        case "sender", "from": "Sender"
        case "author": "Author"
        case "organizer": "Organizer"
        case "recipient", "to": "Recipient"
        case "cc": "Cc"
        case "attendee": "Attendee"
        case "participant": "Participant"
        case "owner": "Owner"
        case "contact": "Contact"
        case "mentioned": "Mentioned"
        default: role.prefix(1).uppercased() + role.dropFirst()
        }
    }

    /// The heading over everyone with one role: "Sender", "Recipients", "Attendees"…
    static func groupLabel(_ role: String) -> String {
        switch role {
        case "recipient", "to": "Recipients"
        case "attendee": "Attendees"
        case "participant": "Participants"
        default: label(role)
        }
    }

    static func compare(_ lhs: String, _ rhs: String) -> Bool {
        switch (order.firstIndex(of: lhs), order.firstIndex(of: rhs)) {
        case let (left?, right?): left < right
        case (.some, nil): true
        case (nil, .some): false
        case (nil, nil): lhs < rhs
        }
    }
}

/// What the document's metadata says, read the way the portal reads it.
struct DesktopDocumentFacts {
    let documentType: String?
    let sourceURL: String?
    let relevance: Double?
    let tags: [String]
    let listedPeople: [(role: String, people: [DesktopListedPerson])]
    let extras: [(key: String, value: String)]
    let parentExternalID: String?
    let attachmentInfos: [DesktopAttachmentInfo]

    init(_ document: DocumentDetail) {
        let meta: [String: JSONValue] = if case .object(let object) = document.metadata { object } else { [:] }
        documentType = document.documentType
        sourceURL = document.sourceUrl
        relevance = meta["relevanceScore"].flatMap(Self.number)
        tags = Self.strings(meta["tags"])
        var roles: [String] = []
        var grouped: [String: [DesktopListedPerson]] = [:]
        if case .array(let people)? = meta["people"] {
            for case .object(let person) in people {
                let role = Self.string(person["role"]) ?? "mentioned"
                if grouped[role] == nil { roles.append(role) }
                grouped[role, default: []].append(DesktopListedPerson(
                    role: role, name: Self.string(person["name"]),
                    emails: Self.strings(person["emails"]), phones: Self.strings(person["phones"])
                ))
            }
        }
        listedPeople = roles.map { ($0, grouped[$0] ?? []) }
        let extra: [String: JSONValue] = if case .object(let object)? = meta["extra"] { object } else { [:] }
        parentExternalID = Self.string(extra["parentExternalId"])
        var rows: [(String, String)] = []
        for key in extra.keys.sorted() where key != "attachments" {
            if key == "parentExternalId", parentExternalID != nil { continue }
            if let value = extra[key] { Self.flatten(value, path: key, into: &rows) }
        }
        extras = rows.map { key, value in
            switch key {
            case "mimeType": return ("Media type", value)
            case "originalFilename": return ("Original filename", value)
            case "sizeBytes":
                guard let bytes = Int64(value), bytes >= 0 else { return ("Size in bytes", value) }
                return ("Size", ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file))
            default: return (Self.detailLabel(key), value)
            }
        }
        var infos: [DesktopAttachmentInfo] = []
        if case .array(let items)? = extra["attachments"] {
            for case .object(let item) in items {
                infos.append(DesktopAttachmentInfo(
                    filename: Self.string(item["filename"]) ?? "Attachment",
                    mimeType: Self.string(item["mimeType"]),
                    size: item["size"].flatMap(Self.number).map { Int64($0) },
                    extracted: item["extracted"] == .bool(true),
                    reason: Self.string(item["reason"]),
                    attachmentId: Self.string(item["attachmentId"]),
                    url: Self.string(item["url"])
                ))
            }
        }
        attachmentInfos = infos
    }

    private static func string(_ value: JSONValue?) -> String? {
        if case .string(let text)? = value { return text }
        return nil
    }

    private static func strings(_ value: JSONValue?) -> [String] {
        guard case .array(let items)? = value else { return [] }
        return items.compactMap { if case .string(let text) = $0 { text } else { nil } }
    }

    private static func number(_ value: JSONValue) -> Double? {
        switch value {
        case .int(let number): Double(number)
        case .double(let number): number
        default: nil
        }
    }

    private static func detailLabel(_ key: String) -> String {
        key.components(separatedBy: ".").map { part in
            let words = part.replacingOccurrences(of: #"([a-z0-9])([A-Z])"#, with: "$1 $2", options: .regularExpression)
                .replacingOccurrences(of: "_", with: " ")
            return words.prefix(1).uppercased() + words.dropFirst()
        }.joined(separator: " › ")
    }

    private static func flatten(_ value: JSONValue, path: String, into rows: inout [(String, String)]) {
        switch value {
        case .object(let object):
            for key in object.keys.sorted() {
                if let inner = object[key] { flatten(inner, path: "\(path).\(key)", into: &rows) }
            }
        case .array(let items):
            let scalars = items.compactMap { item -> String? in
                switch item {
                case .string(let text): text
                case .int(let number): String(number)
                case .double(let number): String(number)
                case .bool(let flag): flag ? "true" : "false"
                default: nil
                }
            }
            rows.append((path, scalars.count == items.count ? scalars.joined(separator: ", ") : "\(items.count) items"))
        case .string(let text): rows.append((path, text))
        case .int(let number): rows.append((path, String(number)))
        case .double(let number): rows.append((path, String(number)))
        case .bool(let flag): rows.append((path, flag ? "true" : "false"))
        case .null: rows.append((path, "—"))
        }
    }

    /// One entry per person with all of their roles on the document, in the order they first appear.
    static func people(_ mentions: [PersonMention]) -> [DesktopDocumentPerson] {
        var order: [String] = []
        var first: [String: PersonMention] = [:]
        var roles: [String: [String]] = [:]
        for mention in mentions {
            if first[mention.personId] == nil {
                order.append(mention.personId)
                first[mention.personId] = mention
            }
            if roles[mention.personId]?.contains(mention.role) != true { roles[mention.personId, default: []].append(mention.role) }
        }
        return order.compactMap { id in
            first[id].map { DesktopDocumentPerson(person: $0, roles: (roles[id] ?? []).sorted(by: DesktopPersonRole.compare)) }
        }
    }

    /// Each listed file with the attachment document it became, matched on `attachmentId` and then
    /// on the filename, each document used once.
    static func attachmentRows(
        infos: [DesktopAttachmentInfo],
        children: [DocumentAttachment]
    ) -> [(info: DesktopAttachmentInfo, child: DocumentAttachment?)] {
        var claimed = Set<String>()
        let byId = infos.map { info -> DocumentAttachment? in
            guard let id = info.attachmentId, let child = children.first(where: { $0.attachmentId == id }) else { return nil }
            claimed.insert(child.id)
            return child
        }
        return zip(infos, byId).map { info, matched in
            if let matched { return (info, matched) }
            let child = children.first { !claimed.contains($0.id) && !$0.title.isEmpty && $0.title == info.filename }
            if let child { claimed.insert(child.id) }
            return (info, child)
        }
    }

    /// The attachment documents in the order the parent lists its files; unlisted ones after them.
    static func orderedAttachments(_ children: [DocumentAttachment], infos: [DesktopAttachmentInfo]) -> [DocumentAttachment] {
        var rank: [String: Int] = [:]
        for (index, info) in infos.enumerated() {
            if let id = info.attachmentId, rank[id] == nil { rank[id] = index }
        }
        guard !rank.isEmpty else { return children }
        return children.enumerated().sorted { lhs, rhs in
            let left = rank[lhs.element.attachmentId] ?? .max
            let right = rank[rhs.element.attachmentId] ?? .max
            return left == right ? lhs.offset < rhs.offset : left < right
        }.map(\.element)
    }
}
