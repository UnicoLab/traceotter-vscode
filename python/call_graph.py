"""Bounded source-only call graphs for Python agents managed by a host."""

from __future__ import annotations

import ast
from collections import deque
from pathlib import Path
import re

if __package__:
    from . import class_graphs, project_index
else:
    import class_graphs
    import project_index

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
ENTRIES = ("execute", "ainvoke", "invoke", "run", "handle", "__call__")
MAX_NODES = 64
MAX_LINKS = 170


def entry(cls):
    if not isinstance(cls, ast.ClassDef):
        return None
    if not any(
        n.endswith(("Agent", "AgentExecutor"))
        for n in [
            cls.name,
            *(ast.unparse(b).split("[")[0].split(".")[-1] for b in cls.bases),
        ]
    ):
        return None
    methods = {n.name: n for n in cls.body if isinstance(n, FUNCTIONS)}
    return next((methods[n] for n in ENTRIES if n in methods), None)


class Calls(ast.NodeVisitor):
    """Keep lexical call sites and mark control-dependent calls. Never unfold a nested body eagerly."""

    def __init__(self):
        self.items = []
        self.guards = []
        self.awaiting = False

    def visit_Call(self, node):
        self.items.append((node, self.awaiting, self.guards[-1] if self.guards else ""))
        self.generic_visit(node)

    def visit_Await(self, node):
        before = self.awaiting
        self.awaiting = True
        self.visit(node.value)
        self.awaiting = before

    def generic_visit(self, node):
        guard = {
            ast.If: "if",
            ast.IfExp: "if",
            ast.For: "loop",
            ast.AsyncFor: "loop",
            ast.While: "loop",
            ast.ExceptHandler: "except",
            getattr(ast, "Match", None): "match",
            ast.comprehension: "loop",
        }.get(type(node))
        if guard:
            self.guards.append(guard)
        super().generic_visit(node)
        if guard:
            self.guards.pop()

    def visit_FunctionDef(self, node):
        pass

    visit_AsyncFunctionDef = visit_ClassDef = visit_Lambda = visit_FunctionDef


class Resolver:
    def __init__(self, tree, file, root, buffers, modules):
        self.file, self.root, self.buffers = file, root, buffers
        self.modules = modules
        self.tree = tree
        self.symbols = {}
        self.aliases = {}
        self.packages = project_index.nearby_packages(file, root)

    def namespace(self, path):
        if path in self.symbols:
            return self.symbols[path]
        tree = self.tree if path == self.file else self.modules.get(path)
        if (
            tree is None
            and len(self.modules) < 32
            and project_index.within(path, self.root)
        ):
            source = self.buffers.get(str(path))
            if source is None:
                source = project_index.read(path, self.root)
            if source is not None:
                try:
                    tree = project_index.parse_source(source)
                    self.modules[path] = tree
                except (ValueError, SyntaxError, RecursionError):
                    pass
        result = {}
        for stmt in tree.body if tree else []:
            if isinstance(stmt, FUNCTIONS):
                result[stmt.name] = (path, stmt)
            elif isinstance(stmt, ast.Import):
                for item in stmt.names:
                    module = project_index.resolve(
                        path, self.root, item.name, 0, self.packages, Path.is_file
                    )
                    if module:
                        self.aliases[path, item.asname or item.name] = module
            elif isinstance(stmt, ast.ImportFrom):
                imported = project_index.resolve(
                    path,
                    self.root,
                    stmt.module or "",
                    stmt.level,
                    self.packages,
                    Path.is_file,
                )
                for item in stmt.names:
                    if imported:
                        result[item.asname or item.name] = (imported, item.name)
                    if not stmt.module or (imported and imported.name == "__init__.py"):
                        full = ".".join(filter(None, [stmt.module, item.name]))
                        module = project_index.resolve(
                            path,
                            self.root,
                            full,
                            stmt.level,
                            self.packages,
                            Path.is_file,
                        )
                        if module:
                            self.aliases[path, item.asname or item.name] = module
        self.symbols[path] = result
        return result

    def function(self, path, name, depth=0):
        found = self.namespace(path).get(name)
        if found and isinstance(found[1], str):
            return self.function(*found, depth + 1) if depth < 4 else None
        return found


def build(scope, cls, method, origin, resolver, variable=None):
    """Edges mean possible calls, never observed execution or chronological order."""
    symbol = variable or cls.name
    label = symbol + "." + method.name
    graph = dict(
        name=label,
        symbol=symbol,
        target=label,
        kind="Python calls",
        factory=False,
        line=method.lineno - 1,
        nodes=[],
        edges=[],
        issues=[],
        fields=[],
        inferred=True,
        callGraph=True,
        sourceOnly=True,
        entry=label,
    )
    methods = {n.name: n for n in cls.body if isinstance(n, FUNCTIONS)}
    if "__init__" in methods:
        graph["constructor"] = (
            cls.name + "(" + ast.unparse(methods["__init__"].args) + ")"
        )
    param = class_graphs.parameter(method)
    graph["inputs"] = class_graphs.contract(scope, getattr(param, "annotation", None))
    graph["outputs"] = class_graphs.contract(scope, method.returns)
    queue = deque([(origin, method, label, 0)])
    names = {(origin, method.lineno): label}
    seen_edges = set()
    while queue:
        file, fn, ident, depth = queue.popleft()
        calls = Calls()
        for stmt in fn.body:
            calls.visit(stmt)
        kind = "subgraph" if depth == 0 else "function"
        if re.search(r"llm|model|completion|retry", fn.name, re.I):
            kind = "model"
        elif re.search("prompt|template", fn.name, re.I):
            kind = "prompt"
        elif any(
            ast.unparse(c.func) in ("asyncio.gather", "asyncio.TaskGroup")
            for c, _, _ in calls.items
        ):
            kind = "parallel"
        source = dict(
            id=ident,
            name=ident,
            kind=kind,
            file=str(file),
            line=fn.lineno - 1,
            end=fn.end_lineno - 1,
            breakLine=next(
                (
                    n.lineno - 1
                    for n in fn.body
                    if not (
                        isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)
                    )
                ),
                fn.lineno - 1,
            ),
            signature=fn.name
            + "("
            + ast.unparse(fn.args)
            + ")"
            + (" → " + ast.unparse(fn.returns) if fn.returns else ""),
            description=(ast.get_docstring(fn) or "")[:700],
            subtitle=file.name + " · L" + str(fn.lineno),
            reads=[],
            writes=[],
            calls=[],
        )
        if depth == 0:
            source.update(inputs=graph["inputs"], outputs=graph["outputs"])
        graph["nodes"].append(source)
        param = class_graphs.parameter(fn)
        if param:
            source["reads"] = sorted(
                {
                    n.attr
                    for n in ast.walk(fn)
                    if isinstance(n, ast.Attribute)
                    and isinstance(n.value, ast.Name)
                    and n.value.id == param.arg
                }
            )[:25]
        nested = {n.name: n for n in fn.body if isinstance(n, FUNCTIONS)}
        for call, awaited, guard in calls.items:
            callee = call.func
            found = None
            if isinstance(callee, ast.Name):
                found = (
                    (file, nested[callee.id])
                    if callee.id in nested
                    else resolver.function(file, callee.id)
                )
            elif isinstance(callee, ast.Attribute):
                resolver.namespace(file)
                qualifier = ast.unparse(callee.value)
                imported = resolver.aliases.get((file, qualifier))
                if imported:
                    found = resolver.function(imported, callee.attr)
                elif (
                    qualifier in ("self", "cls")
                    and file == origin
                    and callee.attr in methods
                ):
                    found = (origin, methods[callee.attr])
                elif qualifier in ("self", "ctx", "asyncio", "cls") or awaited:
                    name = ast.unparse(callee)
                    if name not in source["calls"] and len(source["calls"]) < 16:
                        source["calls"].append(name)
            if not found:
                continue
            if depth >= 5 or len(graph["edges"]) >= MAX_LINKS:
                graph["partial"] = True
                continue
            child_path, child = found
            key = (child_path, child.lineno)
            if key not in names:
                if len(names) >= MAX_NODES:
                    graph["partial"] = True
                    continue
                target = child.name
                if target in names.values():
                    target = f"{child.name} · {len(names) + 1}"
                names[key] = target
                queue.append((child_path, child, target, depth + 1))
            dest = names[key]
            if (ident, dest) in seen_edges:
                continue
            seen_edges.add((ident, dest))
            graph["edges"].append(
                {
                    "from": ident,
                    "to": dest,
                    "file": str(file),
                    "line": call.lineno - 1,
                    "label": guard or ("await" if awaited else ""),
                    "conditional": bool(guard),
                    "via": f"{file.name} · L{call.lineno}",
                }
            )
    return graph


def discover(tree, scope, root, buffers, modules, known):
    """Find a hosted agent both where it is declared and where it is constructed."""
    resolver = None
    for stmt in tree.body:
        variable = None
        if isinstance(stmt, ast.ClassDef):
            cls, origin = stmt, scope.path
        elif isinstance(stmt, (ast.Assign, ast.AnnAssign)) and isinstance(
            stmt.value, ast.Call
        ):
            target = stmt.targets[0] if isinstance(stmt, ast.Assign) else stmt.target
            if not isinstance(target, ast.Name):
                continue
            variable = target.id
            cls, origin = scope.symbols.get(
                getattr(stmt.value.func, "id", ""), (None, None)
            )
        else:
            continue
        method = entry(cls)
        if not method or cls.name in known:
            continue
        if resolver is None:
            resolver = Resolver(tree, scope.path, root, buffers, modules)
        known.add(cls.name)
        yield build(scope, cls, method, origin, resolver, variable)
