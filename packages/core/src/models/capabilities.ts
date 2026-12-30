// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Capability interfaces — the contracts consumers depend on.
 *
 * Each interface defines what a capability provides, not how it's
 * implemented. The search pipeline imports `EmbedCapability`; the
 * indexer imports `EmbedCapability`; neither knows whether the
 * implementation is a local GGUF, an HTTP server, or a cloud API.
 *
 * Backend implementations (in-process, HTTP, Anthropic) fulfil one
 * or more of these interfaces. The InferenceRegistry resolves config
 * into concrete instances.
 */

export interface EmbedCapability {
  embed(texts: string[]): Promise<Float32Array[]>;
  embedQuery(query: string): Promise<Float32Array>;
  dispose(): Promise<void>;
}

/** The roles whose models read pictures for search: the Image Understanding experiment. */
export function isImageRole(role: string): role is "image-embedder" | "image-captioner" {
  return role === "image-embedder" || role === "image-captioner";
}

/** One picture handed to an {@link ImageEmbedCapability}. */
export interface EmbeddableImage {
  bytes: Uint8Array;
  mimeType: string;
}

/**
 * Embeds pictures and the words people look for them with into one vector
 * space, so a query's nearest pictures are the ones that show it. Independent
 * of {@link EmbedCapability}: its vectors live in their own index and are only
 * ever compared with each other.
 */
export interface ImageEmbedCapability {
  readonly modelId: string;
  /** One unit-length vector for the picture; throws {@link ImageUnreadableError} for one the model refuses. */
  embedImage(image: EmbeddableImage, opts?: { signal?: AbortSignal }): Promise<Float32Array>;
  /** The unit-length vector of a search's words. */
  embedQuery(query: string, opts?: { signal?: AbortSignal }): Promise<Float32Array>;
  dispose(): Promise<void>;
}

/** The model answered that it cannot read this picture; asking again gets the same answer. */
export class ImageUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageUnreadableError";
  }
}

/** A picture sent beside a prompt. */
export interface CompletionImage {
  bytes: Uint8Array;
  mimeType: string;
}

export interface CompletionOptions {
  maxTokens?: number;
  temperature?: number;
  stop?: readonly string[];
  /**
   * Pictures the prompt is about, placed before it. Only a backend whose model
   * reads pictures can answer; a local GGUF provider rejects the call.
   */
  images?: readonly CompletionImage[];
  /**
   * Ask for the answer at once, without the model thinking first, on a server
   * that lets a request say so. A reasoning setting the owner chose wins.
   */
  withoutThinking?: boolean;
  /** Stops the call, and the request behind it where the backend can. */
  signal?: AbortSignal;
}

/**
 * Single-shot text completion — prompt in, text out. The generic contract for
 * the non-conversational model calls Omnesis makes internally: the entailment
 * firewall's verdict pass and the token-identity classifier both drive a model
 * this way. Distinct from the agent contract, which is streaming and tool-aware.
 *
 * Implementations wrap a local GGUF, an OpenAI-compatible HTTP server, or the
 * Anthropic Messages API, so a caller never learns where inference runs.
 */
export interface CompleteCapability {
  readonly name: string;
  readonly modelId: string;
  complete(prompt: string, opts?: CompletionOptions): Promise<string>;
  /**
   * Like `complete`, but also returns the token usage the backend reported
   * (null when it reports none). Optional — HTTP-backed implementations
   * expose it for cost accounting; local GGUF providers, which have no
   * billable usage to report, omit it and callers fall back to `complete`.
   * `truncated` is set when the model ran out of output before it was done.
   */
  completeWithUsage?(
    prompt: string,
    opts?: CompletionOptions,
  ): Promise<{
    text: string;
    usage: { promptTokens: number; completionTokens: number } | null;
    truncated?: boolean;
  }>;
  dispose(): Promise<void>;
}

/**
 * Output of a speech-to-text transcription. `text` is the spoken content
 * as plain text (empty string when no speech was detected). `language`
 * and `durationSec` are best-effort metadata the backend surfaces when it
 * knows them — they ride along into the document so a downstream consumer
 * can flag a non-default language or a clipped clip without re-decoding.
 */
export interface TranscriptionResult {
  text: string;
  /** Detected language as an ISO-639-1 code (e.g. "en", "fr"), when known. */
  language?: string;
  /** Duration of the source audio in seconds, when known. */
  durationSec?: number;
  /**
   * The transcript as timed segments, in order, when the backend reports
   * them. Their texts joined make `text`.
   */
  segments?: TranscriptSegment[];
}

/** One timed stretch of a transcript; times are ms from the start of the audio. */
export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

/**
 * Speech-to-text. Takes raw audio bytes (any container/codec — the backend
 * owns decoding) plus the MIME type, and returns the transcript. Backends:
 * a local Whisper model (whisper.cpp), an OpenAI-compatible HTTP
 * transcription server, or a deterministic synthetic transcriber for tests. Unlike the other capabilities this one consumes
 * binary input, so it is the single seam where audio enters the model layer.
 */
export interface TranscribeCapability {
  readonly name: string;
  readonly modelId: string;
  /**
   * Known vocabulary adapter runtime; absent means hints are unsupported.
   * `smart-whisper` is the in-process whisper.cpp binding; `openai-prompt` is
   * the `prompt` field of an OpenAI-compatible transcription endpoint.
   */
  readonly vocabularyRuntime?: "smart-whisper" | "openai-prompt";
  transcribe(
    audio: Uint8Array,
    mimeType: string,
    opts?: {
      /** ISO-639-1 hint to skip language auto-detection. */
      language?: string;
      /**
       * The least time to allow each request (each ten-minute chunk of a long
       * recording) before giving the transcription up. A caller nobody is
       * waiting on (a queued voice note) may grant more than a backend's own
       * deadline so a slow host still finishes.
       */
      minTimeoutMs?: number;
      /** Ranked personal vocabulary; the backend owns its hint encoding. */
      vocabulary?: import("../transcription.js").TranscriptionVocabulary;
      /** Conservative hint token budget, capped by the recognizer adapter. */
      maxPromptTokens?: number;
      /** Aborted when nobody is waiting for the transcript any more. */
      signal?: AbortSignal;
      /**
       * Ask for timed `segments`. A backend that has them for free may return
       * them regardless; one that needs a different request asks only when set.
       */
      segments?: boolean;
    },
  ): Promise<TranscriptionResult>;
  /** Native owners report pending or terminal process cleanup without exposing model input. */
  cleanupFailure?(): unknown;
  dispose(): Promise<void>;
}

/**
 * Output of an OCR pass over an image (or a rasterized PDF page). `text` is
 * the recognized text as plain text, reading-order joined with line breaks
 * (empty string when no text was found). `language` and `pages` are
 * best-effort metadata a backend surfaces when it knows them — `pages` counts
 * the rasterized PDF pages OCR'd, and rides into the document so a downstream
 * consumer can flag a non-default language or a multi-page scan.
 *
 * Note: per-region bounding boxes and per-region confidence are deliberately
 * NOT part of this contract. They are backend-specific (classical engines and
 * Apple Vision emit them; prompt-driven VLM backends generally do not), so the
 * shared seam carries only the text that every backend can produce.
 */
export interface OcrResult {
  text: string;
  /** Detected language as an ISO-639-1 code (e.g. "en", "fr"), when known. */
  language?: string;
  /** Number of pages in the rasterized PDF, when known. */
  pages?: number;
  /**
   * Per-page recognized text for a PDF, page-aligned (page N → index N-1).
   * Pages not OCR'd carry an empty string. Present only for PDF OCR; it lets a
   * caller interleave OCR'd image-only pages with the PDF's native text layer
   * page by page, rather than treating the whole document as one or the other.
   */
  pageTexts?: string[];
}

/**
 * Optical character recognition. Takes raw image bytes (or a PDF the backend
 * rasterizes itself) plus the MIME type, and returns the recognized text.
 * Backends: Apple Vision (macOS), a llama.cpp vision GGUF, an OpenAI-compatible
 * vision server (vLLM / llama-server), Tesseract, or a deterministic synthetic
 * recognizer for tests. Like transcription this consumes binary input, so it is
 * a seam where images enter the model layer; the bytes are never persisted.
 */
export interface OcrCapability {
  readonly name: string;
  readonly modelId: string;
  recognize(
    image: Uint8Array,
    mimeType: string,
    opts?: {
      /** ISO-639-1 hint to bias language-specific recognition. */
      language?: string;
      /**
       * Aborts when the caller stops waiting. A backend that can stop its work
       * (an HTTP request, a subprocess) does, and rejects; one that cannot
       * finishes and its result is discarded.
       */
      signal?: AbortSignal;
    },
  ): Promise<OcrResult>;
  dispose(): Promise<void>;
}

/**
 * Verdict of an entailment check: does a quoted piece of evidence actually
 * establish a claim? `entailment` = the evidence supports the claim at its
 * stated modality; `neutral` = the evidence merely relates to the claim's
 * topic without establishing it; `contradiction` = the evidence undercuts it.
 * `probability` and `raw` are best-effort extras a backend surfaces when it
 * has them (a calibrated checker's score; the raw model output for audit).
 */
export interface EntailVerdict {
  label: "entailment" | "neutral" | "contradiction";
  probability?: number;
  raw?: string;
}

/**
 * Entailment verification — judges whether `evidence` (a verbatim source
 * quote) establishes `claim`. Backs the annotation write gate's entailment
 * firewall: a claim only persists as a memory prior when its cited quote
 * actually supports it. Implementations MUST throw (rather than guess a
 * verdict) when they cannot produce a judgement — callers treat a throw as
 * "verifier unavailable" and fail open, which is safer than a fabricated
 * verdict silently blocking or approving writes.
 */
export interface EntailCapability {
  verify(input: {
    claim: string;
    evidence: string;
    /** Untrusted interpretation constraints; never additional evidence. */
    context?: string;
    /** Internal proof protocols; omitted uses the default contextual or scalar verifier. */
    assessment?: "annotation_atomic" | "answer_segments";
    /** Local guard after queueing and before each transport attempt, including repairs.
     * A throw cancels the attempted dispatch. Never serialize this callback. */
    beforeAttempt?: () => void;
    /** Prevent release and further attempts after cancellation; transport may finish in flight. */
    signal?: AbortSignal;
    /**
     * Work that can wait its turn: it yields to every other caller, may wait
     * this long for capacity, and gets the whole call limit once it starts. A
     * verifier with no queue ignores it, so `signal` must still bound the total.
     */
    background?: { queueWaitMs: number; callMs: number };
  }): Promise<EntailVerdict>;
  dispose(): Promise<void> | void;
}

export type CapabilityRole =
  | "embedder"
  | "image-embedder"
  | "image-captioner"
  | "agent"
  | "privacy-reviewer"
  | "transcriber"
  | "ocr"
  | "background-agent"
  | "watch-compiler"
  | "watch-judge"
  | "entailment-verifier"
  | "decision"
  | "speech-to-speech";

export const CAPABILITY_ROLES = [
  "embedder",
  "image-embedder",
  "image-captioner",
  "agent",
  "privacy-reviewer",
  "transcriber",
  "ocr",
  "background-agent",
  "watch-compiler",
  "watch-judge",
  "entailment-verifier",
  "decision",
  "speech-to-speech",
] as const;

/** Roles served by Codex turns. Embedding vectors and audio need other protocols. */
export const CODEX_SUPPORTED_ROLES: readonly CapabilityRole[] = [
  "agent",
  "privacy-reviewer",
  "background-agent",
  "watch-compiler",
  "watch-judge",
  "entailment-verifier",
  "ocr",
  "image-captioner",
];

/** Roles served by Claude Code turns: the same chat, judgement and vision roles. */
export const CLAUDE_CODE_SUPPORTED_ROLES: readonly CapabilityRole[] = CODEX_SUPPORTED_ROLES;

/**
 * Presentation metadata for a capability — the title, plain-language
 * description, and a Lucide-style icon slug. Lives here (not in the portal)
 * so the gateway, the CLI, and the portal all read one source of truth for
 * "what is this capability for". The `icon` slug names a Lucide glyph the
 * portal maps to inline SVG; it is purely cosmetic and carries no behaviour.
 *
 * This is generic capability metadata, not source-specific knowledge — every
 * capability is provider-agnostic, so describing what an Embedder does belongs
 * with the capability definition, the same way `CAPABILITY_ROLES` does.
 */
export interface CapabilityMetadata {
  /** Stable role id. */
  readonly role: CapabilityRole;
  /** Model to inherit when the assignment is omitted or cleared. */
  readonly fallbackRole?: "agent";
  /** Human-readable title shown on the card and detail page. */
  readonly title: string;
  /** Plain-language description of what it is used for. */
  readonly description: string;
  /** Additional uses appended by the gateway only when experimental features are visible. */
  readonly experimentalDescription?: string;
  /** Lucide icon slug (e.g. "binary", "sparkles"); the portal maps it to SVG. */
  readonly icon: string;
  /**
   * When true, the capability is plumbed through the system but not yet
   * surfaced as a card in the portal (e.g. a role whose implementation is
   * still planned). Consumers that render the capability grid skip it.
   */
  readonly hidden?: boolean;
  /**
   * When true, the capability only exists to serve an experimental feature
   * (e.g. the annotation write gate's entailment firewall). The gateway omits it from the capability grid
   * unless experimental mode is on, so an operator who never opted in is not
   * shown a model role they cannot use. See `experimentalVisible()`.
   */
  readonly experimental?: boolean;
  /**
   * Display grouping for the capability grid. `core` capabilities power the
   * always-on substrate — embedding for search, OCR and transcription during
   * ingest, the egress reviewer. `cognition` capabilities reason about what
   * the corpus means, whether a person asked for it (the interactive agent),
   * Brain decided on its own, or a Watch needs a bounded semantic verdict.
   * Clients render the two groups as separate sections.
   *
   * The line is not "uses a model" — embedding and OCR do. It is whether the
   * component reasons about what the user's records mean.
   */
  readonly section: "core" | "cognition";
  /**
   * Set when only a special family of backend can serve the role, so a
   * client's ordinary model picker (local models, chat backends) does not
   * describe what works for it. `typed-decision` roles take typed-decision
   * backends such as TypeSafe, or in experimental mode a local or HTTP chat
   * model read through its token probabilities — never a cloud chat runtime. Absent for every role an
   * ordinary model serves.
   */
  readonly backendFamily?: "typed-decision" | "speech-to-speech";
}

/**
 * Ordered capability metadata. The portal renders one card per entry in this
 * order; new capabilities added to `CAPABILITY_ROLES` should get an entry here
 * (the TS `Record` type makes a missing entry a compile error).
 */
export const CAPABILITY_METADATA: Readonly<Record<CapabilityRole, CapabilityMetadata>> = {
  embedder: {
    role: "embedder",
    title: "Embedder",
    description:
      "Turns your documents into vectors so search can find things by meaning, not just exact words.",
    icon: "binary",
    section: "core",
  },
  "image-embedder": {
    role: "image-embedder",
    title: "Image search",
    description:
      "Finds photos and picture attachments by what they show. Reads the small copies your gateway keeps, with a model that understands both pictures and words. Text search works the same with or without it.",
    icon: "image",
    section: "core",
  },
  "image-captioner": {
    role: "image-captioner",
    title: "Image descriptions",
    description:
      "Writes a short description of each photo and picture attachment, so text search and the assistant can use what it shows. Reads the small copies your gateway keeps, with a chat model that understands pictures.",
    icon: "captions",
    section: "core",
  },
  // Interactive cognition: reasoning over the corpus in response to a person,
  // rather than a pipeline step. Grouped with the background cognition roles
  // for that reason, not with the always-on ingest/search capabilities.
  agent: {
    role: "agent",
    title: "Agent",
    description:
      "The model for chats and Tell Omnesis notes from the portal and companion apps. Also powers every step of Deep Research — the planner, the parallel readers, and the final cited report.",
    icon: "bot",
    section: "cognition",
  },
  "privacy-reviewer": {
    role: "privacy-reviewer",
    fallbackRole: "agent",
    title: "Privacy reviewer",
    description:
      "Checks answers against your privacy policy without using tools before sharing them with external agents. Uses the Agent model unless you choose a different model here.",
    icon: "shield-check",
    section: "core",
  },
  transcriber: {
    role: "transcriber",
    title: "Transcriber",
    description: "Converts voice notes and audio into searchable text as sources sync.",
    icon: "mic",
    section: "core",
  },
  ocr: {
    role: "ocr",
    title: "OCR",
    description: "Reads text out of images and scanned PDFs so they become searchable.",
    icon: "scan-text",
    section: "core",
  },
  "background-agent": {
    role: "background-agent",
    fallbackRole: "agent",
    title: "Brain agent",
    description:
      "Uses the Agent model for background work unless you choose another model here. Turn on Brain in Omnesis Lab to enable task suggestions, memory maintenance and model-based people judgements.",
    icon: "bot",
    experimental: true,
    section: "cognition",
  },
  "watch-compiler": {
    role: "watch-compiler",
    fallbackRole: "agent",
    title: "Watch compiler",
    description:
      "Turns requests into Watches using read tools over your corpus. Uses the Agent model unless you choose another model here.",
    icon: "scan-search",
    experimental: true,
    section: "cognition",
  },
  "watch-judge": {
    role: "watch-judge",
    fallbackRole: "agent",
    title: "Watch judge",
    description:
      "Evaluates evidence when Watches is on in Omnesis Lab. Uses the Agent model by default. Choose a different model here if Agent uses Replay or a Responses-only HTTP backend.",
    icon: "scan-search",
    experimental: true,
    section: "cognition",
  },
  "entailment-verifier": {
    role: "entailment-verifier",
    fallbackRole: "agent",
    title: "Entailment verifier",
    description:
      "Checks whether quoted evidence supports a memory claim. Uses the Agent model unless you choose another model here. A small, fast chat model can handle this check.",
    icon: "shield-check",
    experimental: true,
    section: "cognition",
  },
  "speech-to-speech": {
    role: "speech-to-speech",
    title: "Speech to speech",
    description:
      "Listens and speaks during live calls. Uses OpenAI Live; the separately configured agent handles research and tools. Audio is sent to OpenAI.",
    icon: "mic",
    experimental: true,
    section: "core",
    backendFamily: "speech-to-speech",
  },
  // Typed decisions select a route or score significance; the selected agent
  // handles any subsequent work. TypeSafe serves this role; in experimental
  // mode a local or HTTP chat model whose token probabilities give the typed
  // answer can serve it too.
  decision: {
    role: "decision",
    title: "Decision model",
    description:
      "Makes small routing and scoring decisions: whether an Apple Watch capture asks for a response or is a note to save, and, when the mention worth gate is on, which email dates time queries leave out. Runs on a decision model — Ollaya or Ollama on this machine, TypeSafe Jev, or a hosted decision API — which receives the transcript or email excerpt.",
    experimentalDescription:
      "In experimental mode, the model also receives evidence from Watches with decision nodes, routes browser Find and helps the Brain prioritize, check memory and task changes, and select observations for briefs using the supplied context. A local or HTTP chat model that returns token log-probabilities can serve it too, though it may need the decision thresholds moved to match its scores.",
    icon: "scale",
    section: "cognition",
    backendFamily: "typed-decision",
  },
};
