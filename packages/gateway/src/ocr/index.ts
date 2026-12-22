// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * OCR subsystem — recognizes text in image and scanned-PDF attachments so it
 * becomes searchable. Mirrors the `transcribe/` subsystem: a lifecycle-owning
 * service resolves the `ocr` capability through the shared InferenceRegistry
 * and dispatches to one of several backends (Apple Vision, a llama.cpp vision
 * GGUF, an OpenAI-compatible vision server, Tesseract, or a synthetic replay
 * backend for tests). Images are held only for the duration of a request —
 * nothing is persisted.
 */

import { appleVisionProblem } from "./apple-vision-ocr.js";
import { tesseractDefaultAvailable } from "./tesseract-ocr.js";

/** Prefer on-device Vision, then an existing local Tesseract installation. */
export async function availableNativeOcr(): Promise<"apple-vision" | "tesseract" | undefined> {
  if ((await appleVisionProblem()) === null) return "apple-vision";
  if (await tesseractDefaultAvailable()) return "tesseract";
  return undefined;
}

export { OcrService, OcrTimeoutError, MAX_IMAGE_BYTES } from "./ocr-service.js";
