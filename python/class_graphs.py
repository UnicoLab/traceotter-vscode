"""Inspect class-based pipelines without importing the application or its SDK."""

from __future__ import annotations

import ast
import json
import re

METHODS = (ast.FunctionDef, ast.AsyncFunctionDef)
TYPED = {"GraphAgent", "LangGraphAgent", "ModelAgent", "BaseGraphAgent"}


def fields(scope, schema, visited=None):
    """Include inherited local dataclass, TypedDict and model fields."""
    visited = set() if visited is None else visited
    if isinstance(schema, ast.Constant) and isinstance(schema.value, str):
        name = schema.value
    else:
        name = getattr(schema, "id", None)
    if not name or name in visited:
        return {}
    visited.add(name)
    cls = scope.symbols.get(name, (None,))[0]
    if not isinstance(cls, ast.ClassDef):
        return {}
    result = {}
    for base in cls.bases:
        result.update(fields(scope, base, visited))
    for stmt in cls.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            annotation = ast.unparse(stmt.annotation)
            if stmt.target.id.startswith("_") or annotation.startswith(
                ("ClassVar[", "typing.ClassVar[")
            ):
                continue
            value = stmt.value
            required = value is None or (
                isinstance(value, ast.Constant) and value.value is ...
            )
            if isinstance(value, ast.Call) and scope.name(value.func) == "Field":
                required = not any(
                    k.arg in ("default", "default_factory") for k in value.keywords
                ) and (
                    not value.args
                    or isinstance(value.args[0], ast.Constant)
                    and value.args[0].value is ...
                )
            result[stmt.target.id] = (annotation, required)
    return result


def contract(scope, annotation):
    if annotation is None:
        return None
    attrs = fields(scope, annotation)
    return {
        "title": ast.unparse(annotation),
        "properties": {k: {"annotation": t} for k, (t, _) in attrs.items()},
        "required": [k for k, (_, required) in attrs.items() if required],
    }


def bases(scope, cls):
    for base in cls.bases:
        name = scope.name(base.value if isinstance(base, ast.Subscript) else base)
        if name in TYPED:
            args = []
            if isinstance(base, ast.Subscript):
                args = (
                    base.slice.elts
                    if isinstance(base.slice, ast.Tuple)
                    else [base.slice]
                )
            return name, args
    return "", []


def parameter(fn):
    args = fn.args.posonlyargs + fn.args.args
    return next((a for a in args if a.arg not in ("self", "cls")), None)


def references(node, children):
    """List visible dependencies without inferring the order of arbitrary Python calls."""
    targets = {}
    for call in ast.walk(node):
        if not isinstance(call, ast.Call):
            continue
        name = ast.unparse(call.func)
        if name in children:
            targets[name] = children[name]
        elif name.startswith(("self.", "cls.")) and name.count(".") <= 2:
            targets[name] = name
        elif name.endswith(
            (".invoke", ".ainvoke", "_tool", ".get_prompt", "invoke_with_retry")
        ):
            targets[name] = name
    return list(targets.values())[:24]


def example(scope):
    """Offer only small JSON literals from an explicit class example, never evaluate calls."""
    expr = scope.class_values.get("example_input")
    if isinstance(expr, ast.Attribute) and expr.attr == "example_input":
        source = scope.symbols.get(getattr(expr.value, "id", None), (None,))[0]
        if isinstance(source, ast.ClassDef):
            expr = next(
                (
                    stmt.value
                    for stmt in source.body
                    if isinstance(stmt, ast.Assign)
                    and ast.unparse(stmt.targets[0]) == "example_input"
                ),
                None,
            )
    if not isinstance(expr, ast.Dict):
        return None
    try:
        value = ast.literal_eval(expr)
        text = json.dumps(value, allow_nan=False)
        if len(text) > 8000 or re.search(
            r'(?i)"[^"]*(?:key|passwd|password|token|secret|credential|auth|headers|cookie|dsn|connection_string)[^"]*"\s*:',
            text,
        ):
            return None
        return value
    except (TypeError, ValueError, RecursionError, OverflowError):
        return None


def decorate(scope, graph, cls, methods, base, params, children):
    graph.update(symbol=cls.name, name=cls.name, factory=True)
    graph.pop("requiresArgs", None)
    constructor = methods.get("__init__")
    if constructor:
        args = constructor.args
        if (
            len(args.posonlyargs + args.args) > 1 + len(args.defaults)
            or None in args.kw_defaults
        ):
            graph["requiresArgs"] = True
    if base == "BaseGraphAgent" and len(params) == 1 and graph["kind"] == "Agent graph":
        graph["kind"] = "Agentomatic"
    if (
        base in ("GraphAgent", "ModelAgent", "LangGraphAgent")
        and "agents_hub" in scope.frameworks
    ):
        graph["host"] = "Agents Hub"
        graph["sample"] = example(scope)
    if len(params) >= 2:
        graph["inputs"] = contract(scope, params[0])
        graph["outputs"] = contract(scope, params[1])
    else:
        for name, direction in (
            ("input_to_state", "inputs"),
            ("state_to_output", "outputs"),
        ):
            method = methods.get(name)
            if method:
                ann = (
                    method.returns
                    if direction == "outputs"
                    else getattr(parameter(method), "annotation", None)
                )
                if ann:
                    graph[direction] = contract(scope, ann)
    for node in graph["nodes"]:
        source = next(
            (f for f in methods.values() if f.lineno - 1 == node.get("line")), None
        )
        if source is not None:
            node["calls"] = references(source, children)
            if node["kind"] == "function" and any(
                name in children.values() for name in node["calls"]
            ):
                node["kind"] = "subgraph"
        if node["id"] in ("__start__", "__end__"):
            method = methods.get(
                "input_to_state" if node["id"] == "__start__" else "state_to_output"
            )
            if method:
                node.update(
                    file=str(scope.path),
                    line=method.lineno - 1,
                    end=method.end_lineno - 1,
                    signature=method.name + "(" + ast.unparse(method.args) + ")",
                )
    return graph


def operation(scope, cls, method, chain, base, params):
    """A typed graph method is one operation. Only explicit chain() declares sequential edges."""
    expr = method or chain
    graph = scope.new(cls.name, expr, "Agent chain" if chain else "Typed agent")
    graph["inferred"] = True
    graph["nodes"].append(dict(id="__start__", name="Input", kind="input"))
    if params:
        scope.set_schema(graph, params[0])
    previous = "__start__"
    if chain:
        for i, stage in enumerate(chain.args):
            key = ast.unparse(stage)
            if any(n["id"] == key for n in graph["nodes"]):
                key = f"{key} #{i + 1}"
            scope.node(graph, key, stage, "subgraph")
            scope.edge(graph, previous, key, stage)
            previous = key
    else:
        previous = "run"
        row = scope.node(
            graph,
            previous,
            ast.Name(id=method.name),
            "model" if base == "ModelAgent" else None,
        )
        row["name"] = cls.name
        if len(params) > 1:
            row["writes"] = sorted(set(row["writes"]) | fields(scope, params[1]).keys())
        # Direct awaited child calls have a visible sequence. Branching or gathered
        # operations stay on the method card rather than guessing an execution path.
        current = "__start__"
        children = {
            name: ast.unparse(value.args[0])
            for name, value in scope.class_values.items()
            if isinstance(value, ast.Call)
            and scope.name(value.func) == "child"
            and value.args
        }
        for stmt in method.body:
            if not isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.Expr)):
                break
            value = stmt.value
            if isinstance(value, ast.Await):
                value = value.value
            if (
                not isinstance(value, ast.Call)
                or not isinstance(value.func, ast.Attribute)
                or ast.unparse(value.func.value) != "self"
            ):
                continue
            child = children.get(value.func.attr)
            if child and not any(n["id"] == child for n in graph["nodes"]):
                scope.node(graph, child, value.func, "subgraph")
                scope.edge(graph, current, child, stmt)
                current = child
        scope.edge(graph, current, previous, method)
    graph["nodes"].append(dict(id="__end__", name="Output", kind="output"))
    scope.edge(graph, previous, "__end__", expr)
    return graph


def inspect_class(cls, make_scope):
    """Prefer a declared graph builder over a single-operation fallback."""
    methods = {n.name: n for n in cls.body if isinstance(n, METHODS)}
    scope = make_scope(cls, None)
    base, params = bases(scope, cls)
    children = {}
    chain = None
    for name, value in scope.class_values.items():
        if isinstance(value, ast.Call):
            if scope.name(value.func) == "child" and value.args:
                children["self." + name] = ast.unparse(value.args[0])
            if name == "graph" and scope.name(value.func) == "chain" and value.args:
                chain = value
    discovered = []
    for name, method in methods.items():
        if name not in (
            "build_graph",
            "create_graph",
            "make_graph",
            "get_graph",
            "graph",
            "__init__",
        ) and not any(
            isinstance(n, ast.Call)
            and scope.name(n.func)
            in (
                "StateGraph",
                "MessageGraph",
                "new_graph",
                "GraphBuilder",
                "create_agent",
                "create_react_agent",
                "create_deep_agent",
            )
            for n in ast.walk(method)
        ):
            continue
        local = make_scope(cls, method)
        if params:
            local.state_type = (
                params[-1] if base in ("BaseGraphAgent", "LangGraphAgent") else None
            )
        for graph in local.parse():
            if not graph["nodes"]:
                continue
            decorate(local, graph, cls, methods, base, params, children)
            # Class and static factories may be usable even with a required constructor.
            decorators = {scope.name(d) for d in method.decorator_list}
            if name != "__init__" and (
                decorators & {"staticmethod", "classmethod"}
                or name not in ("build_graph", "create_graph", "make_graph")
            ):
                static = bool(decorators & {"staticmethod", "classmethod"})
                graph["member"] = name
                graph["static"] = static
                graph["target"] = (
                    cls.name + ("" if static else "()") + "." + name + "()"
                )
                args = method.args
                count = len(args.posonlyargs + args.args) - (
                    0 if "staticmethod" in decorators else 1
                )
                graph["requiresArgs"] = bool(
                    (not static and graph.get("requiresArgs"))
                    or count > len(args.defaults)
                    or None in args.kw_defaults
                )
            discovered.append(graph)
    if discovered:
        return discovered
    method = methods.get("graph")
    if base and (method or chain):
        graph = operation(scope, cls, method, chain, base, params)
        return [decorate(scope, graph, cls, methods, base, params, children)]
    return []
