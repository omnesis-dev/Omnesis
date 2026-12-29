// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

enum ShareError: Error, Equatable {
    case unavailable, ownerChanged, tooLarge, unsupported, empty, duplicate, invalidResponse, full
    case rejected(Int)
}

struct SharePreferences: Codable, Sendable, Equatable {
    enum Policy: String, Codable, Sendable { case always, ask, never }
    enum Depth: String, Codable, Sendable { case metadata, full }
    var policy: Policy = .always
    var depth: Depth = .full
    var rules: [String: Policy] = [:]
    /// Optional for preferences saved before per-site depths were recorded.
    var depths: [String: Depth]?

    mutating func remember(_ parts: [SharePart]) {
        for part in parts where part.kind == .url && !part.sensitive {
            guard let host = part.host else { continue }
            rules[host] = part.enrich ? .always : .never
            if depths == nil { depths = [:] }
            depths?[host] = part.enrich ? part.depth : nil
        }
    }

    func policy(for part: SharePart) -> Policy {
        guard part.kind == .url, let host = part.host else { return .never }
        if part.sensitive { return .never }
        return rules[host] ?? policy
    }
}

struct SharePart: Identifiable, Sendable, Equatable, Encodable {
    enum Kind: String, Encodable, Sendable { case url, text, file }
    let id = UUID()
    let kind: Kind
    var value: String
    var title: String?
    var source: URL?
    var mimeType: String?
    var enrich = false
    var keepOriginal = false
    var transcribe = false
    var offsetSeconds: Int?
    var fields: [ShareContactField] = []
    var details = SharePreviewDetails()
    var qrText: [String] = []
    var selectedText: String {
        fields.isEmpty ? value : fields.filter(\.selected).map(\.value).joined(separator: "\n")
    }

    var depth: SharePreferences.Depth = .full

    var host: String? {
        Self.webLink(value)?.host?.lowercased()
    }

    var sensitive: Bool {
        guard let link = Self.webLink(value) else { return true }
        let data = (link.absoluteString.removingPercentEncoding ?? value).lowercased()
        return SharePreviewDetails.sensitive(data) || [
            "token",
            "password",
            "secret",
            "invite",
            "login",
            "signature",
            "unsubscribe",
            "action=",
            "code=",
            "access_key",
            "auth",
            "reset",
            "session",
            "verify",
            "payment",
            "checkout",
        ].contains(where: data.contains)
    }

    var isImage: Bool {
        mimeType?.hasPrefix("image/") == true
    }

    var isAudio: Bool {
        mimeType?.hasPrefix("audio/") == true
    }

    private enum CodingKeys: CodingKey {
        case kind, name, text, url, title, mimeType, enrich, keepOriginal, transcribe, offsetSeconds, qrText
    }

    func encode(to encoder: Encoder) throws {
        var output = encoder.container(keyedBy: CodingKeys.self)
        try output.encode(kind, forKey: .kind)
        switch kind {
        case .url:
            guard Self.webLink(value) != nil else { throw ShareError.unsupported }
            try output.encode(value, forKey: .url)
            try output.encodeIfPresent(title?.limited(to: 512), forKey: .title)
            if let offsetSeconds {
                guard (0 ... 604_800).contains(offsetSeconds) else { throw ShareError.tooLarge }
                try output.encode(offsetSeconds, forKey: .offsetSeconds)
            }
            try output.encode(enrich && !sensitive ? depth.rawValue : "off", forKey: .enrich)
        case .text:
            guard !selectedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  selectedText.utf16.count <= 65536 else { throw ShareError.tooLarge }
            try output.encode(selectedText, forKey: .text)
        case .file:
            guard let mimeType, ShareFilePolicy.accepted.contains(mimeType), mimeType != "text/vcard",
                  !ShareFilePolicy.blockedName(value), source != nil else { throw ShareError.unsupported }
            try output.encode(Self.filename(value), forKey: .name)
            try output.encode(mimeType, forKey: .mimeType)
            try output.encode(keepOriginal && !isImage, forKey: .keepOriginal)
            if isAudio { try output.encode(transcribe, forKey: .transcribe) }
            if isImage, !qrText.isEmpty {
                guard qrText.count <= 8, qrText.allSatisfy({
                    !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf16.count <= 2048
                }) else { throw ShareError.tooLarge }
                try output.encode(qrText, forKey: .qrText)
            }
        }
    }

    static func webLink(_ text: String) -> URL? {
        guard text.utf16.count <= 8192,
              let url = URL(string: text, encodingInvalidCharacters: false),
              let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
        return url
    }

    /// Text shares can contain a quote next to a URL. Preserve the supplied
    /// text intact and require a visible link row before any network lookup.
    static func fromText(_ text: String, title: String? = nil) throws -> [SharePart] {
        guard text.utf16.count <= 65536 else { throw ShareError.tooLarge }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw ShareError.empty }
        if webLink(trimmed) != nil {
            return [SharePart(kind: .url, value: trimmed, title: title)]
        }
        var parts = [SharePart(kind: .text, value: text)]
        let detector = try NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        detector.enumerateMatches(in: text, range: NSRange(text.startIndex..., in: text)) { match, _, stop in
            guard let match, let range = Range(match.range, in: text) else { return }
            let candidate = String(text[range])
            guard webLink(candidate) != nil, !parts.contains(where: { $0.value == candidate }) else { return }
            parts.append(SharePart(kind: .url, value: candidate))
            if parts.count == ShareCapture.maxItems { stop.pointee = true }
        }
        return parts
    }

    static func filename(_ raw: String) -> String {
        let name = raw
            .components(separatedBy: .controlCharacters.union(CharacterSet(charactersIn: "/\\:\"")))
            .joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .limited(to: 255)
        return ["", ".", ".."].contains(name) ? "Attachment" : name
    }
}

extension String {
    fileprivate func limited(to count: Int) -> String {
        String(decoding: utf16.prefix(count), as: UTF16.self)
    }
}

struct ShareCapture: Encodable, Sendable {
    static let maxItems = 16
    static let maxBytes = 32 * 1024 * 1024
    let id: String
    let capturedAt: String
    let capturedTimeZoneId: String
    let capturedUtcOffsetSeconds: Int
    let surface = "ios-share"
    let appendTo: String?
    let text: String?
    let items: [SharePart]

    init(
        id: UUID = UUID(),
        date: Date = Date(),
        zone: TimeZone = .current,
        appendTo: String? = nil,
        annotation: String,
        items: [SharePart]
    ) throws {
        guard !items.isEmpty else { throw ShareError.empty }
        guard items.count <= Self.maxItems, annotation.utf16.count <= 8192 else { throw ShareError.tooLarge }
        if let appendTo, UUID(uuidString: appendTo) == nil { throw ShareError.unsupported }
        self.appendTo = appendTo
        self.id = id.uuidString.lowercased()
        capturedAt = ISO8601DateFormatter().string(from: date)
        capturedTimeZoneId = zone.identifier
        capturedUtcOffsetSeconds = zone.secondsFromGMT(for: date)
        let trimmed = annotation.trimmingCharacters(in: .whitespacesAndNewlines)
        text = trimmed.isEmpty ? nil : trimmed
        self.items = items
    }

    /// Stream into the App Group instead of retaining an additional copy of
    /// every selected file in the extension's memory. Local paths never leave
    /// this device. Only generated indices appear in multipart headers.
    func write(to file: URL, boundary: String) throws {
        var budget = Self.maxBytes
        for item in items where item.kind == .file {
            guard let source = item.source else { throw ShareError.unsupported }
            budget -= try ShareProviderLoader.size(source, budget: budget)
        }
        let note = try JSONEncoder().encode(self)
        try Data().write(to: file, options: .withoutOverwriting)
        let output = try FileHandle(forWritingTo: file)
        defer { try? output.close() }
        func write(_ value: String) throws {
            try output.write(contentsOf: Data(value.utf8))
        }
        try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\n")
        try output.write(contentsOf: note)
        var remaining = Self.maxBytes
        for (index, item) in items.enumerated() where item.kind == .file {
            guard let source = item.source, let mime = item.mimeType else { throw ShareError.unsupported }
            try ShareFilePolicy.validate(source, mime: mime, name: item.value)
            try write("\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"item\(index)\"; filename=\"item\(index)\"\r\n")
            try write("Content-Type: \(mime)\r\n\r\n")
            let input = try FileHandle(forReadingFrom: source)
            defer { try? input.close() }
            let before = remaining
            while let block = try input.read(upToCount: 65536), !block.isEmpty {
                try Task.checkCancellation()
                remaining -= block.count
                guard remaining >= 0 else { throw ShareError.tooLarge }
                try output.write(contentsOf: block)
            }
            guard before > remaining else { throw ShareError.empty }
        }
        try write("\r\n--\(boundary)--\r\n")
        try output.synchronize()
    }
}

struct ShareReceipt: Decodable, Equatable, Sendable {
    struct Item: Decodable, Equatable, Sendable {
        let kind: String
        let name: String
        let status: String
        var text: String?
        var url: String?
        var hasOriginal: Bool?
        var mimeType: String?
        var offsetSeconds: Int?
        var documentId: String?
        var title: String?
        var enrich: String?
        var size: Int?
        var refreshState: String?
        /// The small copy the gateway keeps of a shared picture.
        var preview: DocumentPreview?
    }

    let id: String
    let status: String
    var items: [Item]?

    static func verified(_ data: Data, id: String) throws -> ShareReceipt {
        guard let result = try? JSONDecoder().decode(Self.self, from: data),
              result.id == id, ["pending", "ready", "partial"].contains(result.status)
        else { throw ShareError.invalidResponse }
        return result
    }
}
