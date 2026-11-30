/**
 * The closures of `body(() => …)` calls that a build may reuse (research/24, "Closures"): what each
 * one's result may depend on, found in its code, as Observable finds a cell's references and Svelte
 * a reactive statement's dependencies. A closure qualifies when every name it uses from outside is a
 * provided module (replicad, the feature library), a pure global, a variable whose value is read
 * when `body()` is called, or a helper function of the model that qualifies itself; and when it
 * changes nothing outside itself. Its key is its code and its helpers', and the variables' values.
 */
import type { AnyNode, Node, Program } from "acorn";
import type { Analysis, Span } from "./analyze.ts";
import { bound, scopeNames } from "./deps.ts";

export interface ClosureKey {
  /** The closure, the first argument of a `body()` call. */
  span: Span;
  /** Its code and that of the helpers it calls, which a later build's must equal. */
  text: string;
  /** The variables whose values it reads, in the scope of the call. */
  deps: string[];
}

/** Modules whose bindings are the same objects in every build (`PROVIDED` in the kernel's prepare.ts). */
export const STABLE_MODULES = new Set(["replicad", "replicad/shape-functions", "@patchwork-cad/features"]);

/** Functions of the provided modules that change their state, which a reused closure wouldn't do again. */
const STATEFUL = new Set(["registerFont", "defineFeature", "setOC", "loadFont", "setManifold"]);

/** Globals that give the same result for the same arguments; `Math.random` excepted below. */
const PURE_GLOBALS = new Set(["Math", "Number", "String", "Boolean", "Array", "Object", "JSON", "Infinity", "NaN", "undefined", "parseInt", "parseFloat", "isFinite", "isNaN"]);

/** Functions of the pure globals other than Math's that don't change their arguments. */
const PURE_STATICS = new Set(["from", "isArray", "of", "keys", "values", "entries", "fromEntries", "isFinite", "isInteger", "isSafeInteger", "isNaN", "parseFloat", "parseInt", "stringify", "parse", "raw", "fromCharCode", "fromCodePoint"]);

/** Methods that read, not change, the array, string or number they are called on. */
const READING_METHODS = new Set(["map", "filter", "reduce", "reduceRight", "slice", "concat", "some", "every", "find", "findIndex", "findLast", "findLastIndex", "includes", "indexOf", "lastIndexOf", "join", "flat", "flatMap", "at", "forEach", "entries", "keys", "values", "toFixed", "toString", "toPrecision", "toSorted", "toReversed", "with"]);

type Fn = Extract<AnyNode, { type: "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression" }>;
const isFn = (n: AnyNode | null | undefined): n is Fn => !!n && (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");

function children(node: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  for (const value of Object.values(node)) for (const v of Array.isArray(value) ? value : [value]) if (v && typeof v === "object" && typeof (v as AnyNode).type === "string") out.push(v as AnyNode);
  return out;
}

/** The root identifier of a member chain, `a` of `a.b[c].d`. */
const rootOf = (n: AnyNode): AnyNode => (n.type === "MemberExpression" ? rootOf(n.object as AnyNode) : n.type === "ChainExpression" ? rootOf(n.expression as AnyNode) : n);

/** What a function reads from outside and whether it changes anything outside, or why it can't be reused. */
interface Usage {
  free: Set<string>;
  why?: string;
}

/** The names `fn` uses from outside itself, and whether it is one that can be keyed by them: it assigns to none of them, changes none of their contents and uses no `this`, `arguments` or `eval`. */
function usage(fn: Fn): Usage {
  const free = new Set<string>();
  let why: string | undefined;
  const fail = (reason: string) => (why ??= reason);
  const isLocal = (name: string, scopes: ReadonlySet<string>[]) => scopes.some((s) => s.has(name));
  const binding = new Set<AnyNode>();
  const walk = (node: AnyNode, parent: AnyNode | undefined, scopes: ReadonlySet<string>[]) => {
    const names = scopeNames(node);
    // A function's own declarations live in its body block, which scopeNames gives when the walk reaches it.
    if (names.length) scopes = [...scopes, new Set(names)];
    if (node.type === "VariableDeclarator") for (const id of bound(node.id)) binding.add(id);
    if (isFn(node)) {
      if (node.id) binding.add(node.id);
      for (const p of node.params) for (const id of bound(p)) binding.add(id);
      if (node.async || node.generator) fail("it is async or a generator");
    }
    if (node.type === "CatchClause") for (const id of bound(node.param)) binding.add(id);
    switch (node.type) {
      case "ThisExpression":
      case "Super":
      case "MetaProperty":
      case "WithStatement":
      case "ImportExpression":
      case "AwaitExpression":
      case "YieldExpression":
      case "ClassDeclaration":
      case "ClassExpression":
        fail(`it uses ${node.type}`);
        break;
      case "Identifier": {
        const isKey = (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) || (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) || parent?.type === "LabeledStatement" || parent?.type === "BreakStatement" || parent?.type === "ContinueStatement";
        if (!isKey && !binding.has(node) && !isLocal(node.name, scopes)) {
          if (node.name === "arguments" || node.name === "eval") fail(`it uses ${node.name}`);
          free.add(node.name);
        }
        break;
      }
      case "AssignmentExpression":
      case "UpdateExpression": {
        const target = (node.type === "AssignmentExpression" ? node.left : node.argument) as AnyNode;
        const ids = target.type === "MemberExpression" ? [rootOf(target)] : bound(target as never);
        for (const id of ids) if (id.type !== "Identifier" || !isLocal(id.name, scopes)) fail("it changes a variable or object from outside");
        break;
      }
      case "UnaryExpression":
        if (node.operator === "delete") {
          const root = rootOf(node.argument as AnyNode);
          if (root.type !== "Identifier" || !isLocal(root.name, scopes)) fail("it deletes from an object from outside");
        }
        break;
      case "CallExpression":
      case "NewExpression": {
        const callee = node.callee as AnyNode;
        if (callee.type === "MemberExpression") {
          const root = rootOf(callee);
          const method = !callee.computed && callee.property.type === "Identifier" ? callee.property.name : undefined;
          if (root.type === "Identifier" && root.name === "Math" && method === "random") fail("it calls Math.random");
          // Object.assign and the like change their arguments.
          if (root.type === "Identifier" && root.name !== "Math" && PURE_GLOBALS.has(root.name) && !isLocal(root.name, scopes) && (method === undefined || !PURE_STATICS.has(method))) fail(`it calls ${root.name}.${method ?? "[…]"}`);
          // A method of a value from outside may change it, e.g. push; a module's or a pure global's functions don't.
          if (root.type === "Identifier" && !isLocal(root.name, scopes) && !PURE_GLOBALS.has(root.name) && method !== undefined && !READING_METHODS.has(method)) free.add(`${root.name}.${method}()`);
        }
        break;
      }
    }
    for (const child of children(node)) walk(child, node, scopes);
  };
  walk(fn, undefined, []);
  return why ? { free, why } : { free };
}

/** Where a name used by `fn`, at `path` in the program, is bound: by an import, a declaration of a variable or a function, a parameter; or nowhere, a global. */
type Binding = ({ kind: "import"; module: string; imported: string } | { kind: "helper"; fn: Fn; path: AnyNode[] } | { kind: "variable" } | { kind: "global" }) & { scope: AnyNode | undefined };

function bindingOf(name: string, path: readonly AnyNode[], program: Program): Binding {
  for (let i = path.length - 1; i >= 0; i--) {
    const scope = path[i]!;
    if (scope.type === "Program") break;
    if (!scopeNames(scope).includes(name)) continue;
    // A function declared in this scope, or a const initialized with a function, is a helper.
    const body = scope.type === "BlockStatement" ? scope.body : [];
    for (const s of body) {
      if (s.type === "FunctionDeclaration" && s.id?.name === name) return { kind: "helper", fn: s, path: [...path.slice(0, i + 1)], scope };
      if (s.type === "VariableDeclaration" && s.kind === "const") for (const d of s.declarations) if (d.id.type === "Identifier" && d.id.name === name && isFn(d.init as AnyNode)) return { kind: "helper", fn: d.init as Fn, path: [...path.slice(0, i + 1), s, d], scope };
    }
    return { kind: "variable", scope };
  }
  return { ...moduleBinding(name, program), scope: program };
}

function moduleBinding(name: string, program: Program): Binding {
  for (const s of program.body) {
    if (s.type === "ImportDeclaration") {
      const sp = s.specifiers.find((x) => x.local.name === name);
      if (sp) return { kind: "import", module: String(s.source.value), imported: sp.type === "ImportSpecifier" ? (sp.imported.type === "Identifier" ? sp.imported.name : String(sp.imported.value)) : "*", scope: program };
    }
    const decl = s.type === "ExportNamedDeclaration" ? s.declaration : s.type === "ExportDefaultDeclaration" ? s.declaration : s;
    if (!decl) continue;
    if (decl.type === "FunctionDeclaration" && decl.id?.name === name) return { kind: "helper", fn: decl, path: [program], scope: program };
    if (decl.type === "ClassDeclaration" && decl.id?.name === name) return { kind: "variable", scope: program };
    if (decl.type === "VariableDeclaration") {
      for (const d of decl.declarations) {
        if (!bound(d.id).some((id) => (id as { name: string }).name === name)) continue;
        if (decl.kind === "const" && d.id.type === "Identifier" && isFn(d.init as AnyNode)) return { kind: "helper", fn: d.init as Fn, path: [program, decl, d], scope: program };
        return { kind: "variable", scope: program };
      }
    }
  }
  return { kind: "global", scope: undefined };
}

/** Whether `name` is assigned to anywhere in the program, so that a helper bound to it may be another function by then. */
function assigned(name: string, program: Program): boolean {
  let found = false;
  const walk = (node: AnyNode) => {
    if (found) return;
    if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
      const target = (node.type === "AssignmentExpression" ? node.left : node.argument) as AnyNode;
      if (bound(target as never).some((id) => (id as { name: string }).name === name)) found = true;
    }
    children(node).forEach(walk);
  };
  walk(program);
  return found;
}

/** The path from the program to `target`, its ancestors and itself. */
function pathTo(program: Program, target: Node): AnyNode[] | undefined {
  const walk = (node: AnyNode, path: AnyNode[]): AnyNode[] | undefined => {
    if (node === target) return [...path, node];
    if (node.start > target.start || node.end < target.end) return undefined;
    for (const child of children(node)) {
      const found = walk(child, [...path, node]);
      if (found) return found;
    }
    return undefined;
  };
  return walk(program, []);
}

/**
 * What the closure `fn` at `path` depends on, or why it can't be keyed: the code of it and its
 * helpers, and the variables they read, in the scope of the call.
 */
function closureKey(fn: Fn, path: AnyNode[], analysis: Analysis, source: string): { text: string; deps: string[] } | { why: string } {
  const texts: string[] = [];
  const deps = new Set<string>();
  const seen = new Set<Fn>();
  const visit = (f: Fn, at: AnyNode[]): string | undefined => {
    if (seen.has(f)) return undefined;
    seen.add(f);
    const { free, why } = usage(f);
    if (why) return why;
    texts.push(source.slice(f.start, f.end));
    // Names first, so that a global's reason is about the global, not a method call of it.
    for (const name of [...free].sort((a, b) => Number(a.endsWith("()")) - Number(b.endsWith("()")))) {
      // A method call on a variable from outside, other than one that only reads it.
      if (name.endsWith("()")) {
        const root = name.slice(0, name.indexOf("."));
        const method = name.slice(name.indexOf(".") + 1, -2);
        const b = bindingOf(root, at, analysis.program);
        if (b.kind === "import" && STABLE_MODULES.has(b.module) && !STATEFUL.has(method)) continue;
        return `it calls ${name}, which may change it`;
      }
      const b = bindingOf(name, at, analysis.program);
      if (b.kind === "global") {
        if (!PURE_GLOBALS.has(name)) return `it uses the global ${name}`;
      } else if (b.kind === "import" && STATEFUL.has(b.imported)) {
        return `it calls ${name}, which changes the library's state`;
      } else if (b.kind === "helper" && !assigned(name, analysis.program)) {
        const reason = visit(b.fn, b.path);
        if (reason) return `${name}: ${reason}`;
      } else if (b.kind !== "import" || !STABLE_MODULES.has(b.module)) {
        // Its value is read where body() is called: a helper's variable must be the same one there, not shadowed.
        if (bindingOf(name, path, analysis.program).scope !== b.scope) return `${name} is another variable where body() is called`;
        deps.add(name);
      }
    }
    return undefined;
  };
  const why = visit(fn, path);
  if (why) return { why };
  return { text: texts.join("\n"), deps: [...deps].sort() };
}

/** The keys of the model's `body()` closures that can be reused, and why the others can't. */
export function closureKeys(analysis: Analysis, source: string): { keys: ClosureKey[]; skipped: { span: Span; why: string }[] } {
  const keys: ClosureKey[] = [];
  const skipped: { span: Span; why: string }[] = [];
  for (const call of analysis.calls) {
    if (call.type !== "body" || !call.args[0]) continue;
    const span = call.args[0];
    let node: AnyNode | undefined;
    const find = (n: AnyNode) => {
      if (node) return;
      if (isFn(n) && n.start === span.start && n.end === span.end) node = n;
      else if (n.start <= span.start && n.end >= span.end) children(n).forEach(find);
    };
    find(analysis.program);
    if (!node) continue;
    const path = pathTo(analysis.program, node)!.slice(0, -1);
    const key = closureKey(node as Fn, path, analysis, source);
    if ("why" in key) skipped.push({ span, why: key.why });
    else keys.push({ span, ...key });
  }
  return { keys, skipped };
}
