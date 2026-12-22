// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.progressSemantics
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

enum class LoadingStyle { List, People, Cards, Detail, Compact }

/** A full screen waiting for its first content. Keep existing rows on a refresh. */
@Composable
fun LoadingView(
    modifier: Modifier = Modifier,
    style: LoadingStyle = LoadingStyle.List,
    label: String? = null,
) {
    Box(modifier.fillMaxSize().padding(OmSpacing.lg)) {
        LoadingRows(style = style, label = label)
    }
}

/**
 * A single progress node and a single highlight spanning all the shapes. Read the animation
 * during drawing so neither layout nor the surrounding screen recomposes on each frame.
 * Compose respects the system animator duration scale. Inspection renders a static frame.
 */
@Composable
fun LoadingRows(
    modifier: Modifier = Modifier,
    style: LoadingStyle = LoadingStyle.Compact,
    count: Int = 4,
    label: String? = null,
) {
    if (count <= 0) return
    val colors = OmTheme.colors
    val phase = if (LocalInspectionMode.current) null else {
        rememberInfiniteTransition(label = "Loading").animateFloat(
            initialValue = -0.6f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1450, easing = LinearEasing)),
            label = "Highlight",
        )
    }
    val lines = style == LoadingStyle.Compact || style == LoadingStyle.Detail
    val cards = style == LoadingStyle.Cards
    val stride = when {
        lines -> 22.dp
        cards -> 80.dp
        else -> 56.dp
    }
    val gap = if (cards) OmSpacing.md else 0.dp
    Canvas(
        modifier.fillMaxWidth().height(stride * count - gap).clipToBounds()
            .progressSemantics().semantics { if (label != null) contentDescription = label },
    ) {
        if (size.isEmpty()) return@Canvas
        val base = colors.textPrimary.copy(alpha = 0.11f)
        val ink = if (phase == null) SolidColor(base) else {
            val x = phase.value * size.width
            Brush.horizontalGradient(
                listOf(base, base.copy(alpha = 0.21f), base),
                startX = x,
                endX = x + size.width * 0.6f,
            )
        }
        fun bar(left: Float, top: Float, width: Float, height: Float, radius: Float = height / 2) {
            if (width > 0) drawRoundRect(ink, Offset(left, top), Size(width, height), CornerRadius(radius))
        }
        val inset = OmSpacing.md.toPx()
        val rowHeight = (stride - gap).toPx()
        repeat(count) { index ->
            val top = index * stride.toPx()
            val even = index % 2 == 0
            if (lines) {
                val length = when {
                    style == LoadingStyle.Compact -> if (even) 160.dp else 210.dp
                    index % 3 == 2 -> 280.dp
                    else -> 650.dp
                }
                bar(0f, top + 6.dp.toPx(), minOf(length.toPx(), size.width), 10.dp.toPx())
            } else {
                if (cards) {
                    drawRoundRect(colors.bgSecondary, Offset(0f, top), Size(size.width, rowHeight), CornerRadius(inset))
                } else if (index > 0) {
                    drawLine(colors.borderLight, Offset(inset, top), Offset(size.width - inset, top))
                }
                val middle = top + rowHeight / 2
                val mark = 28.dp.toPx()
                bar(inset, middle - mark / 2, mark, mark, if (style == LoadingStyle.People) mark / 2 else 6.dp.toPx())
                val start = inset * 2 + mark
                val action = if (cards) minOf(100.dp.toPx(), size.width * 0.22f) else 0f
                if (cards) bar(size.width - inset - action, middle - 15.dp.toPx(), action, 30.dp.toPx(), 8.dp.toPx())
                val room = size.width - start - inset - action - if (cards) inset else 0f
                bar(start, middle - 13.dp.toPx(), minOf(room, (if (even) 180 else 136).dp.toPx()), 10.dp.toPx())
                bar(start, middle + 5.dp.toPx(), minOf(room, (if (even) 270 else 340).dp.toPx()), 8.dp.toPx())
            }
        }
    }
}
