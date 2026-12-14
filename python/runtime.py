"""Explicit runtime operations. Each load/run gets a new interpreter."""

from __future__ import annotations

import asyncio
import dataclasses
import importlib.util
import inspect
import json
import math
import os
from pathlib import Path
import re
import sys
import threading
import time
import traceback
import uuid
from itertools import islice


SECRET = re.compile(
    r"(api[_-]?key|passw(or)?d|secret|authorization|access[_-]?token|refresh[_-]?token|^token$|cookie|private[_-]?key)",
    re.I,
)
MAX_VISITS = 750


def clean(value, depth=0, budget=None):
    """Bound each snapshot and mask likely credential fields before crossing the process boundary."""
    if budget is None:
        budget = [48000]
    budget[0] -= 8
    if budget[0] <= 0 or depth > 12:
        return "…"
    if isinstance(value, str):
        limit = min(12000, budget[0])
        budget[0] -= len(value)
        return value if len(value) <= limit else value[:limit] + "…"
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, dict):
        result = {}
        for k, v in islice(value.items(), 100):
            key = str(k)[:240]
            budget[0] -= len(key)
            result[key] = (
                "[masked]" if SECRET.search(key) else clean(v, depth + 1, budget)
            )
            if budget[0] <= 0:
                break
        if len(result) < len(value):
            result["…"] = "truncated"
        return result
    if isinstance(value, (tuple, set, list, frozenset)):
        result = []
        for item in islice(value, 100):
            result.append(clean(item, depth + 1, budget))
            if budget[0] <= 0:
                break
        if len(result) < len(value):
            result.append("…")
        return result
    try:
        if hasattr(value, "model_dump"):
            return clean(
                value.model_dump(mode="python", exclude_none=True), depth + 1, budget
            )
        if dataclasses.is_dataclass(value):
            return clean(
                {f.name: getattr(value, f.name) for f in dataclasses.fields(value)},
                depth + 1,
                budget,
            )
    except Exception:
        pass
    if isinstance(value, (uuid.UUID, Path)):
        return str(value)
    return f"<{type(value).__name__}>"


def load_module(file):
    # Import by package name where possible, so explicit relative imports work.
    path = Path(file).resolve()
    root = path.parent
    package = []
    while (root / "__init__.py").is_file() and root != root.parent:
        package.insert(0, root.name)
        root = root.parent
    sys.path[:0] = list(
        dict.fromkeys(
            [str(root), str(path.parent), str(Path.cwd()), str(Path.cwd() / "src")]
        )
    )
    name = ".".join([*package, path.stem]) if package else "_agent_graph_entry"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


async def target(request):
    module = load_module(request["path"])
    symbol = request["symbol"]
    if not symbol.isidentifier() or symbol.startswith("__"):
        raise ValueError("Choose a module-level variable or zero-argument factory.")
    if symbol not in vars(module):
        raise ValueError(
            f"No module-level target named '{symbol}'. Choose another target."
        )
    value = vars(module)[symbol]
    if request.get("factory"):
        value = value()
        if inspect.isawaitable(value):
            value = await value
    if not hasattr(value, "get_graph") and hasattr(value, "compile"):
        value = value.compile()
    if (
        not hasattr(value, "get_graph")
        and not hasattr(value, "invoke")
        and not hasattr(value, "ainvoke")
    ):
        raise TypeError(
            f"'{symbol}' is not a runnable. For a factory select '{symbol}()'."
        )
    return value


def schema(data, direction):
    try:
        getter = getattr(data, f"get_{direction}_jsonschema", None)
        full = (
            getter()
            if getter
            else getattr(data, f"get_{direction}_schema")().model_json_schema()
        )
        # Message union schema definitions can dwarf the graph.
        return clean(
            {k: v for k, v in full.items() if k not in ("$defs", "definitions")},
            budget=[5000],
        )
    except Exception:
        return None


def runtime_node(node, node_id):
    data = node.data
    type_name = type(data).__name__
    name = str(node.name or node.id)
    kind = "function"
    row = {"id": node_id, "name": name}
    if node.id in ("__start__", "__end__"):
        kind = "input" if node.id == "__start__" else "output"
        name = kind.capitalize()
    elif inspect.isclass(data):
        kind = "output" if name.endswith("Output") else "input"
    else:
        for pattern, label in [
            ("prompt", "prompt"),
            ("model|chat|llm", "model"),
            ("tool", "tool"),
            ("retriev", "retriever"),
            ("parser", "parser"),
            ("graph", "subgraph"),
            ("parallel", "parallel"),
        ]:
            if re.search(pattern, name + " " + type_name, re.I):
                kind = label
                break
        if kind == "prompt":
            try:
                row["prompts"] = [dict(role="template", text=data.pretty_repr()[:8000])]
            except Exception:
                pass
        if kind == "tool":
            tools = getattr(data, "tools_by_name", None)
            if isinstance(tools, dict):
                row["tools"] = list(tools)[:100]
        if kind == "model":
            row["model"] = str(
                getattr(data, "model_name", None) or getattr(data, "model", "") or ""
            )[:160]
        row["reads"] = list(getattr(data, "input_variables", []) or [])
        row["inputs"] = schema(data, "input")
        row["outputs"] = schema(data, "output")
    # A runtime graph may expose functions that were registered in a loop or a subgraph.
    fn = getattr(data, "func", None) or getattr(data, "afunc", None)
    if inspect.isfunction(fn) and kind not in ("input", "output"):
        file = Path(fn.__code__.co_filename)
        if (
            file.suffix == ".py"
            and file.is_absolute()
            and file.is_file()
            and file.resolve().is_relative_to(Path.cwd().resolve())
            and "site-packages" not in file.parts
        ):
            row.update(file=str(file), line=fn.__code__.co_firstlineno - 1)
    row.update(kind=kind, name=name, implementation=type_name)
    return row


def describe(value, request):
    graph = dict(
        symbol=request["symbol"],
        name=request["symbol"],
        factory=request.get("factory", False),
        kind="LangChain",
        nodes=[],
        edges=[],
        issues=[],
        fields=[],
        runtime=True,
    )
    getter = getattr(value, "get_graph", None)
    if getter:
        params = inspect.signature(getter).parameters
        kwargs = {"xray": True} if "xray" in params else {}
        if "config" in params:
            kwargs["config"] = request.get("config") or None
        raw = getter(**kwargs)
        graph["kind"] = "LangGraph" if "__start__" in raw.nodes else "LangChain"
        mapping = {}
        for i, node in enumerate(raw.nodes.values()):
            node_id = str(node.id)
            # LCEL creates fresh UUIDs on every get_graph() call.
            if graph["kind"] == "LangChain" and re.fullmatch(
                r"[a-fA-F0-9]{32}", node_id
            ):
                node_id = f"runnable_{i}"
            mapping[node.id] = node_id
            graph["nodes"].append(runtime_node(node, node_id))
        for edge in raw.edges:
            graph["edges"].append(
                {
                    "from": mapping[edge.source],
                    "to": mapping[edge.target],
                    "conditional": bool(edge.conditional),
                    "label": str(edge.data)[:200] if edge.data is not None else "",
                }
            )
    else:
        graph["nodes"].append(
            dict(id="runnable", kind="function", name=request["symbol"])
        )
    graph["inputs"] = schema(value, "input")
    graph["outputs"] = schema(value, "output")
    for key, prop in (graph["inputs"] or {}).get("properties", {}).items():
        if isinstance(prop, dict):
            graph["fields"].append(
                dict(name=key, type=prop.get("type") or prop.get("title", ""))
            )
    return graph


def callback(emit, graph):
    from langchain_core.callbacks import BaseCallbackHandler

    node_ids = {n["id"] for n in graph["nodes"]}

    class Recorder(BaseCallbackHandler):
        run_inline = True

        def __init__(self):
            self.start = time.perf_counter()
            self.starts = {}
            self.lock = threading.Lock()
            self.count = 0

        def begin(self, kind, serialized, inputs, kw):
            meta = kw.get("metadata") or {}
            name = (
                kw.get("name")
                or (serialized or {}).get("name")
                or ((serialized or {}).get("id") or [kind])[-1]
            )
            parent = str(kw.get("parent_run_id") or "")
            node = meta.get("langgraph_node")
            # X-ray subgraphs prefix inner node IDs with their outer graph path.
            namespace = meta.get("langgraph_checkpoint_ns") or ""
            if node and "|" in namespace:
                path = [segment.split(":", 1)[0] for segment in namespace.split("|")]
                qualified = ":".join(path)
                if qualified in node_ids:
                    node = qualified
            tags = kw.get("tags") or []
            if not parent and kind == "chain":
                kind = "root"
            elif kind == "chain" and any(tag.startswith("graph:step:") for tag in tags):
                kind = "node"
            if not node:
                matching = [n["id"] for n in graph["nodes"] if n["name"] == name]
                if len(matching) == 1:
                    node = matching[0]
                elif graph["kind"] == "LangChain":
                    step = next(
                        (t.split(":")[-1] for t in tags if t.startswith("seq:step:")),
                        None,
                    )
                    steps = [
                        n
                        for n in graph["nodes"]
                        if n["kind"] not in ("input", "output")
                    ]
                    if step and step.isdigit() and 0 < int(step) <= len(steps):
                        node = steps[int(step) - 1]["id"]
            run = str(kw["run_id"])
            with self.lock:
                self.count += 1
                if self.count > MAX_VISITS:
                    if self.count == MAX_VISITS + 1:
                        emit(
                            dict(
                                type="warning",
                                message=f"Showing only the first {MAX_VISITS} calls.",
                            )
                        )
                    return
                self.starts[run] = time.perf_counter()
                emit(
                    dict(
                        type="start",
                        id=run,
                        parent=parent,
                        node=node,
                        kind=kind,
                        name=str(name)[:200],
                        step=meta.get("langgraph_step"),
                        model=meta.get("ls_model_name"),
                        at=round((self.starts[run] - self.start) * 1000, 2),
                        input=clean(inputs),
                    )
                )

        def finish(self, output=None, error=None, **kw):
            run = str(kw["run_id"])
            with self.lock:
                start = self.starts.pop(run, None)
                if start is None:
                    return
                event = dict(
                    type="finish",
                    id=run,
                    duration=round((time.perf_counter() - start) * 1000, 2),
                )
                if error is not None:
                    event["error"] = f"{type(error).__name__}: {error}"[:3000]
                else:
                    event["output"] = clean(output)
                emit(event)

        def on_chain_start(self, serialized, inputs, **kw):
            self.begin(kw.get("run_type") or "chain", serialized, inputs, kw)

        def on_chat_model_start(self, serialized, messages, **kw):
            self.begin("model", serialized, messages, kw)

        def on_llm_start(self, serialized, prompts, **kw):
            self.begin("model", serialized, prompts, kw)

        def on_tool_start(self, serialized, input_str, **kw):
            self.begin("tool", serialized, kw.get("inputs") or input_str, kw)

        def on_retriever_start(self, serialized, query, **kw):
            self.begin("retriever", serialized, query, kw)

        def on_chain_end(self, outputs, **kw):
            self.finish(outputs, **kw)

        def on_tool_end(self, output, **kw):
            self.finish(output, **kw)

        def on_retriever_end(self, documents, **kw):
            self.finish(documents, **kw)

        def on_llm_end(self, response, **kw):
            self.finish(response, **kw)

        def on_chain_error(self, error, **kw):
            self.finish(error=error, **kw)

        on_tool_error = on_llm_error = on_retriever_error = on_chain_error

    return Recorder()


async def execute(request, emit):
    value = await target(request)
    graph = None
    try:
        graph = describe(value, request)
        emit({"type": "graph", "graph": graph})
    except Exception as exc:
        if request["action"] == "load":
            raise
        emit(dict(type="warning", message=f"Graph unavailable: {exc}"))
    if request["action"] == "load":
        return
    config = dict(request.get("config") or {})
    if "callbacks" in config:
        raise ValueError("The callbacks field is reserved for the trace recorder.")
    if request["action"] == "run":
        config["callbacks"] = [callback(emit, graph or {"nodes": [], "kind": ""})]
    start = time.perf_counter()
    if hasattr(value, "ainvoke"):
        result = await value.ainvoke(request["input"], config=config)
    else:
        result = value.invoke(request["input"], config=config)
    emit(
        dict(
            type="result",
            output=clean(result),
            duration=round((time.perf_counter() - start) * 1000, 2),
        )
    )


def main():
    debug = len(sys.argv) > 1
    if debug:
        file = Path(sys.argv[1])
        try:
            request = json.loads(file.read_text("utf8"))
        finally:
            file.unlink(missing_ok=True)

        def emit(event):
            if event["type"] == "result":
                print(json.dumps(event["output"], ensure_ascii=False, indent=2))
    else:
        request = json.load(sys.stdin)
        # Keep user prints and native libraries off the JSON-lines protocol.
        stream = os.fdopen(os.dup(1), "w", encoding="utf-8")
        os.dup2(2, 1)

        def emit(event):
            print(
                json.dumps(event, ensure_ascii=True, allow_nan=False),
                file=stream,
                flush=True,
            )

    sys.argv = [request["path"]]
    try:
        asyncio.run(execute(request, emit))
    except BaseException as exc:
        if debug:
            raise
        emit(
            dict(
                type="error",
                message=f"{type(exc).__name__}: {exc}"[:3000],
                traceback=traceback.format_exc()[-8000:],
            )
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
