// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.RowGroup
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
/**
 * What only someone looking into the watch needs: the name it is stored under, the gateway's own
 * words on it, and the definition it runs.
 */
@Composable
internal fun WatchTechnicalDetails(watch: WatchRecordDto?, page: WatchPage?, initiallyOpen: Boolean = false) {
    var open by rememberSaveable { mutableStateOf(initiallyOpen) }
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    val title = stringResource(R.string.watch_technical)
    val copy = stringResource(if (copied) R.string.watch_copied else R.string.watch_copy_definition)
    val facts = listOf(
        stringResource(R.string.watch_fact_name) to (page?.name ?: watch?.name),
        stringResource(R.string.watch_fact_note) to (page?.note ?: watch?.note),
        stringResource(R.string.watch_fact_assessment) to watch?.verdict?.because,
    )
    val definition = page?.definition?.let { remember(it) { PRETTY_JSON.encodeToString(JsonElement.serializer(), it) } }
    RowGroup {
        details(title, open, Modifier.testTag("watch-technical")) { open = !open }
        if (!open) return@RowGroup
        row {
            GroupedContent {
                facts.forEach { (label, value) -> if (!value.isNullOrBlank()) TechnicalFact(label, value) }
                definition?.let {
                    // Scrolls sideways rather than wrapping: the shape of a definition is how it is read.
                    TechnicalFact(stringResource(R.string.watch_fact_definition), it, Modifier.horizontalScroll(rememberScrollState()))
                }
            }
        }
        definition?.let {
            action(copy, icon = if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy) {
                clipboard.setText(AnnotatedString(it))
                copied = true
            }
        }
    }
}

/** A value from the gateway's own records, under what it is. */
@Composable
internal fun TechnicalFact(label: String, value: String, modifier: Modifier = Modifier) = Column {
    Text(label, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
    SelectionContainer(modifier) { Text(value, style = monospace(), color = OmTheme.colors.textPrimary) }
}

private val PRETTY_JSON = Json { prettyPrint = true }
