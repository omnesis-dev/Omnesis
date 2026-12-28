// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SourceSettingField
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

// What adding a source reads from the gateway. Each value is read field by field, so one a
// newer gateway or collector adds or reshapes costs that field alone, never the whole list.

internal fun JsonObject.text(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.flag(name: String): Boolean = (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true

internal fun JsonObject.number(name: String): Double? = (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull

internal fun JsonObject.child(name: String): JsonObject? = this[name] as? JsonObject

internal fun JsonObject.children(name: String): List<JsonObject> = (this[name] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()

internal fun JsonObject.textsOrNull(name: String): List<String>? =
    (this[name] as? JsonArray)?.mapNotNull { entry -> (entry as? JsonPrimitive)?.takeIf { it.isString }?.content }

internal fun JsonObject.texts(name: String): List<String> = textsOrNull(name).orEmpty()

internal fun JsonObject.textMap(name: String): Map<String, String> =
    child(name).orEmpty().mapNotNull { (key, value) -> (value as? JsonPrimitive)?.takeUnless { it is JsonNull }?.let { key to it.content } }.toMap()

/**
 * A source type the connected computers can collect, as `GET /admin/source-descriptors` lists it.
 * Everything a screen says about a source comes from here; no screen knows one by name.
 */
data class SourceOffer(
    val id: String,
    val name: String,
    val provider: Provider,
    val summary: String = "",
    val authType: String = "",
    val acceptsAuthCode: Boolean = false,
    val experimental: Boolean = false,
    val singleInstance: Boolean = false,
    val multiDeviceMode: String = "exclusive",
    val pushBased: Boolean = false,
    val execution: String? = null,
    val hasAuthFlow: Boolean = false,
    val hasDiscover: Boolean = false,
    val hasResolveAccountId: Boolean = false,
    val iconUrl: String? = null,
    /**
     * The settings each computer keeps for itself. Null when the collector does not say, and the
     * form's own `member` scope answers instead.
     */
    val memberScopedParamNames: List<String>? = null,
    val params: List<SourceFormField> = emptyList(),
    /** Null from a collector that predates source settings. */
    val settings: List<SourceSettingField>? = null,
    val frameworkSettings: List<SourceSettingField> = emptyList(),
    /** Settings whose value only the computer itself can check. */
    val hostCheckedSettings: Set<String> = emptySet(),
    val credentials: SourceCredentialsSpec? = null,
    val hosts: List<SourceHost> = emptyList(),
    val widgetOrigins: WidgetOrigins = WidgetOrigins(),
    /**
     * Whether the source is set up from its own companion rather than by a computer. Its guide can
     * still be one this app cannot read.
     */
    val hasSetupGuide: Boolean = false,
    val setupGuide: SourceSetupGuide? = null,
) {
    data class Provider(val id: String, val name: String)

    /** The names of the values that belong to one computer rather than to the source as a whole. */
    val memberNames: Set<String>
        get() = (memberScopedParamNames ?: memberParams.map { it.name }).toSet()

    val memberParams: List<SourceFormField> get() = params.filter { it.isMemberScoped }

    companion object {
        /** Null for an entry without an id or a name. [languages] picks the guide's translation. */
        fun from(json: JsonObject, languages: List<String> = emptyList()): SourceOffer? {
            val id = json.text("id") ?: return null
            val name = json.text("name") ?: return null
            val provider = json.child("provider")
            val icon = json.child("icon")
            return SourceOffer(
                id = id,
                name = name,
                provider = Provider(provider?.text("id") ?: id, provider?.text("name") ?: name),
                summary = json.text("description").orEmpty(),
                authType = json.text("authType").orEmpty(),
                acceptsAuthCode = json.flag("acceptsAuthCode"),
                experimental = json.flag("experimental"),
                singleInstance = json.flag("singleInstance"),
                multiDeviceMode = json.text("multiDeviceMode") ?: "exclusive",
                pushBased = json.flag("pushBased"),
                execution = json.text("execution"),
                hasAuthFlow = json.flag("hasAuthFlow"),
                hasDiscover = json.flag("hasDiscover"),
                hasResolveAccountId = json.flag("hasResolveAccountId"),
                iconUrl = icon?.text("imageDataUri") ?: icon?.text("url"),
                memberScopedParamNames = json.textsOrNull("memberScopedParamNames"),
                params = json.children("params").mapNotNull(SourceFormField::from),
                settings = json["settings"]?.takeIf { it is JsonArray }?.let { settingFields(json, "settings") },
                frameworkSettings = settingFields(json, "frameworkSettings"),
                hostCheckedSettings = json.children("settings").filter { it.flag("hostCheck") }.mapNotNull { it.text("name") }.toSet(),
                credentials = json.child("credentials")?.let(SourceCredentialsSpec::from),
                hosts = json.children("devices").mapNotNull { host ->
                    host.text("id")?.let { SourceHost(it, host.text("name") ?: it) }
                },
                widgetOrigins = json.child("widgetOrigins")
                    ?.let { WidgetOrigins(it.texts("script"), it.texts("frame"), it.texts("connect")) } ?: WidgetOrigins(),
                hasSetupGuide = "setupGuide" in json || "setupGuideContent" in json,
                setupGuide = SourceSetupGuide.from(json.text("setupGuide"), json.child("setupGuideContent"), languages),
            )
        }

        private fun settingFields(json: JsonObject, name: String): List<SourceSettingField> =
            json.children(name).mapNotNull { field ->
                runCatching { OmnesisJson.decodeFromJsonElement(SourceSettingField.serializer(), field) }.getOrNull()
            }
    }
}

/** A computer that can collect a source. */
data class SourceHost(val id: String, val name: String)

/** Web origins a hosted sign-in may load its script and frames from. */
data class WidgetOrigins(
    val script: List<String> = emptyList(),
    val frame: List<String> = emptyList(),
    val connect: List<String> = emptyList(),
)

/** One value a source or its sign-in asks for. */
data class SourceFormField(
    val name: String,
    val label: String,
    /** `string`, `path`, `select` or `secret`. */
    val type: String = "string",
    val isMemberScoped: Boolean = false,
    val required: Boolean = false,
    val placeholder: String? = null,
    val pattern: String? = null,
    val patternHint: String? = null,
    val help: String? = null,
    val options: List<Option> = emptyList(),
    val validateWhenEmpty: Boolean = false,
) {
    data class Option(val value: String, val label: String)

    companion object {
        fun from(json: JsonObject): SourceFormField? {
            val name = json.text("name") ?: return null
            return SourceFormField(
                name = name,
                label = json.text("label") ?: name,
                type = json.text("type") ?: "string",
                isMemberScoped = json.text("scope") == "member",
                required = json.flag("required"),
                placeholder = json.text("placeholder"),
                pattern = json.text("pattern"),
                patternHint = json.text("patternHint"),
                help = json.text("help"),
                options = json.options(),
                validateWhenEmpty = json.flag("validateWhenEmpty"),
            )
        }
    }
}

private fun JsonObject.options(): List<SourceFormField.Option> =
    children("options").mapNotNull { option -> option.text("value")?.let { SourceFormField.Option(it, option.text("label") ?: it) } }

/** Whether the text matches a source's pattern. One this phone cannot read is left for the source to judge. */
fun String.matchesPattern(pattern: String?): Boolean {
    val regex = pattern?.let { runCatching { Regex(it) }.getOrNull() } ?: return true
    return regex.containsMatchIn(this)
}

/** What a provider needs before anyone can sign in through it, and the guide to getting it. */
data class SourceCredentialsSpec(
    val fileKey: String,
    val required: Boolean = false,
    /** The credential is the account being added, not one the provider shares. */
    val perAccount: Boolean = false,
    val fields: List<Field> = emptyList(),
    val intro: String = "",
    val why: String = "",
    val estMinutes: Int? = null,
    val steps: List<Step> = emptyList(),
) {
    data class Field(
        val name: String,
        val label: String,
        val placeholder: String? = null,
        val defaultValue: String? = null,
        val secret: Boolean = false,
        val pattern: String? = null,
        val patternHint: String? = null,
        /** Sent back with its default and never shown: the person has nothing to type. */
        val hidden: Boolean = false,
        /** The values to choose from, on the step that names this field. */
        val options: List<SourceFormField.Option> = emptyList(),
    )

    data class Step(
        val title: String,
        val body: String,
        val url: String? = null,
        /** The field whose value is chosen on this step. */
        val choose: String? = null,
    )

    /** The fields the person fills in. */
    val shownFields: List<Field> get() = fields.filterNot { it.hidden }

    /** The field to choose a value for on [step]; null when there is nothing to choose between. */
    fun choiceOn(step: Step): Field? = fields.firstOrNull { it.name == step.choose && it.options.size > 1 }

    /** The value of [field]: the one in [choices] while the field still offers it, else its default. */
    fun valueOf(field: Field, choices: Map<String, String>): String? =
        choices[field.name]?.takeIf { chosen -> field.options.size > 1 && field.options.any { it.value == chosen } } ?: field.defaultValue

    /** The text of [step], naming the value among [choices] where it names the default. */
    fun bodyOf(step: Step, choices: Map<String, String>): String {
        val field = choiceOn(step) ?: return step.body
        val chosen = valueOf(field, choices) ?: return step.body
        return if (field.defaultValue == null) step.body else step.body.replace("`${field.defaultValue}`", "`$chosen`")
    }

    /**
     * The fields to send: what was [typed], and the [choices] or defaults of the hidden ones. The
     * guide is where the person registers what a hidden field holds, so without having [sawSteps]
     * only one sent before, which is among the [choices], is sent.
     */
    fun filled(typed: Map<String, String>, choices: Map<String, String>, sawSteps: Boolean = true): Map<String, String> = buildMap {
        for (field in fields) {
            val value = when {
                !field.hidden -> typed[field.name].orEmpty().trim()
                sawSteps || steps.isEmpty() || field.name in choices -> valueOf(field, choices)
                else -> null
            }
            if (value != null) put(field.name, value)
        }
    }

    /** The spec with the gateway's address written into its texts and defaults. */
    fun expanding(gatewayOrigin: String): SourceCredentialsSpec {
        fun String.expanded() = replace("{gatewayOrigin}", gatewayOrigin)
        return copy(
            fields = fields.map {
                it.copy(
                    label = it.label.expanded(),
                    placeholder = it.placeholder?.expanded(),
                    defaultValue = it.defaultValue?.expanded(),
                )
            },
            intro = intro.expanded(),
            why = why.expanded(),
            steps = steps.map { it.copy(title = it.title.expanded(), body = it.body.expanded(), url = it.url?.expanded()) },
        )
    }

    companion object {
        fun from(json: JsonObject): SourceCredentialsSpec? {
            val fileKey = json.text("fileKey") ?: return null
            val wizard = json.child("wizard")
            return SourceCredentialsSpec(
                fileKey = fileKey,
                required = json.flag("required"),
                perAccount = json.flag("perAccount"),
                fields = json.children("fields").mapNotNull { field ->
                    field.text("name")?.let { name ->
                        Field(
                            name = name,
                            label = field.text("label") ?: name,
                            placeholder = field.text("placeholder"),
                            defaultValue = field.text("default"),
                            secret = field.flag("secret"),
                            pattern = field.text("pattern"),
                            patternHint = field.text("patternHint"),
                            hidden = field.flag("hidden"),
                            options = field.options(),
                        )
                    }
                },
                intro = wizard?.text("intro").orEmpty(),
                why = wizard?.text("why").orEmpty(),
                estMinutes = wizard?.number("estMinutes")?.toInt(),
                steps = wizard?.children("steps").orEmpty()
                    .map { Step(it.text("title").orEmpty(), it.text("body").orEmpty(), it.text("url"), it.text("choose")) },
            )
        }
    }
}

/** Whether one computer holds a provider's credentials, from `GET /admin/credentials`. */
data class SourceCredentialsEntry(
    val fileKey: String,
    val providerName: String,
    val configured: Boolean,
    val spec: SourceCredentialsSpec,
    /** Accounts whose credentials another service holds, so nothing is pasted. */
    val brokeredAccounts: List<String> = emptyList(),
) {
    companion object {
        fun from(json: JsonObject): SourceCredentialsEntry? {
            val fileKey = json.text("fileKey") ?: return null
            return SourceCredentialsEntry(
                fileKey = fileKey,
                providerName = json.text("providerName") ?: fileKey,
                configured = json.flag("configured"),
                spec = json.child("spec")?.let(SourceCredentialsSpec::from) ?: return null,
                brokeredAccounts = json.texts("brokeredAccounts"),
            )
        }
    }
}

/** A source the gateway lists, with what decides who else may collect it. */
data class ListedSource(
    val id: String,
    val type: String = id.substringBefore(':'),
    val accountId: String = id.substringAfter(':', ""),
    val deviceId: String = "",
    val enabled: Boolean = true,
    val members: List<String> = emptyList(),
    val multiDeviceMode: String = "exclusive",
    /** The devices the gateway would admit. Null from one that does not say. */
    val joinCandidates: List<String>? = null,
    /** Kept as history: every device that collected it was forgotten. */
    val archived: Boolean = false,
) {
    fun isHostedBy(deviceId: String): Boolean = this.deviceId == deviceId || deviceId in members

    companion object {
        fun from(json: JsonObject): ListedSource? {
            val source = ListedSource(id = json.text("id") ?: return null)
            return source.copy(
                type = json.text("type") ?: source.type,
                accountId = json.text("accountId") ?: source.accountId,
                deviceId = json.text("deviceId").orEmpty(),
                enabled = (json["enabled"] as? JsonPrimitive)?.booleanOrNull != false,
                members = json.texts("members"),
                multiDeviceMode = json.text("multiDeviceMode") ?: "exclusive",
                joinCandidates = json.textsOrNull("joinCandidates"),
                archived = json.flag("archived"),
            )
        }
    }
}

/** A paired device, with what decides whether it can collect a source. */
data class HostDevice(
    val id: String,
    val name: String,
    val kind: String,
    /** Null from a gateway that does not say. */
    val online: Boolean? = null,
    val isRevoked: Boolean = false,
    val hostableSourceTypes: List<String>? = null,
    /** Whether settings chosen while adding apply before the first sync. */
    val appliesSettings: Boolean = false,
) {
    companion object {
        fun from(json: JsonObject): HostDevice? {
            val id = json.text("id") ?: return null
            val capabilities = json.child("capabilities")
            return HostDevice(
                id = id,
                name = json.text("name") ?: id,
                kind = json.text("kind").orEmpty(),
                online = (json["online"] as? JsonPrimitive)?.booleanOrNull,
                isRevoked = json["revokedAt"].isPresent(),
                hostableSourceTypes = capabilities?.textsOrNull("hostableSourceTypes"),
                appliesSettings = capabilities?.flag("sourceSettings") == true,
            )
        }

        private fun JsonElement?.isPresent() = this != null && this !is JsonNull
    }
}
