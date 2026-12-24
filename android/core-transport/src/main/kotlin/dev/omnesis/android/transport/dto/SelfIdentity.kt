// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/** An address the gateway thinks may be the owner's own, from an account they connected. */
@Serializable
data class SelfCandidate(val email: String, val sourceId: String = "")

/** `GET /admin/self/candidate`. */
@Serializable
data class SelfCandidateResponse(val candidate: SelfCandidate? = null)

/** Body of `PUT /admin/self`. */
@Serializable
data class SelfChoiceBody(val email: String)

/** `PUT /admin/self` result: the person who is now the owner. */
@Serializable
data class SelfChoiceResult(val personId: String = "")
