// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// This diagram illustrates separate Answer requests. The written-policy
// decisions are examples, never evaluated against real messages.
(() => {
  const section = document.querySelector("#agent-access");
  const map = section.querySelector(".journeys");
  const sources = [...map.querySelectorAll(".pick")];
  const wires = map.querySelector(".routes");
  const marks = section.querySelector(".verdicts");
  const guide = section.querySelector(".trace-result");

  const lanes = [...map.querySelectorAll(".lane")].map((lane) => {
    const filter = lane.querySelector(".filters .gate");
    const policy = lane.querySelector(".policy .gate");
    const agent = lane.querySelector(".endpoint");
    const first = filter.querySelector(".marks");
    const second = policy.querySelector(".marks");
    function slot(column, source, status) {
      const cell = document.createElement("div");
      if (status) {
        cell.dataset.record = source.dataset.record;
        const label = source.querySelector(".mailtag") ?? source.querySelector(".copy b");
        cell.dataset.label = label.textContent;
        const icon = marks.querySelector("." + status).cloneNode(true);
        icon.setAttribute(
          "aria-label",
          label.textContent + " · " + icon.getAttribute("aria-label"),
        );
        cell.append(icon);
      }
      column.append(cell);
      return cell;
    }
    const routes = sources.map((source) => {
      const key = source.dataset.record;
      const allowed = filter.querySelector('[data-match="' + key + '"]');
      const state = !allowed
        ? "filtered"
        : policy.dataset.deny === key
          ? "denied"
          : policy.dataset.ask === key
            ? "ask"
            : "pass";
      const entry = slot(first, source, allowed ? "pass" : "filtered");
      const review = slot(second, source, allowed ? state : null);
      return { source, entry, review, state };
    });
    return { filter, policy, agent, routes, name: lane.getAttribute("aria-label") };
  });

  // Measure after layout so translated text and font changes move the wires
  // with the cards. Routes never run across the contents of a gate.
  function draw() {
    const bounds = wires.getBoundingClientRect();
    if (!bounds.width) {
      wires.replaceChildren();
      return;
    }
    const layer = document.createDocumentFragment();
    function connect(group, key, from, to, right, offset = 0) {
      const start = from.getBoundingClientRect(),
        end = to.getBoundingClientRect();
      const x = right - bounds.left,
        y = start.top + start.height / 2 - bounds.top;
      const u = end.left - bounds.left - 4,
        v = end.top + end.height / 2 - bounds.top + offset;
      const mid = (x + u) / 2;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.dataset.record = key;
      path.setAttribute("d", `M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v} m-5 -3 l5 3 -5 3`);
      group.append(path);
    }
    for (const { filter, policy, agent, routes } of lanes) {
      const left = filter.getBoundingClientRect();
      const right = policy.getBoundingClientRect();
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute("stroke", getComputedStyle(agent).getPropertyValue("--route"));
      for (const [index, { source, entry, review, state }] of routes.entries()) {
        const key = source.dataset.record;
        const row = source.getBoundingClientRect();
        if (row.right < left.left) connect(group, key, source, entry, row.right);
        if (state !== "filtered") connect(group, key, entry, review, left.right);
        if (state === "pass")
          connect(group, key, review, agent, right.right, (index - (routes.length - 1) / 2) * 8);
      }
      layer.append(group);
    }
    wires.replaceChildren(layer);
    highlight();
  }
  let pointer, keyboard;
  function highlight() {
    const active = pointer ?? keyboard;
    for (const el of map.querySelectorAll("[data-record],[data-match]")) {
      const match = (el.dataset.record ?? el.dataset.match) === active;
      el.classList.toggle("faded", Boolean(active) && !match);
      el.classList.toggle("traced", match);
    }
    const messages = lanes.map(({ name, agent, routes }) => {
      const route = routes.find((r) => r.source.dataset.record === active);
      agent.classList.toggle("faded", Boolean(route) && route.state !== "pass");
      return route
        ? name + " · " + marks.querySelector("." + route.state).getAttribute("aria-label")
        : "";
    });
    const text = active ? messages.join(" / ") : "";
    if (guide.textContent !== text) guide.textContent = text;
  }
  for (const node of map.querySelectorAll("[data-record],[data-match]")) {
    const key = node.dataset.record ?? node.dataset.match;
    function show() {
      pointer = key;
      highlight();
    }
    function clear() {
      if (pointer === key) {
        pointer = undefined;
        highlight();
      }
    }
    node.onpointerenter = (e) => {
      if (e.pointerType !== "touch") show();
    };
    node.onpointerleave = clear;
    node.onpointerdown = (e) => {
      if (e.pointerType === "touch") show();
    };
    node.onpointerup = (e) => {
      if (e.pointerType === "touch") clear();
    };
    node.onpointercancel = clear;
    node.onfocus = () => {
      if (node.matches(":focus-visible")) {
        keyboard = key;
        highlight();
      }
    };
    node.onblur = () => {
      keyboard = undefined;
      highlight();
    };
  }
  window.addEventListener("blur", () => {
    pointer = undefined;
    highlight();
  });
  // A keyboard user can scroll past a focused example on a narrow screen.
  new IntersectionObserver(([entry]) => {
    guide.hidden = !entry.isIntersecting;
  }).observe(map);
  const observer = new ResizeObserver(draw);
  observer.observe(map);
  for (const { filter, policy } of lanes) {
    observer.observe(filter);
    observer.observe(policy);
  }
  new MutationObserver(draw).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  document.fonts.ready.then(draw);
})();
