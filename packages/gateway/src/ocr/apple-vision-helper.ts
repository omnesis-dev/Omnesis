// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Headless Vision OCR: read an image path (argv[1]), print recognized lines. */
export const HELPER_SWIFT_SOURCE = `import Foundation
import Vision
import AppKit

guard CommandLine.arguments.count > 1 else { exit(2) }
let path = CommandLine.arguments[1]
if path == "--check" {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  guard let languages = try? request.supportedRecognitionLanguages(), !languages.isEmpty else { exit(5) }
  exit(0)
}
guard let image = NSImage(contentsOfFile: path),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(3) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
if CommandLine.arguments.count > 2 { request.recognitionLanguages = [CommandLine.arguments[2]] }
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do {
  try handler.perform([request])
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  print(lines.joined(separator: "\\n"))
} catch {
  FileHandle.standardError.write("vision error: \\(error)".data(using: .utf8)!)
  exit(4)
}
`;
