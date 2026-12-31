// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.notices

import dev.omnesis.android.designsystem.components.NoticeAnswer
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.transport.dto.NoticeLevel
import dev.omnesis.android.transport.dto.SourceNotice
import dev.omnesis.android.transport.dto.SourceWaitingDecision

/** The design-system form of a gateway notice; its wording is carried verbatim. */
fun SourceNotice.toNoticeUi(): NoticeUi = NoticeUi(
    severity = when (level) {
        NoticeLevel.INFO -> NoticeSeverity.INFO
        NoticeLevel.WARNING -> NoticeSeverity.WARNING
        NoticeLevel.ERROR -> NoticeSeverity.ERROR
    },
    title = title,
    detail = detail,
    steps = steps.orEmpty(),
    since = since,
    answers = actions.map { action ->
        when (action) {
            // A device set aside is not being waited for: waiting starts again.
            SourceWaitingDecision.KEEP_WAITING -> if (kind == "set-aside") NoticeAnswer.WAIT_AGAIN else NoticeAnswer.KEEP_WAITING
            SourceWaitingDecision.STOP_WAITING -> NoticeAnswer.STOP_WAITING
        }
    },
)

fun List<SourceNotice>.toNoticeUi(): List<NoticeUi> = map { it.toNoticeUi() }
