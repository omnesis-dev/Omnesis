// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Swift program behind `apple-speech`. It reads 16 kHz mono float32 PCM
 * on stdin and prints one JSON object: `text`, `language` and timed
 * `segments`. `check` instead exits 0 when this Mac has the speech models.
 *
 * Apple's transcriber works in one language that must be named up front, so
 * without a hint the program tries each of the Mac's preferred languages (at
 * most three) on the loudest half minute and keeps the one it is most
 * confident in. macOS downloads a language's model on first use.
 */
export const APPLE_SPEECH_HELPER_SOURCE = `import AVFoundation
import Foundation
import Speech

let sampleRate = 16_000.0
let maxCandidates = 3
let sampleSeconds = 30

struct Segment: Encodable { let startMs: Int; let endMs: Int; let text: String }
struct Output: Encodable { let text: String; let language: String?; let segments: [Segment] }
struct Failure: Error, CustomStringConvertible { let description: String }

func fail(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(message.data(using: .utf8)!)
  exit(code)
}

@available(macOS 26.0, *)
func transcriber(_ locale: Locale) -> SpeechTranscriber {
  SpeechTranscriber(
    locale: locale, transcriptionOptions: [], reportingOptions: [],
    attributeOptions: [.audioTimeRange, .transcriptionConfidence])
}

@available(macOS 26.0, *)
func candidates(_ hint: String?) async -> [Locale] {
  let preferred = Locale.preferredLanguages
  if let hint {
    // The Mac's own variant of the language (en-GB) before a generic one.
    let matching = preferred.filter {
      Locale(identifier: $0).language.languageCode == Locale(identifier: hint).language.languageCode
    }
    if let locale = await SpeechTranscriber.supportedLocale(
      equivalentTo: Locale(identifier: matching.first ?? hint)) { return [locale] }
  }
  var found: [Locale] = []
  for name in preferred where found.count < maxCandidates {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: name)),
      !found.contains(where: { $0.language.languageCode == locale.language.languageCode })
    else { continue }
    found.append(locale)
  }
  if found.isEmpty,
    let english = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
  { return [english] }
  return found
}

/// Have macOS download the language's model, making room among the few this program may hold.
@available(macOS 26.0, *)
func install(_ locale: Locale, keeping: [Locale]) async throws {
  let module = transcriber(locale)
  if await AssetInventory.status(forModules: [module]) == .installed { return }
  let reserved = await AssetInventory.reservedLocales
  if reserved.count >= AssetInventory.maximumReservedLocales,
    let spare = reserved.first(where: { held in
      !keeping.contains { $0.identifier(.bcp47) == held.identifier(.bcp47) }
    }) { _ = await AssetInventory.release(reservedLocale: spare) }
  if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
    try await request.downloadAndInstall()
  }
}

func buffer(_ samples: ArraySlice<Float>, _ format: AVAudioFormat) throws -> AVAudioPCMBuffer {
  let source = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
  guard let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(samples.count))
  else { throw Failure(description: "could not allocate the audio buffer") }
  input.frameLength = AVAudioFrameCount(samples.count)
  samples.withUnsafeBufferPointer { input.floatChannelData![0].update(from: $0.baseAddress!, count: $0.count) }
  if format == source { return input }
  let capacity = AVAudioFrameCount((Double(samples.count) * format.sampleRate / sampleRate).rounded(.up)) + 1024
  guard let converter = AVAudioConverter(from: source, to: format),
    let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity)
  else { throw Failure(description: "could not convert the audio") }
  var sent = false
  var problem: NSError?
  converter.convert(to: output, error: &problem) { _, status in
    status.pointee = sent ? .endOfStream : .haveData
    defer { sent = true }
    return sent ? nil : input
  }
  if let problem { throw problem }
  return output
}

@available(macOS 26.0, *)
func transcribe(_ samples: ArraySlice<Float>, _ locale: Locale) async throws -> (Output, Double) {
  let module = transcriber(locale)
  guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
    throw Failure(description: "no audio format for \\(locale.identifier)")
  }
  // One second at a time: given minutes of audio in a single buffer, the
  // analyzer reports no error and drops a good part of the words.
  let step = Int(sampleRate)
  let pieces = try stride(from: samples.startIndex, to: samples.endIndex, by: step).map {
    AnalyzerInput(buffer: try buffer(samples[$0..<min($0 + step, samples.endIndex)], format))
  }
  let analyzer = SpeechAnalyzer(modules: [module])
  let reader = Task { () throws -> ([Segment], Double, Double) in
    var segments: [Segment] = []
    var confidence = 0.0
    var characters = 0.0
    for try await result in module.results where result.isFinal {
      for run in result.text.runs {
        guard let value = run.transcriptionConfidence else { continue }
        let length = Double(result.text[run.range].characters.count)
        confidence += value * length
        characters += length
      }
      let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      segments.append(Segment(
        startMs: Int(result.range.start.seconds * 1000), endMs: Int(result.range.end.seconds * 1000),
        text: text))
    }
    return (segments, confidence, characters)
  }
  let stream = AsyncStream<AnalyzerInput> { continuation in
    pieces.forEach { continuation.yield($0) }
    continuation.finish()
  }
  if let last = try await analyzer.analyzeSequence(stream) {
    try await analyzer.finalizeAndFinish(through: last)
  } else {
    await analyzer.cancelAndFinishNow()
  }
  let (segments, confidence, characters) = try await reader.value
  return (
    Output(
      text: segments.map(\\.text).joined(separator: " "),
      language: segments.isEmpty ? nil : locale.language.languageCode?.identifier, segments: segments),
    characters > 0 ? confidence / characters : 0
  )
}

/// The loudest stretch, so a quiet opening does not decide the language.
func loudest(_ samples: [Float]) -> ArraySlice<Float> {
  let size = sampleSeconds * Int(sampleRate)
  if samples.count <= size { return samples[...] }
  let hop = Int(sampleRate)
  let energy = stride(from: 0, to: samples.count, by: hop).map { start in
    samples[start..<min(start + hop, samples.count)].reduce(Float(0)) { $0 + $1 * $1 }
  }
  var best = 0
  var most = -Float.infinity
  for start in 0...(energy.count - sampleSeconds) {
    let sum = energy[start..<(start + sampleSeconds)].reduce(0, +)
    if sum > most { most = sum; best = start }
  }
  return samples[(best * hop)..<min(best * hop + size, samples.count)]
}

@available(macOS 26.0, *)
func run(_ hint: String?) async throws {
  let bytes = FileHandle.standardInput.readDataToEndOfFile()
  let samples = bytes.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
  var output = Output(text: "", language: nil, segments: [])
  if !samples.isEmpty {
    let locales = await candidates(hint)
    guard var chosen = locales.first else { throw Failure(description: "no supported language") }
    for locale in locales { try await install(locale, keeping: locales) }
    if locales.count > 1 {
      var most = -1.0
      for locale in locales {
        let (_, confidence) = try await transcribe(loudest(samples), locale)
        if confidence > most { most = confidence; chosen = locale }
      }
    }
    output = try await transcribe(samples[...], chosen).0
  }
  FileHandle.standardOutput.write(try JSONEncoder().encode(output))
}

guard #available(macOS 26.0, *) else { fail("macOS 26 or later is required", 3) }
guard SpeechTranscriber.isAvailable else { fail("this Mac does not have Apple's speech models", 3) }
let argument = CommandLine.arguments.dropFirst().first
if argument == "check" { exit(0) }
do { try await run(argument) } catch { fail("speech error: \\(error)", 4) }
`;
