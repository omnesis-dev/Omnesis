// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Extract declarations without importing or executing a release. This is a floor,
 * not a representation of all the JSON a handler can compute. An opaque response
 * never counts as proof of a previously visible field.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { createRequire } from "node:module";

const ts = createRequire(import.meta.url)("typescript");

function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, (child) => visit(child, callback));
}

function member(call) {
  return call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : undefined;
}

function chain(expr) {
  const calls = [];
  while (member(expr)) {
    calls.push(expr);
    expr = expr.expression.expression;
  }
  return calls;
}

function properties(object) {
  const fields = new Map();
  for (const field of object.properties) {
    if (ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)) {
      const key = field.name.text;
      if (key) fields.set(key, field.initializer ?? field.name);
    }
  }
  return fields;
}

// Capture the input side of simple Zod objects. Keep optionality separate from
// the scalar type so widening a required field to optional remains compatible.
function requestFields(expr, bindings) {
  const resolve = (node) => (node && ts.isIdentifier(node) ? bindings.get(node.text) : node);
  const object = chain(resolve(expr)).find((call) => member(call) === "object")?.arguments[0];
  if (!object || !ts.isObjectLiteralExpression(object)) return;
  const fields = {};
  for (const [name, value] of properties(object)) {
    const calls = chain(value);
    const base = calls.length ? calls.at(-1).expression.expression : value;
    const kinds = [...calls, ...chain(resolve(base))].map(member);
    const optional = kinds.some((kind) =>
      ["optional", "nullish", "default", "catch"].includes(kind),
    );
    const kind =
      kinds.find((kind) => ["string", "number", "boolean", "array", "object"].includes(kind)) ??
      "unknown";
    fields[name] = (optional ? "?" : "") + kind;
  }
  return fields;
}

function successfulFields(handler) {
  if (!handler || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) return;
  const responses = [];
  visit(handler.body, (node) => {
    if (member(node) !== "json" || node.expression.expression.getText() !== "c") return;
    const [body, status] = node.arguments;
    if (!body || (status && !/^2\d\d$/u.test(status.getText()))) return;
    responses.push(ts.isObjectLiteralExpression(body) ? [...properties(body).keys()] : []);
  });
  // Only the intersection is promised on every explicit success variant.
  const fields = responses[0]?.filter((key) => responses.every((keys) => keys.includes(key)));
  return fields?.length ? fields.sort() : undefined;
}

// Resolve literal loop aliases (including template prefixes) and the
// parameterized route mounts. Never evaluate a handler or an arbitrary import.
function pathsFor(node, bindings) {
  const path = node.arguments[0];
  if (!path) return [];
  if (ts.isStringLiteralLike(path)) return [path.text];
  const template = ts.isTemplateExpression(path) && path.templateSpans.length === 1;
  const symbol = template ? path.templateSpans[0].expression : path;
  if (!ts.isIdentifier(symbol)) return [];
  const expand = (value) =>
    template ? path.head.text + value + path.templateSpans[0].literal.text : value;
  const bound = bindings.get(symbol.text);
  if (bound && ts.isStringLiteralLike(bound)) return [expand(bound.text)];
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (
      ts.isForOfStatement(cur) &&
      ts.isVariableDeclarationList(cur.initializer) &&
      cur.initializer.declarations[0].name.getText() === symbol.text
    ) {
      const list = ts.isAsExpression(cur.expression) ? cur.expression.expression : cur.expression;
      if (ts.isArrayLiteralExpression(list))
        return list.elements.filter(ts.isStringLiteralLike).map((v) => expand(v.text));
    }
    if (ts.isFunctionDeclaration(cur) && cur.name) {
      const index = cur.parameters.findIndex((param) => param.name.getText() === symbol.text);
      if (index < 0) continue;
      const candidates = [cur.parameters[index].initializer];
      visit(node.getSourceFile(), (call) => {
        if (ts.isCallExpression(call) && call.expression.getText() === cur.name.text)
          candidates.push(call.arguments[index]);
      });
      return candidates.filter((v) => v && ts.isStringLiteralLike(v)).map((v) => expand(v.text));
    }
  }
  return [];
}

export function extractSurface(files, { legacyMetadata = false } = {}) {
  const routes = {};
  const exported = new Map();
  const modules = [];
  for (const [path, text] of files) {
    if (!path.includes("http/schemas/") && !/\bapp\s*\.|export const \w+ = ["'`]\//u.test(text))
      continue;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const local = new Map();
    for (const stmt of file.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        local.set(decl.name.text, decl.initializer);
        if (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
          const value = { expr: decl.initializer, local };
          exported.set(path + "#" + decl.name.text, value);
          if (path.startsWith("http/schemas/"))
            exported.set("http/schemas/index.ts#" + decl.name.text, value);
        }
      }
    }
    modules.push({ path, file, local, imports: new Map() });
  }
  for (const { path, file, local, imports } of modules) {
    for (const stmt of file.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      const names = stmt.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) continue;
      const source = posix.join(
        posix.dirname(path),
        stmt.moduleSpecifier.text.replace(/\.js$/u, ".ts"),
      );
      for (const name of names.elements) {
        const value = exported.get(source + "#" + (name.propertyName ?? name.name).text);
        if (value) {
          imports.set(name.name.text, value);
          local.set(name.name.text, value.expr);
        }
      }
    }
  }
  for (const { file, local, imports } of modules) {
    visit(file, (node) => {
      const verb = member(node);
      if (
        !verb ||
        !["get", "post", "put", "patch", "delete"].includes(verb) ||
        node.expression.expression.getText() !== "app"
      )
        return;
      const args = node.arguments.slice(1);
      const paths = pathsFor(node, local);
      if (
        !paths.length &&
        legacyMetadata &&
        file.fileName === "http/routes/oauth-access-metadata.ts"
      )
        return;
      if (!paths.length)
        throw new Error(
          "Cannot verify dynamic HTTP path in " +
            file.fileName +
            ": " +
            node.arguments[0]?.getText(),
        );
      const auth = args.find(
        (arg) => member(arg) && arg.expression.expression.getText() === "scope",
      );
      const route = { scope: member(auth), response: successfulFields(args.at(-1)) };
      for (const arg of args) {
        if (!ts.isCallExpression(arg) || !ts.isIdentifier(arg.expression)) continue;
        const kind = arg.expression.text;
        if (kind !== "validateJson" && kind !== "validateQuery") continue;
        const [expr] = arg.arguments;
        const ref = expr && ts.isIdentifier(expr) ? imports.get(expr.text) : undefined;
        route[kind === "validateJson" ? "body" : "query"] = requestFields(
          ref?.expr ?? expr,
          ref?.local ?? local,
        );
      }
      for (const path of paths) {
        const key = verb.toUpperCase() + " " + path;
        const scope = routes[key] ? [routes[key].scope, route.scope].join("+") : route.scope;
        routes[key] = { ...route, scope };
      }
    });
  }
  return JSON.parse(
    JSON.stringify(
      Object.fromEntries(Object.entries(routes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    ),
  );
}

export function readSurface(root, options) {
  const base = join(root, "packages/gateway/src");
  return extractSurface(
    readdirSync(base, { recursive: true })
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
      .sort()
      .map((path) => [path.replaceAll("\\", "/"), readFileSync(join(base, path), "utf8")]),
    options,
  );
}
