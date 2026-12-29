// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.i18n

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class AndroidStringsParityTest {
    private val placeholderRegex = Regex("""%(?:\d+\$)?[-+# 0,(]*(?:\d+)?(?:\.\d+)?[a-zA-Z%]""")

    private fun findAndroidRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".")
        while (dir != null) {
            if (File(dir, "app/src/main/res/values/strings.xml").isFile) return dir
            val child = File(dir, "android")
            if (File(child, "app/src/main/res/values/strings.xml").isFile) return child
            dir = dir.parentFile
        }
        error("Could not locate android root from ${System.getProperty("user.dir")}")
    }

    private fun parseStringsXml(file: File): Pair<Map<String, String>, Map<String, Int>> {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
        val strings = linkedMapOf<String, String>()
        val arrays = linkedMapOf<String, Int>()
        val children = doc.documentElement.childNodes
        for (i in 0 until children.length) {
            val node = children.item(i) as? Element ?: continue
            val name = node.getAttribute("name")
            when (node.tagName) {
                "string" -> strings[name] = node.textContent
                "string-array" -> arrays[name] = node.getElementsByTagName("item").length
            }
        }
        return strings to arrays
    }

    private fun placeholders(text: String): List<String> =
        placeholderRegex.findAll(text)
            .map { it.value }
            .filter { it != "%%" }
            .sorted()
            .toList()

    private fun assertLocaleParity(module: String, localeDir: String, file: String = "strings.xml") {
        val root = findAndroidRoot()
        val enFile = File(root, "$module/src/main/res/values/$file")
        val targetFile = File(root, "$module/src/main/res/$localeDir/$file")
        assertTrue("Missing $enFile", enFile.isFile)
        assertTrue("Missing $targetFile", targetFile.isFile)

        val (enStrings, enArrays) = parseStringsXml(enFile)
        val (targetStrings, targetArrays) = parseStringsXml(targetFile)

        assertEquals("$module $localeDir string keys must match values/$file", enStrings.keys, targetStrings.keys)
        assertEquals("$module $localeDir string-array keys must match values/$file", enArrays.keys, targetArrays.keys)

        enStrings.forEach { (key, enValue) ->
            val targetValue = targetStrings.getValue(key)
            assertEquals(
                "$module $localeDir placeholder mismatch for <string name=\"$key\">",
                placeholders(enValue),
                placeholders(targetValue),
            )
        }
    }

    private val translations = listOf("values-de", "values-es", "values-fr", "values-it", "values-ja", "values-ko", "values-pt", "values-ru", "values-zh")

    @Test
    fun appTranslationParity() {
        translations.forEach { assertLocaleParity("app", it) }
    }

    @Test
    fun watchPageTranslationParity() {
        translations.forEach { assertLocaleParity("app", it, "strings_watches.xml") }
    }

    @Test
    fun modelRolesTranslationParity() {
        translations.forEach { assertLocaleParity("app", it, "strings_model_roles.xml") }
    }

    @Test
    fun modelPendingTranslationParity() {
        translations.forEach { assertLocaleParity("app", it, "strings_model_pending.xml") }
    }

    @Test
    fun recordingsTranslationParity() {
        translations.forEach { assertLocaleParity("feature-recording", it, "strings_recordings.xml") }
    }

    @Test
    fun photosTranslationParity() {
        translations.forEach { assertLocaleParity("feature-photos", it, "strings_photos.xml") }
    }

    @Test
    fun wearTranslationParity() {
        translations.forEach { assertLocaleParity("wear", it) }
    }
}
