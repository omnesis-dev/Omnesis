// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Rewrites parsed inline Markdown nobody has vouched for, such as an answer waiting for its owner's decision, so that
/// every address it carries can be read.
///
/// A link's label is whatever its author typed, and an image shows only its alternative text, so either can carry an
/// address the reader never sees. Each address is printed after the text that carries it, unless that text already is
/// the address. Only a web link stays tappable.
///
/// Direction controls written as character references, such as `&#x202E;`, appear only once the Markdown is parsed, so
/// they are removed here as well as from the source text.
public func markdownShowingDestinations(_ text: AttributedString) -> AttributedString {
    let text = withoutDirectionControls(text)
    var result = AttributedString()
    for run in text.runs[\.link, \.imageURL] {
        let (link, image, range) = run
        var piece = AttributedString(text[range])
        if let link, !isWebAddress(link) { piece.link = nil }
        result += piece
        let label = String(text[range].characters)
        if let image { result += destination("image: " + image.absoluteString) }
        if let link, label != link.absoluteString { result += destination(link.absoluteString) }
    }
    return result
}

/// The text without the characters that embed, override or isolate a writing direction. They are invisible and reorder
/// what surrounds them, so an address could read as another one.
public func withoutDirectionControls(_ text: String) -> String {
    guard text.unicodeScalars.contains(where: isDirectionControl) else { return text }
    return String(String.UnicodeScalarView(text.unicodeScalars.filter { !isDirectionControl($0) }))
}

private func withoutDirectionControls(_ text: AttributedString) -> AttributedString {
    guard text.unicodeScalars.contains(where: isDirectionControl) else { return text }
    return text.runs.reduce(into: AttributedString()) { result, run in
        result += AttributedString(withoutDirectionControls(String(text[run.range].characters)), attributes: run.attributes)
    }
}

private func isDirectionControl(_ scalar: Unicode.Scalar) -> Bool {
    (0x202A ... 0x202E).contains(scalar.value) || (0x2066 ... 0x2069).contains(scalar.value)
}

/// The address in a left-to-right isolate, so right-to-left letters around it cannot reorder it.
private func destination(_ address: String) -> AttributedString {
    AttributedString(" (\u{2066}\(address)\u{2069})")
}

private func isWebAddress(_ url: URL) -> Bool {
    ["http", "https"].contains(url.scheme?.lowercased() ?? "") && url.host != nil
}
