// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.setup

import android.os.Build
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Image
import androidx.compose.ui.graphics.Color
import dev.omnesis.android.setup.SetupLedger
import dev.omnesis.android.setup.SetupStepCopy
import dev.omnesis.android.setup.SetupUnit

/** Where Android keeps photo access for Omnesis, in the words the running API level shows. */
fun photosSettingsSteps(sdkInt: Int): String = when {
    sdkInt >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> "In Settings, tap Permissions, then Photos and videos, and choose Allow all."
    sdkInt >= Build.VERSION_CODES.TIRAMISU -> "In Settings, tap Permissions, then Photos and videos, and choose Allow."
    else -> "In Settings, tap Permissions, then Storage (or Files and media), and choose Allow."
}

private const val READ_AND_SENT =
    "Omnesis reads the photos you allow, extracts text and details from them, and sends those to your gateway, " +
        "including while the app is closed."

/**
 * What the Photos setup page and the Photos Settings disclosure say. The
 * ledger follows `PhotosDocumentBuilder` and the analyzers: extracted text and
 * barcode payloads in the content, scene labels as tags, the date the photo
 * was added, and a place name with its coordinates only when media location
 * access is allowed. [photosSetupCopy] is what they say where Image Understanding is on.
 */
val PhotosSetupCopy = SetupStepCopy(
    name = "Photos",
    glyph = Icons.Outlined.Image,
    tint = Color(0xFF0A84FF),
    row = "What's in them, never the images",
    value = "Find anything you photographed by what's in it. Omnesis looks at your photos on this phone and sends only what it finds.",
    ask = "Find the whiteboard photo from the kickoff.",
    disclosure = "$READ_AND_SENT The images stay on this phone.",
    ledger = SetupLedger(
        sent = listOf(
            "Text found in the image",
            "Scene labels",
            "QR and barcode contents",
            "Date added",
            "Place and coordinates, if you allow location",
        ),
        staysLabel = "Stays on this phone",
        stays = listOf("The photos themselves"),
    ),
    permissionLabel = "photo access",
    onTitle = "Photos are on",
    onBody = "Your photos are read in the background, even while Omnesis is closed.",
    offTitle = "Photos are off",
    settingsSteps = photosSettingsSteps(Build.VERSION.SDK_INT),
    limitedBody = "Omnesis can read the photos you chose.",
    limitedActionLabel = "Add more photos",
    unit = SetupUnit("photo", "photos"),
)

/** The same where small copies of the photos can be sent too: a separate choice, off until it is made on the Photos settings page. */
private val CopyWithSmallCopies = PhotosSetupCopy.copy(
    row = "What's in them. Originals stay here",
    value = "Find anything you photographed by what's in it. Omnesis looks at your photos on this phone and sends what it finds.",
    disclosure = "$READ_AND_SENT The original photos stay on this phone. " +
        "Small copies of them are sent only if you turn on “Find photos by what they show” in Settings.",
    ledger = PhotosSetupCopy.ledger?.copy(stays = listOf("The original photos")),
)

/** What the setup page says, with small copies named only where the gateway's [imageUnderstanding] is on. */
fun photosSetupCopy(imageUnderstanding: Boolean): SetupStepCopy = if (imageUnderstanding) CopyWithSmallCopies else PhotosSetupCopy

/** The setup copy as the Photos settings page repeats it: small copies are listed as sent once they are ([copiesOn]). */
fun photosWhatsSent(imageUnderstanding: Boolean, copiesOn: Boolean): SetupStepCopy = photosSetupCopy(imageUnderstanding).let { copy ->
    if (!imageUnderstanding || !copiesOn) return copy
    copy.copy(
        disclosure = "$READ_AND_SENT The original photos stay on this phone. " +
            "Small copies of them are sent while “Find photos by what they show” is on.",
        ledger = copy.ledger?.let { it.copy(sent = it.sent + "A small copy of each photo") },
    )
}
