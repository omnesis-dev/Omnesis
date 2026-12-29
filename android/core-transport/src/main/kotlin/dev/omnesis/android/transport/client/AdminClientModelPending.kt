// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelPendingReport
import dev.omnesis.android.transport.http.getPrivateJson

/** `GET /admin/models/pending`, for a gateway whose status says `modelPending`. */
suspend fun AdminClient.modelPending(): List<ModelPending> =
    http.getPrivateJson<ModelPendingReport>(listOf("admin", "models", "pending")).roles
