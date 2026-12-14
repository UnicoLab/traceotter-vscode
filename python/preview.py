"""Read a Python editor buffer using only the standard library. Never import a project."""

from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path

if __package__:
    from .resources import inspect_source, safe_strings
    from . import call_graph, class_graphs, project_index, teams, templates
else:
    # -I -S excludes both the workspace and the bundled helpers from sys.path.
    sys.path.insert(0, str(Path(__file__).parent))
    from resources import inspect_source, safe_strings
    import class_graphs
    import call_graph
    import project_index
    import teams
    import templates

START, END = "__start__", "__end__"
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
BUILDERS = {"StateGraph", "Graph", "MessageGraph"}
AGENTS = {"create_agent", "create_react_agent"}
METHODS = {
    "add_node",
    "add_edge",
    "add_conditional_edges",
    "set_entry_point",
    "set_conditional_entry_point",
    "set_finish_point",
    "add_sequence",
    "compile",
}


def code(expr):
    return ast.unparse(expr) if expr is not None else ""


def short(expr):
    if isinstance(expr, ast.Name):
        return expr.id
    if isinstance(expr, ast.Attribute):
        return expr.attr
    return ""


def arg(call, index, name):
    return next(
        (k.value for k in call.keywords if k.arg == name),
        call.args[index] if index < len(call.args) else None,
    )


def values(expr):
    return expr.elts if isinstance(expr, (ast.List, ast.Tuple, ast.Set)) else [expr]


def assignments(body):
    for stmt in body:
        if isinstance(stmt, (ast.Assign, ast.AnnAssign)) and stmt.value is not None:
            targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
            for target in targets:
                if isinstance(target, (ast.Name, ast.Attribute)):
                    yield code(target), stmt.value


def location(expr, file):
    return {"file": str(file), "line": expr.lineno - 1, "end": expr.end_lineno - 1}


def classify(name):
    for pattern, kind in [
        ("prompt|from_messages|from_template", "prompt"),
        ("model|^chat|llm|openai|anthropic|gemini", "model"),
        ("tool", "tool"),
        ("retriev|vectorstore", "retriever"),
        ("parser", "parser"),
        ("branch|route|condition", "router"),
        ("parallel|assign|map$", "parallel"),
        ("graph|agent", "subgraph"),
    ]:
        if re.search(pattern, name, re.I):
            return kind
    return "function"


def definitions(body, path):
    return {
        stmt.name: (stmt, path)
        for stmt in body
        if isinstance(stmt, (*FUNCTIONS, ast.ClassDef))
    }


def local_symbols(tree, file, root, buffers):
    """Follow explicit local imports and re-exports with a per-preview budget."""
    symbols, aliases, modules = {}, {}, {}
    packages = project_index.nearby_packages(file, root)
    seen = set()

    def find(origin, stmt, item, depth):
        if depth > 4 or (origin, stmt, item.name) in seen:
            return None
        seen.add((origin, stmt, item.name))
        module = stmt.module or ""
        if not stmt.level and module.startswith(("langchain", "langgraph", "typing")):
            return None
        path = project_index.resolve(
            origin, root, module, stmt.level, packages, Path.is_file
        )
        if path is None or path == file:
            return None
        if path not in modules:
            if len(modules) >= 24 or not project_index.within(path, root):
                return None
            text = buffers.get(str(path))
            if text is None:
                text = project_index.read(path, root)
            if text is None:
                return None
            try:
                modules[path] = project_index.parse_source(text)
            except (UnicodeError, SyntaxError, ValueError, RecursionError):
                return None
        related = modules[path]
        local = definitions(related.body, path)
        if item.name in local:
            return local[item.name]
        for reexport in related.body:
            if isinstance(reexport, ast.ImportFrom):
                for sub in reexport.names:
                    if (sub.asname or sub.name) == item.name:
                        return find(path, reexport, sub, depth + 1)
        return None

    for stmt in tree.body:
        if isinstance(stmt, ast.ImportFrom):
            for item in stmt.names:
                key = item.asname or item.name
                aliases[key] = item.name
                definition = find(file, stmt, item, 0)
                if definition:
                    symbols[key] = definition
    return symbols, [str(p) for p in modules], aliases, modules


class Scope:
    def __init__(self, tree, path, imports, aliases, factory=None, owner=None):
        self.owner = owner
        self.state_type = None
        self.class_values = dict(assignments(owner.body)) if owner else {}
        self.body = (factory or tree).body
        self.factory, self.path, self.aliases = factory, path, aliases
        self.symbols = {
            **imports,
            **definitions(tree.body, path),
            **(definitions(owner.body, path) if owner else {}),
            **definitions(self.body, path),
        }
        self.env = dict(assignments(tree.body))
        self.env.update(self.class_values)
        self.env.update(assignments(self.body))
        self.langchain = any(
            isinstance(n, ast.ImportFrom) and (n.module or "").startswith("langchain")
            for n in tree.body
        )
        self.graphs, self.builders = [], {}

    def resolve(self, expr):
        seen = set()
        while (
            isinstance(expr, ast.Name) and expr.id in self.env and expr.id not in seen
        ):
            seen.add(expr.id)
            expr = self.env[expr.id]
        return expr

    def name(self, expr):
        return self.aliases.get(short(expr), short(expr))

    def string(self, expr):
        expr = self.resolve(expr)
        if isinstance(expr, ast.Constant):
            return str(expr.value)
        return {"START": START, "END": END}.get(self.name(expr))

    def new(self, symbol, expr, kind):
        target = self.factory.name if self.factory else symbol
        graph = dict(
            name=target,
            symbol=target,
            factory=bool(self.factory),
            kind=kind,
            line=(self.factory or expr).lineno - 1,
            fields=[],
            nodes=[],
            edges=[],
            issues=[],
        )
        if self.factory:
            args = self.factory.args
            if (
                len(args.posonlyargs + args.args) > len(args.defaults)
                or None in args.kw_defaults
            ):
                graph["requiresArgs"] = True
        self.graphs.append(graph)
        return graph

    @staticmethod
    def issue(graph, msg, line, level="warning"):
        graph["issues"].append(dict(message=msg, line=line, level=level))

    def prompts(self, expr):
        result = []
        seen = set()

        def add(role, text):
            text = self.string(text) or code(text)
            if text and (role, text) not in seen:
                seen.add((role, text))
                result.append(dict(role=role, text=text[:6000]))

        # Include referenced template declarations, but never execute formatting expressions.
        refs = [
            self.resolve(n)
            for n in ast.walk(expr)
            if isinstance(n, ast.Name)
            and n.id in self.env
            and isinstance(self.resolve(n), ast.Call)
            and self.name(self.resolve(n).func)
            in (
                "from_messages",
                "from_template",
                "ChatPromptTemplate",
                "PromptTemplate",
            )
        ]
        for root in [expr, *refs]:
            for n in ast.walk(root):
                if not isinstance(n, ast.Call):
                    continue
                name = self.name(n.func)
                if name in ("from_messages", "ChatPromptTemplate"):
                    for pair in values(self.resolve(arg(n, 0, "messages"))):
                        if (
                            isinstance(pair, (ast.Tuple, ast.List))
                            and len(pair.elts) == 2
                        ):
                            add(self.string(pair.elts[0]) or "message", pair.elts[1])
                elif name in ("from_template", "PromptTemplate"):
                    add("template", arg(n, 0, "template"))
                elif name in ("HumanMessage", "SystemMessage", "AIMessage"):
                    add(name[:-7].lower(), arg(n, 0, "content"))
                for kw in n.keywords:
                    if kw.arg in ("system_prompt", "prompt") and self.string(kw.value):
                        add(
                            "system" if kw.arg == "system_prompt" else "prompt",
                            kw.value,
                        )
        return result

    def node(self, graph, key, expr, kind=None):
        definition, path = self.symbols.get(
            short(expr), (self.resolve(expr), self.path)
        )
        if not key or definition is None:
            return
        if any(node["id"] == key for node in graph["nodes"]):
            self.issue(graph, f"Duplicate node '{key}'.", expr.lineno - 1)
            return
        fn = isinstance(definition, FUNCTIONS)
        call = isinstance(definition, ast.Call)
        origin = self.name(definition.func) if call else short(expr)
        row = dict(
            id=key,
            name=key,
            kind=kind or classify(origin),
            reads=[],
            writes=[],
            prompts=self.prompts(definition),
            **location(definition, path),
        )
        if fn or isinstance(definition, ast.Lambda):
            args = definition.args.posonlyargs + definition.args.args
            state = next((a.arg for a in args if a.arg not in ("self", "cls")), None)
            if fn:
                first = next(
                    (
                        stmt
                        for stmt in definition.body
                        if not (
                            isinstance(stmt, ast.Expr)
                            and isinstance(stmt.value, ast.Constant)
                            and isinstance(stmt.value.value, str)
                        )
                    ),
                    definition,
                )
                row["breakLine"] = first.lineno - 1
                row["description"] = (ast.get_docstring(definition) or "")[:1600]
                row["signature"] = definition.name + "(" + code(definition.args) + ")"
                if definition.returns:
                    row["signature"] += " → " + code(definition.returns)
            reads, writes = set(), set()
            for item in ast.walk(definition):
                if isinstance(item, ast.Subscript) and short(item.value) == state:
                    (reads if isinstance(item.ctx, ast.Load) else writes).add(
                        self.string(item.slice)
                    )
                if (
                    isinstance(item, ast.Attribute)
                    and short(item.value) == state
                    and item.attr not in ("get", "items", "keys", "values", "update")
                ):
                    (reads if isinstance(item.ctx, ast.Load) else writes).add(item.attr)
                if (
                    isinstance(item, ast.Call)
                    and isinstance(item.func, ast.Attribute)
                    and item.func.attr == "get"
                    and short(item.func.value) == state
                ):
                    reads.add(self.string(arg(item, 0, "key")))
                if isinstance(item, ast.Return) or isinstance(item, ast.Lambda):
                    result = item.value if isinstance(item, ast.Return) else item.body
                    if isinstance(result, ast.Call) and short(result.func) == "Command":
                        for dest in values(arg(result, 0, "goto")):
                            if self.string(dest):
                                self.edge(
                                    graph,
                                    key,
                                    self.string(dest),
                                    item,
                                    "goto",
                                    "Command",
                                )
                        result = next(
                            (kw.value for kw in result.keywords if kw.arg == "update"),
                            None,
                        )
                    if isinstance(result, ast.Dict):
                        writes.update(self.string(k) for k in result.keys)
                    if isinstance(result, ast.Call) and short(result.func) == "dict":
                        writes.update(k.arg for k in result.keywords)
            row.update(reads=sorted(reads - {None}), writes=sorted(writes - {None}))
            if row["prompts"] and row["kind"] == "function":
                row["kind"] = "prompt"
        elif call:
            row["signature"] = code(definition.func)
            if origin == "ToolNode":
                row["tools"] = [
                    code(t)
                    for t in values(self.resolve(arg(definition, 0, "tools")))
                    if t
                ]
            if row["kind"] == "model":
                row["model"] = self.string(arg(definition, 0, "model"))
        graph["nodes"].append(row)
        return row

    def edge(self, graph, source, target, expr, label="", via=""):
        if source and target:
            graph["edges"].append(
                {
                    "from": source,
                    "to": target,
                    "label": label,
                    "via": via,
                    "conditional": bool(via),
                    "line": expr.lineno - 1,
                }
            )
        else:
            self.issue(
                graph,
                "Computed edge. Load the runtime graph to resolve it.",
                expr.lineno - 1,
                "information",
            )

    def routes(self, graph, source, call, offset):
        path = arg(call, offset, "path")
        mapping = self.resolve(arg(call, offset + 1, "path_map"))
        via = code(path) or "condition"
        destinations = []
        if isinstance(mapping, ast.Dict):
            destinations = [
                (self.string(k) or code(k), self.string(v))
                for k, v in zip(mapping.keys, mapping.values)
            ]
        elif isinstance(mapping, (ast.Tuple, ast.List)):
            destinations = [("", self.string(v)) for v in mapping.elts]
        elif self.name(path) == "tools_condition":
            destinations = [("", "tools"), ("", END)]
        else:
            fn = self.symbols.get(short(path), (path,))[0]
            annotation = getattr(fn, "returns", None)
            if (
                isinstance(annotation, ast.Subscript)
                and self.name(annotation.value) == "Literal"
            ):
                destinations = [("", self.string(e)) for e in values(annotation.slice)]
            elif fn:
                for ret in ast.walk(fn):
                    if isinstance(ret, (ast.Return, ast.Lambda)):
                        value = ret.value if isinstance(ret, ast.Return) else ret.body
                        choices = (
                            [value.body, value.orelse]
                            if isinstance(value, ast.IfExp)
                            else [value]
                        )
                        destinations.extend(
                            ("", self.string(choice))
                            for choice in choices
                            if self.string(choice)
                        )
        if not destinations:
            self.issue(
                graph,
                f"Dynamic route via {via}. Load the runtime graph for more detail.",
                call.lineno - 1,
                "information",
            )
        for label, target in dict.fromkeys(destinations):
            self.edge(graph, source, target, call, label, via)

    def set_schema(self, graph, schema):
        graph["schema"] = code(schema)
        cls = self.symbols.get(short(schema), (None,))[0]
        if self.name(schema) == "MessagesState" or (
            isinstance(cls, ast.ClassDef)
            and any(self.name(b) == "MessagesState" for b in cls.bases)
        ):
            graph["fields"].append(dict(name="messages", type="list[AnyMessage]"))
        graph["fields"].extend(
            dict(name=key, type=annotation)
            for key, (annotation, _) in class_graphs.fields(self, schema).items()
        )

    def builder(self, expr, symbol):
        if not isinstance(expr, ast.Call):
            return self.builders.get(code(expr))
        name = self.name(expr.func)
        if name in teams.FACTORIES:
            return teams.team(self, expr, symbol, teams.FACTORIES[name])
        if (
            name in BUILDERS
            or name == "GraphBuilder"
            or (name == "new_graph" and self.owner)
        ):
            graph = self.new(
                symbol, expr, "LangGraph" if name in BUILDERS else "Agent graph"
            )
            state = arg(expr, 0, "state_schema") or self.state_type
            self.set_schema(graph, state)
            if name in BUILDERS:
                for direction in ("input", "output"):
                    explicit = next(
                        (
                            kw.value
                            for kw in expr.keywords
                            if kw.arg in (direction, direction + "_schema")
                        ),
                        None,
                    )
                    model = class_graphs.contract(self, explicit or state)
                    if model:
                        # Graph state can include channels first populated by a later node.
                        if not explicit:
                            model.pop("required", None)
                        graph[direction + "s"] = model
            return graph
        if self.owner or any(
            isinstance(expr, ast.Call) and self.name(expr.func) == "GraphBuilder"
            for expr in self.env.values()
        ):
            name = {
                "node": "add_node",
                "edge": "add_edge",
                "entrypoint": "set_entry_point",
                "finish": "set_finish_point",
                "build": "compile",
                "add_conditional_edge": "add_conditional_edges",
                "conditional_edge": "add_conditional_edges",
            }.get(name, name)
        if name not in METHODS or not isinstance(expr.func, ast.Attribute):
            return None
        graph = self.builder(expr.func.value, symbol)
        if not graph:
            return None
        if name == "compile" and symbol and not self.factory:
            graph.update(symbol=symbol, name=symbol, line=expr.lineno - 1)
        elif name == "add_node":
            node, action = arg(expr, 0, "node"), arg(expr, 1, "action")
            key = self.string(node) if action else short(node)
            if key:
                self.node(graph, key, action or node)
            else:
                self.issue(
                    graph,
                    "Computed node name. Load the runtime graph to resolve it.",
                    expr.lineno - 1,
                    "information",
                )
        elif name == "add_sequence":
            previous = None
            for part in values(self.resolve(arg(expr, 0, "nodes"))):
                if not part:
                    continue
                key, func = (
                    (self.string(part.elts[0]), part.elts[1])
                    if isinstance(part, ast.Tuple) and len(part.elts) == 2
                    else (short(part), part)
                )
                self.node(graph, key, func)
                if previous:
                    self.edge(graph, previous, key, expr)
                previous = key
        elif name == "add_edge":
            for src in values(self.resolve(arg(expr, 0, "start_key"))):
                self.edge(
                    graph, self.string(src), self.string(arg(expr, 1, "end_key")), expr
                )
        elif name == "add_conditional_edges":
            self.routes(graph, self.string(arg(expr, 0, "source")), expr, 1)
        elif name == "set_conditional_entry_point":
            self.routes(graph, START, expr, 0)
        elif name == "set_entry_point":
            self.edge(graph, START, self.string(arg(expr, 0, "key")), expr)
        elif name == "set_finish_point":
            self.edge(graph, self.string(arg(expr, 0, "key")), END, expr)
        return graph

    def agent(self, symbol, expr):
        graph = self.new(symbol, expr, "LangChain agent")
        old = self.name(expr.func) == "create_react_agent"
        key = "agent" if old else "model"
        row = self.node(graph, key, expr, "model")
        model = arg(expr, 0, "model")
        row["model"] = (
            self.string(model) or short(model) or short(getattr(model, "func", None))
        )
        row.update(reads=["messages"], writes=["messages"])
        graph["fields"] = [dict(name="messages", type="list[AnyMessage]")]
        self.edge(graph, START, key, expr)
        tools = self.resolve(arg(expr, 1, "tools"))
        if (
            tools
            and (not isinstance(tools, (ast.List, ast.Tuple)) or tools.elts)
            and not (isinstance(tools, ast.Constant) and tools.value is None)
        ):
            tool = self.node(graph, "tools", tools, "tool")
            tool.update(
                tools=[code(t) for t in values(tools)],
                reads=["messages"],
                writes=["messages"],
            )
            self.edge(graph, key, "tools", expr, "tool call", "agent")
            self.edge(graph, "tools", key, expr)
            self.edge(graph, key, END, expr, "finish", "agent")
        else:
            self.edge(graph, key, END, expr)
        graph["inferred"] = True

    def io_types(self, target, fn):
        if isinstance(fn, FUNCTIONS):
            param = class_graphs.parameter(fn)
            if param and param.annotation:
                target["inputs"] = class_graphs.contract(self, param.annotation)
            if fn.returns:
                target["outputs"] = class_graphs.contract(self, fn.returns)

    def chain(self, symbol, expr):
        graph = self.new(symbol, expr, "LangChain")

        def step(part, previous, label="", depth=0):
            if depth > 32 or len(graph["nodes"]) >= 200:
                return previous
            value = self.resolve(part)
            if isinstance(value, ast.BinOp) and isinstance(value.op, ast.BitOr):
                left = step(value.left, previous, label, depth + 1)
                return step(value.right, left, "", depth + 1)
            if (
                isinstance(value, ast.Call)
                and self.name(value.func) == "RunnableSequence"
            ):
                for child in value.args:
                    previous = step(child, previous, "", depth + 1)
                return previous
            if isinstance(value, ast.Call):
                constructor = self.name(value.func)
                if constructor in ("RunnableParallel", "RunnableMap"):
                    branches = []
                    for child in value.args:
                        branches.extend(step(child, previous, "", depth + 1))
                    for kw in value.keywords:
                        branches.extend(
                            step(kw.value, previous, kw.arg or "", depth + 1)
                        )
                    return branches or previous
                if constructor == "pipe" and isinstance(value.func, ast.Attribute):
                    previous = step(value.func.value, previous, label, depth + 1)
                    for child in value.args:
                        previous = step(child, previous, "", depth + 1)
                    return previous
            if isinstance(value, ast.Dict):
                return [
                    node
                    for key, child in zip(value.keys, value.values)
                    for node in step(child, previous, self.string(key) or "", depth + 1)
                ]
            name = (
                short(part)
                or (short(value.func) if isinstance(value, ast.Call) else "")
                or "lambda"
            )
            key = "step_" + str(len(graph["nodes"]) + 1)
            source = part
            if (
                isinstance(value, ast.Call)
                and self.name(value.func) == "RunnableLambda"
            ):
                source = arg(value, 0, "func") or part
                name = short(source) or name
            row = self.node(graph, key, source)
            if not row:
                return previous
            row["name"] = label or name
            self.io_types(row, self.symbols.get(short(source), (None,))[0])
            if previous == [START] and not label and row.get("inputs"):
                graph["inputs"] = row["inputs"]
            if row["prompts"] and row["kind"] == "prompt":
                row["reads"] = sorted(
                    set(
                        var
                        for p in row["prompts"]
                        for var in re.findall(r"(?<!\{)\{(\w+)\}", p["text"])
                    )
                )
            for parent in previous:
                self.edge(graph, parent, key, part, label)
            return [key]

        ends = step(expr, [START])
        for last in ends:
            self.edge(graph, last, END, expr)
        if len(ends) == 1 and graph["nodes"] and graph["nodes"][-1].get("outputs"):
            graph["outputs"] = graph["nodes"][-1]["outputs"]

    def parse(self):
        if self.factory:
            for decorator in self.factory.decorator_list:
                fn = decorator.func if isinstance(decorator, ast.Call) else decorator
                if self.name(fn) == "entrypoint":
                    workflow = self.factory
                    graph = self.new(workflow.name, workflow, "LangGraph")
                    graph.update(factory=False, inferred=True)
                    self.io_types(graph, workflow)
                    graph.pop("requiresArgs", None)
                    graph["nodes"] = [dict(id=START, name="Input", kind="input")]
                    self.node(graph, workflow.name, ast.Name(id=workflow.name))
                    graph["nodes"].append(dict(id=END, name="Output", kind="output"))
                    self.edge(graph, START, workflow.name, workflow)
                    self.edge(graph, workflow.name, END, workflow)
                    self.issue(
                        graph,
                        "Functional entry point. Run to inspect nested tasks in Trace.",
                        workflow.lineno - 1,
                        "information",
                    )
                    return [graph]
        returned = []
        declared = {}
        for stmt in self.body:
            bound = list(assignments([stmt]))
            if bound:
                symbol, expr = bound[0]
            elif isinstance(stmt, (ast.Expr, ast.Return)):
                symbol, expr = "", stmt.value
            else:
                continue
            if expr is None:
                continue
            graph = self.builder(expr, symbol)
            if (
                not graph
                and isinstance(stmt, ast.Return)
                and isinstance(expr, ast.Call)
                and self.builders
            ):
                # A streaming or tracing wrapper may own the compiled graph.
                wrapped = [
                    self.builders.get(code(value.func.value))
                    for value in [*expr.args, *(k.value for k in expr.keywords)]
                    if isinstance(value, ast.Call)
                    and isinstance(value.func, ast.Attribute)
                    and value.func.attr in ("compile", "build")
                ]
                matches = [item for item in wrapped if item]
                if len(matches) == 1:
                    graph = matches[0]
            if graph:
                if symbol:
                    self.builders[symbol] = graph
                elif isinstance(stmt, ast.Return):
                    returned.append(graph)
                continue
            if isinstance(stmt, ast.Return) and short(expr) in declared:
                returned.append(declared[short(expr)])
                continue
            if not symbol and not isinstance(stmt, ast.Return):
                continue
            before = len(self.graphs)
            fn = self.name(expr.func) if isinstance(expr, ast.Call) else ""
            if fn in AGENTS:
                self.agent(symbol, expr)
            elif (
                (fn == "RunnableLambda" and self.langchain)
                or fn
                in (
                    "RunnableSequence",
                    "RunnableBranch",
                    "RunnableParallel",
                    "RunnableMap",
                )
                or (
                    fn == "pipe"
                    and isinstance(expr.func, ast.Attribute)
                    and self.langchain
                )
                or isinstance(expr, ast.BinOp)
                and isinstance(expr.op, ast.BitOr)
                and not isinstance(expr.left, (ast.Constant, ast.Set))
                and not (
                    isinstance(expr.right, ast.Constant) and expr.right.value is None
                )
                and not (
                    symbol[:1].isupper()
                    and isinstance(expr.left, ast.Name)
                    and isinstance(expr.right, ast.Name)
                )
                and not (
                    isinstance(expr.left, ast.Dict) and isinstance(expr.right, ast.Dict)
                )
            ):
                self.chain(symbol, expr)
            if len(self.graphs) > before:
                if symbol:
                    declared[symbol] = self.graphs[-1]
                else:
                    returned.append(self.graphs[-1])
        if self.factory:
            if (
                self.owner
                and not returned
                and len(self.graphs) == 1
                and self.graphs[0]["nodes"]
            ):
                # Attribute assignment in __init__ or a builder with an opaque return wrapper.
                returned = self.graphs
                returned[0]["inferred"] = True
            self.graphs = returned[:1]
        for graph in self.graphs:
            ids = {n["id"] for n in graph["nodes"]}
            for key, role in [(START, "Input"), (END, "Output")]:
                if any(key in (e["from"], e["to"]) for e in graph["edges"]):
                    graph["nodes"].insert(
                        0 if key == START else len(graph["nodes"]),
                        dict(id=key, name=role, kind=role.lower()),
                    )
                    ids.add(key)
            for edge in graph["edges"]:
                for key in [edge["from"], edge["to"]]:
                    if key not in ids:
                        self.issue(
                            graph,
                            f"Node '{key}' has no visible declaration.",
                            edge["line"],
                        )
                        graph["nodes"].append(dict(id=key, name=key, kind="unknown"))
                        ids.add(key)
            if graph["kind"] == "LangGraph" and START not in ids:
                self.issue(
                    graph,
                    "No entry point visible. Add an edge from START or load the runtime graph.",
                    graph["line"],
                )
        return self.graphs


def preview(request):
    file = Path(request["path"]).absolute()
    root = Path(request.get("root", file.parent)).absolute()
    try:
        tree = project_index.parse_source(request["source"].lstrip("\ufeff"))
    except SyntaxError as e:
        return {
            "graphs": [],
            "error": f"Line {e.lineno}: {e.msg}",
            "line": (e.lineno or 1) - 1,
        }
    imports, watched, aliases, modules = local_symbols(
        tree, file, root, request.get("buffers", {})
    )
    scope = Scope(tree, file, imports, aliases)
    graphs = scope.parse()

    def make_scope(owner, method):
        return Scope(tree, file, imports, aliases, method, owner)

    for fn in tree.body:
        if isinstance(fn, ast.ClassDef):
            graphs.extend(class_graphs.inspect_class(fn, make_scope))
        elif isinstance(fn, FUNCTIONS):
            graphs.extend(Scope(tree, file, imports, aliases, fn).parse())
    graphs.extend(
        call_graph.discover(
            tree,
            scope,
            root,
            request.get("buffers", {}),
            modules,
            {g["symbol"] for g in graphs},
        )
    )
    watched = [str(path) for path in modules]
    if file.name == "agent.py" and any("sample" in graph for graph in graphs):
        manifest = file.with_name("pyproject.toml")
        text = project_index.read(manifest, root)
        if text is not None:
            watched.append(str(manifest))
            provider = class_graphs.package_provider(tree, text)
            if provider:
                for graph in graphs:
                    if graph["symbol"] in provider and not graph.get("member"):
                        graph["provider"] = provider[graph["symbol"]]
    graphs.sort(key=lambda g: 0 if "team" in g else 1)
    inventory = inspect_source(tree, file, graphs)
    for path, related in modules.items():
        inventory.extend(inspect_source(related, path, graphs))
    library, sidecars = templates.discover(
        file, root, tree, modules, request.get("buffers", {}), graphs
    )
    return {
        "graphs": safe_strings(graphs),
        "watched": watched + sidecars,
        "resources": inventory,
        "templates": library,
    }


if __name__ == "__main__":
    print(json.dumps(preview(json.load(sys.stdin))))
