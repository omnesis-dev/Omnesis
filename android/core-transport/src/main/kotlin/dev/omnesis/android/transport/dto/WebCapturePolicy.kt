// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/**
 * `GET /web-capture-policy` — what the browsers paired to the gateway may capture. The gateway
 * keeps it and every paired browser follows it.
 */
@Serializable
data class WebCapturePolicy(
    val pause: WebCapturePause? = null,
    val excludedDomains: List<String> = emptyList(),
    /** Null on a gateway that predates page screenshots. */
    val screenshots: WebCaptureScreenshots? = null,
)

/** Capture is paused: until [until] (Unix ms), or until the owner resumes it when null. */
@Serializable
data class WebCapturePause(val until: Long? = null)

/** [available] is false when the gateway has nowhere to keep screenshots. */
@Serializable
data class WebCaptureScreenshots(val enabled: Boolean = false, val available: Boolean = true)

@Serializable
data class WebCaptureScreenshotsBody(val enabled: Boolean)

@Serializable
data class ExcludeDomainBody(val domain: String, val purge: Boolean)

/** The policy after an exclusion, and how many captured pages were deleted with it. */
@Serializable
data class ExcludeDomainResult(val policy: WebCapturePolicy, val purged: Int = 0)
