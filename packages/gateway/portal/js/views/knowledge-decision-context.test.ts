// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
// @ts-nocheck — structural checks for plain-JavaScript portal components.
import { expect, it } from "vitest";
import { DecisionSubject } from "./knowledge-decision-subject.js";

it("uses canonical subject metadata for links and keeps hostile titles inert", () => {
  const tree = DecisionSubject({ subject: { kind: "source", id: "fictional/doc", sourceId: "fixture-source", title: "<script>not markup</script>" } });
  expect(tree.type).toBe("a");
  expect(tree.props.href).toBe("/portal/doc/fictional%2Fdoc");
  expect(tree.props.dangerouslySetInnerHTML).toBeUndefined();
  expect(tree.props.children).toContain("<script>not markup</script>");
  expect(DecisionSubject({ subject: { kind: "loop", id: "loop_fixture", title: "Workshop follow-up" } }).props.href).toContain("kind=loop");
});
