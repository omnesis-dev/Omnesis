// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Agent hosts: the connections an agent host calls through for many agents,
// each agent with its own access level for the person it acts for.
//
// Under each bound connection, the agents are grouped by person. Each agent
// has a level or No access, which denies it even where the person's default
// would admit it, and can be removed. Each person also has a "Default for
// other agents" choice: the level every agent not listed gets when it acts for
// that person, or no access at all. Removing an agent while its person has a
// default would hand it that default, so the page asks which is meant: the
// default, or denying the agent. A default for a person no agent is listed for
// yet is set from the form below the people, and an agent the host has not
// called with yet is named, with a level or No access, from the form above it.
//
// A level that allows more than the connection's own level is marked: a call
// gets only what both allow, so the rest of it never applies. A person's
// default says, where it is chosen, that the host decides which agents act
// for that person.
//
// An expired connection is listed as Expired: nothing calls through it, but
// its grants and defaults stand until it is removed, so it can still be
// narrowed and cleared, though no new default is offered for it.
//
// The host identity is loaded by the Access view, which also reads it to say
// which levels only agent hosts use; `onChanged` asks it to load again.

import { html } from "htm/preact";
import { useRef, useState } from "preact/hooks";

import {
  clearHostAgentDefault,
  revokeHostAgent,
  setHostAgentDefault,
  setHostAgentLevel,
} from "../../api.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { ConnectionHook } from "./connection-hook.js";
import { compareNames, errorMessage } from "./shared.js";

const NO_ACCESS = "";
const DENY = "deny";
// The gateway's own rule for a person a default is set for, after lower-casing.
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;
// The gateway's own rule for an agent a grant names: `instance:` and a letter,
// then letters, digits and hyphens, 2 to 41 characters, in lower case.
const AGENT_PATTERN = /^instance:[a-z][a-z0-9-]{1,40}$/u;

/** Whether the owner typed an email address, the only person a default is set for. */
export function isPersonEmail(value) {
  return EMAIL_PATTERN.test(value.trim().toLowerCase());
}

/** The agent name as a grant saves it, or null when the gateway would refuse it. */
export function hostAgentName(value) {
  const trimmed = value.trim().toLowerCase();
  const agent = trimmed.startsWith("instance:") ? trimmed : `instance:${trimmed}`;
  return AGENT_PATTERN.test(agent) ? agent : null;
}

/** Each person a binding names, with the agents granted for them and their default. */
export function hostPeople(binding) {
  const people = new Map();
  const person = (name) => {
    if (!people.has(name)) people.set(name, { person: name, agents: [], default: null });
    return people.get(name);
  };
  for (const agent of binding.agents ?? []) person(agent.person).agents.push(agent);
  for (const entry of binding.defaults ?? []) person(entry.person).default = entry;
  return [...people.values()].sort((left, right) => compareNames(left.person, right.person));
}

/** How many agent grants and defaults of every bound host use each level. */
export function hostLevelUses(hostIdentity) {
  const uses = new Map();
  for (const binding of hostIdentity?.bindings ?? []) {
    for (const entry of [...(binding.agents ?? []), ...(binding.defaults ?? [])]) {
      if (entry.levelId) uses.set(entry.levelId, (uses.get(entry.levelId) ?? 0) + 1);
    }
  }
  return uses;
}

function refusalMessage(error, fallback) {
  switch (error?.serverMessage) {
    case "inactive-grant":
      return "That access level no longer exists.";
    case "host-not-bound":
      return "This connection is no longer bound to an agent host.";
    case "invalid-selection":
      return "Check the person and the agent: a default is set only for an email address, and an agent is instance: followed by its id.";
    case "not-found":
      return "This connection or its entry no longer exists. The list has been refreshed.";
    default:
      return errorMessage(error, fallback);
  }
}

function LevelSelect({ id, value, levels, disabled, onChange, label, placeholder = "No access" }) {
  return html`<select
    id=${id}
    class="access-host-select"
    aria-label=${label}
    value=${value}
    disabled=${disabled}
    onChange=${(event) => onChange(event.currentTarget.value)}
  >
    <option value=${NO_ACCESS}>${placeholder}</option>
    ${levels.map((level) => html`<option key=${level.id} value=${level.id}>${level.name}</option>`)}
  </select>`;
}

/**
 * The levels a select may offer. An expired connection only narrows: it keeps
 * the level already chosen, so the select can show it, and offers no other.
 */
function offeredLevels(levels, expired, current) {
  return expired ? levels.filter((level) => level.id === current) : levels;
}

/** A note under a level that allows more than the connection's own. */
function ReachNote({ entry, ceiling }) {
  if (!entry.beyondConnection) return null;
  return html`<small class="access-host-reach">
    ${`Allows more than this connection's level${ceiling ? ` “${ceiling}”` : ""}. Calls get only what both allow.`}
  </small>`;
}

function AgentRow({ agent, levels, expired, ceiling, busy, onLevel, onRemove }) {
  return html`<li class="access-host-agent">
    <span class="access-host-agent-name">
      <code>${agent.agent}</code>
      <${ReachNote} entry=${agent} ceiling=${ceiling} />
    </span>
    <span class="access-host-agent-actions">
      <${LevelSelect}
        label=${`Access level of ${agent.agent} acting for ${agent.person}`}
        value=${agent.levelId ?? NO_ACCESS}
        levels=${offeredLevels(levels, expired, agent.levelId)}
        disabled=${busy}
        onChange=${(levelId) => onLevel(agent, levelId)}
      />
      <button type="button" class="btn-secondary access-host-remove" disabled=${busy} onClick=${() => onRemove(agent)}>Remove</button>
    </span>
  </li>`;
}

function PersonGroup({ binding, entry, levels, expired, ceiling, busy, onDefault, onLevel, onRemove }) {
  const selectId = `access-host-default-${binding.connectionId}-${entry.person}`;
  return html`<div class="access-level-section access-host-person">
    <h4 class="access-level-subhead">${entry.person} <span class="access-level-count">(${entry.agents.length})</span></h4>
    ${entry.agents.length > 0
      ? html`<ul class="access-host-agents" aria-label=${`Agents acting for ${entry.person}`}>
          ${entry.agents.map((agent) => html`<${AgentRow}
            key=${agent.id}
            agent=${agent}
            levels=${levels}
            expired=${expired}
            ceiling=${ceiling}
            busy=${busy}
            onLevel=${onLevel}
            onRemove=${onRemove}
          />`)}
        </ul>`
      : null}
    ${isPersonEmail(entry.person) || entry.default
      ? html`<div class="access-host-default">
      <label for=${selectId}>Default for other agents</label>
      <${LevelSelect}
        id=${selectId}
        label=${`Default for other agents acting for ${entry.person}`}
        value=${entry.default?.levelId ?? NO_ACCESS}
        levels=${offeredLevels(levels, expired, entry.default?.levelId)}
        disabled=${busy}
        onChange=${(levelId) => onDefault(entry.person, levelId)}
      />
      <small class="access-host-default-note">
        Any agent the host says acts for ${entry.person} gets this level unless it is named above. Name an agent with No access to keep it out.
      </small>
      ${entry.default ? html`<${ReachNote} entry=${entry.default} ceiling=${ceiling} />` : null}
    </div>`
      : null}
  </div>`;
}

/**
 * Name an agent before it calls: a level for it, or No access. The agent is
 * the id the host gives it, with or without its `instance:` prefix.
 */
function NewAgent({ binding, levels, busy, onSave }) {
  const [person, setPerson] = useState("");
  const [agent, setAgent] = useState("");
  const [choice, setChoice] = useState(NO_ACCESS);
  const prefix = `access-host-new-agent-${binding.connectionId}`;
  const name = hostAgentName(agent);
  const ready = person.trim().length > 0 && name !== null && choice !== NO_ACCESS;
  return html`<form
    class="access-host-new-agent"
    onSubmit=${async (event) => {
      event.preventDefault();
      if (!ready) return;
      if (await onSave(person.trim(), name, choice === DENY ? null : choice)) {
        setAgent("");
        setChoice(NO_ACCESS);
      }
    }}
  >
    <span class="access-host-new-label">Name an agent</span>
    <input
      id=${`${prefix}-person`}
      type="text"
      autocomplete="off"
      spellcheck=${false}
      aria-label="Person the agent acts for"
      placeholder="person@example.com"
      value=${person}
      disabled=${busy}
      onInput=${(event) => setPerson(event.currentTarget.value)}
    />
    <input
      id=${`${prefix}-agent`}
      type="text"
      aria-label="Agent"
      autocomplete="off"
      spellcheck=${false}
      placeholder="instance:researcher-1"
      value=${agent}
      disabled=${busy}
      aria-invalid=${agent.trim().length > 0 && name === null ? "true" : "false"}
      onInput=${(event) => setAgent(event.currentTarget.value)}
    />
    <select
      id=${`${prefix}-level`}
      class="access-host-select"
      aria-label="Access level for that agent"
      value=${choice}
      disabled=${busy}
      onChange=${(event) => setChoice(event.currentTarget.value)}
    >
      <option value=${NO_ACCESS}>Choose a level</option>
      <option value=${DENY}>No access</option>
      ${levels.map((level) => html`<option key=${level.id} value=${level.id}>${level.name}</option>`)}
    </select>
    <button type="submit" class="btn-secondary" disabled=${busy || !ready}>Save</button>
    ${agent.trim().length > 0 && name === null
      ? html`<small class="access-field-error">An agent is instance: then a letter, followed by letters, digits or hyphens.</small>`
      : null}
  </form>`;
}

function NewPersonDefault({ binding, levels, busy, onDefault }) {
  const [person, setPerson] = useState("");
  const [levelId, setLevelId] = useState(NO_ACCESS);
  const personId = `access-host-new-person-${binding.connectionId}`;
  const ready = isPersonEmail(person) && levelId !== NO_ACCESS;
  return html`<form
    class="access-host-new"
    onSubmit=${async (event) => {
      event.preventDefault();
      if (!ready) return;
      if (await onDefault(person.trim(), levelId)) {
        setPerson("");
        setLevelId(NO_ACCESS);
      }
    }}
  >
    <label for=${personId}>Default for another person</label>
    <input
      id=${personId}
      type="email"
      placeholder="person@example.com"
      value=${person}
      disabled=${busy}
      onInput=${(event) => setPerson(event.currentTarget.value)}
    />
    <${LevelSelect}
      label="Access level for that person's other agents"
      value=${levelId}
      levels=${levels}
      disabled=${busy}
      placeholder="Choose a level"
      onChange=${setLevelId}
    />
    <button type="submit" class="btn-secondary" disabled=${busy || !ready}>Set default</button>
  </form>`;
}

/**
 * The connections bound to an agent host, their agents and each person's
 * default. Renders nothing until a connection is bound; a connection is bound
 * from its menu, and `onEditBinding(connectionId)` reopens that binding.
 * `offerWatches` says the Watches Lab feature is on, which is what offers each
 * binding's watch hook.
 */
export function HostAgents({
  hostIdentity,
  levels,
  entries,
  onChanged = async () => {},
  onEditBinding = () => {},
  offerWatches = false,
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  // The agent whose removal would hand it its person's default, while the
  // owner chooses between the default and denying it.
  const [fallbackChoice, setFallbackChoice] = useState(null);
  const inFlightRef = useRef(false);

  /** Runs one change, says what it did, and reloads the list either way. */
  async function change(action, failure) {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const said = await action();
      setError("");
      setNotice(said);
      return true;
    } catch (thrown) {
      if (thrown?.serverMessage === "default-would-apply") throw thrown;
      setNotice("");
      setError(refusalMessage(thrown, failure));
      return false;
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      await onChanged();
    }
  }

  const levelName = (levelId) => levels.find((level) => level.id === levelId)?.name ?? "";

  const changeDefault = (binding, person, levelId) =>
    change(async () => {
      if (levelId === NO_ACCESS) {
        await clearHostAgentDefault(binding.connectionId, person);
        return `Other agents acting for ${person} now get no access.`;
      }
      const saved = await setHostAgentDefault(binding.connectionId, person, levelId);
      return `Other agents acting for ${saved?.default?.person ?? person} now get “${saved?.default?.levelName ?? levelName(levelId)}”.`;
    }, "The default could not be saved.");

  const changeLevel = (binding, agent, levelId) =>
    change(async () => {
      await setHostAgentLevel(binding.connectionId, agent.person, agent.agent, levelId || null);
      return levelId === NO_ACCESS
        ? `${agent.agent} is denied any access for ${agent.person}.`
        : `${agent.agent} now gets “${levelName(levelId)}” for ${agent.person}.`;
    }, "The agent's access could not be saved.");

  const nameAgent = (binding, person, agent, levelId) =>
    change(async () => {
      await setHostAgentLevel(binding.connectionId, person, agent, levelId);
      return levelId === null
        ? `${agent} is denied any access for ${person}.`
        : `${agent} now gets “${levelName(levelId)}” for ${person}.`;
    }, "The agent's access could not be saved.");

  async function remove(binding, agent) {
    try {
      await change(async () => {
        await revokeHostAgent(agent.id);
        return `${agent.agent} removed. It now gets no access for ${agent.person}.`;
      }, "The agent could not be removed.");
    } catch {
      setFallbackChoice({ binding, agent });
    }
  }

  async function chooseFallback(useDefault) {
    const choice = fallbackChoice;
    setFallbackChoice(null);
    if (!choice) return;
    const { binding, agent } = choice;
    if (useDefault) {
      await change(async () => {
        await revokeHostAgent(agent.id, { fallback: "default" });
        return `${agent.agent} removed. It now gets the default for ${agent.person}.`;
      }, "The agent could not be removed.");
    } else {
      await changeLevel(binding, agent, NO_ACCESS);
    }
  }

  const bindings = hostIdentity?.bindings ?? [];
  if (bindings.length === 0) return null;
  return html`<section class="access-host-agents-panel" aria-labelledby="access-host-title">
    <header class="access-host-header">
      <h3 id="access-host-title">Agent hosts</h3>
      <p>Each agent of a host gets the level given to it for the person it acts for, or no access. Other agents get that person’s default, never more than the connection’s own level. To bind another connection, choose Agent host… in its menu.</p>
    </header>
    ${notice && html`<p class="access-notice" role="status">${notice}</p>`}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
    ${bindings.map((binding) => {
      const connection = entries.find((entry) => entry.id === binding.connectionId);
      const ceiling = levels.find((level) => level.id === connection?.levelId)?.name ?? "";
      const titleId = `access-host-binding-${binding.connectionId}`;
      const expired = binding.state === "expired";
      return html`<section key=${binding.connectionId} class="access-level-group" aria-labelledby=${titleId}>
        <div class="access-level-head">
          <div class="access-level-title">
            <span class="access-level-kicker" aria-hidden="true">Agent host</span>
            <h3 id=${titleId} class="access-level-name">
              ${connection?.name ?? "Connection"}
              ${expired ? html` <span class="access-revoked">Expired</span>` : null}
            </h3>
            <span class="access-host-issuer">${binding.issuer}</span>
            ${ceiling ? html`<span class="access-host-ceiling">${`Connection level: ${ceiling}, the most any agent can read`}</span>` : null}
            ${expired
              ? html`<span class="access-host-expired-note">Nothing calls through this connection while it is expired. Its agents and defaults stand until it is removed; you can still deny or remove agents and clear defaults.</span>`
              : null}
          </div>
          <button type="button" class="btn-secondary access-host-edit" disabled=${busy} onClick=${() => onEditBinding(binding.connectionId)}>Edit host…</button>
        </div>
        <div class="access-level-body">
          ${hostPeople(binding).map((entry) => html`<${PersonGroup}
            key=${entry.person}
            binding=${binding}
            entry=${entry}
            levels=${levels}
            expired=${expired}
            ceiling=${ceiling}
            busy=${busy}
            onDefault=${(person, levelId) => changeDefault(binding, person, levelId)}
            onLevel=${(agent, levelId) => changeLevel(binding, agent, levelId)}
            onRemove=${(agent) => remove(binding, agent)}
          />`)}
          ${!expired
            ? html`<${NewAgent}
                binding=${binding}
                levels=${levels}
                busy=${busy}
                onSave=${(person, agent, levelId) => nameAgent(binding, person, agent, levelId)}
              />`
            : null}
          ${levels.length > 0 && !expired
            ? html`<${NewPersonDefault}
                binding=${binding}
                levels=${levels}
                busy=${busy}
                onDefault=${(person, levelId) => changeDefault(binding, person, levelId)}
              />`
            : null}
          <${ConnectionHook} connectionId=${binding.connectionId} offered=${offerWatches} disabled=${expired} />
        </div>
      </section>`;
    })}
    <${ConfirmModal}
      open=${Boolean(fallbackChoice)}
      title="Use the default, or deny this agent?"
      body=${fallbackChoice
        ? html`<p>${`${fallbackChoice.agent.person} has a default for other agents. Removing ${fallbackChoice.agent.agent} would give it that default.`}</p>`
        : ""}
      confirmLabel=${fallbackChoice?.agent.levelId === null ? "Keep it denied" : "Deny this agent"}
      destructive
      secondaryLabel="Use the default"
      onConfirm=${() => chooseFallback(false)}
      onSecondary=${() => chooseFallback(true)}
      onCancel=${() => setFallbackChoice(null)}
    />
  </section>`;
}
