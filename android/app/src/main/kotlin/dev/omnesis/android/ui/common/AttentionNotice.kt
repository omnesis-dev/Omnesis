// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.RemoveCircle
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisColors

/** How much a message matters, in its colour and icon. */
internal enum class NoteTone(val icon: ImageVector) {
    INFO(Icons.Filled.Info), NEUTRAL(Icons.Filled.RemoveCircle), SUCCESS(Icons.Filled.CheckCircle), WARNING(Icons.Filled.Warning), DANGER(Icons.Filled.Error);

    fun color(c: OmnesisColors): Color = when (this) {
        INFO -> c.accent
        NEUTRAL -> c.textSecondary
        SUCCESS -> c.success
        WARNING -> c.warning
        DANGER -> c.danger
    }
}

/**
 * One thing that waits for the person: its title, and what to do about it once opened. [id] keeps it open or closed
 * apart from the others on the page.
 */
@Composable
internal fun AttentionNotice(
    id: String,
    tone: NoteTone,
    title: String,
    startsOpen: Boolean,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = OmTheme.colors
    val tint = tone.color(c)
    var open by rememberSaveable(id) { mutableStateOf(startsOpen) }
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(OmRadius.large)).background(tint.copy(alpha = 0.1f)).animateContentSize()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .semantics { if (open) collapse { open = false; true } else expand { open = true; true } }
                .heightIn(min = 48.dp)
                .padding(horizontal = OmSpacing.md, vertical = OmSpacing.sm),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(tone.icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
            Text(
                title,
                fontSize = 15.sp,
                lineHeight = 21.sp,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null, tint = c.textMuted)
        }
        if (open) {
            Column(
                Modifier.fillMaxWidth().padding(start = OmSpacing.md, end = OmSpacing.md, bottom = OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
                content = content,
            )
        }
    }
}
