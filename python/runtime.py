"""Explicit runtime operations. Each load/run gets a new interpreter."""

from __future__ import annotations

import asyncio
import dataclasses
from contextlib import ExitStack
import importlib.util
import inspect
import json
import io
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

if __package__:
    from .resources import redact, safe_strings
    from . import class_runtime, input_schema
    from . import observations as obs
else:
    from resources import redact, safe_strings
    import class_runtime
    import input_schema
    import observations as obs


SECRET = re.compile(
    r"(api[_-]?key|passw(or)?d|secret|authorization|access[_-]?token|refresh[_-]?token|^token$|cookie|private[_-]?key|^auth$|credentials?|^headers$|^dsn$|connection[_-]?string|database[_-]?url)",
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
        return redact(value if len(value) <= limit else value[:limit] + "…")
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
            try:
                contents = value.model_dump(mode="json")
            except (TypeError, ValueError):
                contents = value.model_dump(mode="python")
            return clean(contents, depth + 1, budget)
        if callable(getattr(value, "dict", None)) and hasattr(value, "__fields__"):
            return clean(value.dict(), depth + 1, budget)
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
    if package:
        # Let Python initialize each parent before the leaf. An __init__.py can
        # itself re-export this agent, in which case import_module reuses it.
        name = ".".join(
            package if path.name == "__init__.py" else [*package, path.stem]
        )
        module = importlib.import_module(name)
        if (
            not getattr(module, "__file__", None)
            or Path(module.__file__).resolve() != path
        ):
            raise ImportError(
                f"The selected environment resolved {name} to a different file."
            )
        return module
    name = "_agent_graph_entry"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


async def target(request, stack):
    symbol = request["symbol"]
    if not symbol.isidentifier() or symbol.startswith("__"):
        raise ValueError("Choose a module-level variable or zero-argument factory.")
    if request.get("adapter") == "package" and request.get("factory"):
        return class_runtime.PackageAgent(request, stack)
    module = load_module(request["path"])
    if symbol not in vars(module):
        raise ValueError(
            f"No module-level target named '{symbol}'. Choose another target."
        )
    value = vars(module)[symbol]
    member = request.get("member")
    is_class = inspect.isclass(value)
    if is_class and not request.get("factory"):
        raise ValueError(f"Choose {symbol}() to instantiate this class.")
    if member and (
        not is_class or not member.isidentifier() or member.startswith("__")
    ):
        raise ValueError("Invalid graph method.")
    if request.get("factory") and not (member and request.get("static")):
        if is_class:
            try:
                inspect.signature(value).bind()
            except TypeError as exc:
                raise ValueError(
                    f"{symbol} needs constructor arguments. Expose a zero-argument factory in the module."
                ) from exc
            except ValueError:
                pass
        value = value()
        if inspect.isawaitable(value):
            value = await value
    if member:
        factory = getattr(value, member)
        if callable(factory):
            try:
                inspect.signature(factory).bind()
            except TypeError as exc:
                raise ValueError(
                    f"{member} takes arguments. Use a zero-argument wrapper."
                ) from exc
            value = factory()
        else:
            value = factory
        if inspect.isawaitable(value):
            value = await value
        is_class = False
    if (
        inspect.iscoroutinefunction(getattr(value, "atransform", None))
        and callable(getattr(value, "build_graph", None))
        and hasattr(getattr(value, "graph", None), "nodes")
        and not callable(getattr(value, "ainvoke", None))
    ):
        return class_runtime.TransformAgent(value)
    if not any(
        callable(getattr(value, key, None))
        for key in ("get_graph", "invoke", "ainvoke")
    ):
        if is_class:
            builder = next(
                (
                    getattr(value, key)
                    for key in ("build_graph", "create_graph", "make_graph")
                    if callable(getattr(value, key, None))
                ),
                None,
            )
            if builder:
                inspect.signature(builder).bind()
                value = builder()
                if inspect.isawaitable(value):
                    value = await value
            else:
                for attr in ("graph", "agent", "runnable", "chain"):
                    candidate = getattr(value, attr, None)
                    if any(
                        callable(getattr(candidate, key, None))
                        for key in ("get_graph", "ainvoke", "invoke", "compile")
                    ):
                        value = candidate
                        break
        if not hasattr(value, "get_graph") and callable(
            getattr(value, "compile", None)
        ):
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


def annotated_model(value, direction):
    """Only materialize explicitly declared Pydantic inputs. Graph schemas describe wire data."""
    method = getattr(value, "ainvoke", None) or getattr(value, "invoke", None)
    if type(value).__name__ == "RunnableLambda":
        method = getattr(value, "afunc", None) or getattr(value, "func", None)
    try:
        signature = inspect.signature(method)
        if direction == "input":
            annotation = next(iter(signature.parameters.values())).annotation
        else:
            annotation = signature.return_annotation
        if isinstance(annotation, str):
            # Never eval a postponed annotation.
            annotation = getattr(method, "__globals__", {}).get(annotation.strip("\"'"))
        if inspect.isclass(annotation) and any(
            t.__name__ == "BaseModel" and t.__module__.startswith("pydantic.")
            for t in annotation.__mro__
        ):
            return annotation
    except (TypeError, ValueError, StopIteration, AttributeError):
        pass
    return None


def typed_payload(value, payload):
    model = annotated_model(value, "input")
    if model is None:
        return payload
    validate = getattr(model, "model_validate", None) or model.parse_obj
    try:
        return validate(payload)
    except ValueError as exc:
        # Pydantic's default message may repeat the entire input.
        errors = exc.errors() if hasattr(exc, "errors") else []
        details = [
            ".".join(map(str, e.get("loc", ()))) + " · " + e.get("type", "invalid")
            for e in errors[:8]
        ]
        raise ValueError(
            f"{model.__name__} input validation failed. " + ", ".join(details)
        ) from None


def schema(data, direction):
    try:
        getter = getattr(data, f"get_{direction}_jsonschema", None)
        if callable(getter):
            full = getter()
        else:
            getter = getattr(data, f"get_{direction}_schema", None)
            model = getter() if callable(getter) else annotated_model(data, direction)
            if model is None:
                return None
            full = (getattr(model, "model_json_schema", None) or model.schema)()
        if isinstance(full, dict):
            return clean(input_schema.inline_refs(full), budget=[24000])
    except Exception:
        return None


def runtime_node(node, node_id):
    data = obs.field(node, "data")
    type_name = type(data).__name__
    name = str(obs.field(node, "name", "label") or node_id)
    kind = "function"
    row = {"id": node_id, "name": name}
    if node_id in ("__start__", "__end__"):
        kind = "input" if node_id == "__start__" else "output"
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
            model = obs.field(data, "model_name", "model", "deployment_name")
            if isinstance(model, str):
                row["model"] = redact(model[:160])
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


def parameters(method):
    try:
        return inspect.signature(method).parameters
    except (TypeError, ValueError):
        return {}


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
    if request.get("target"):
        graph["target"] = request["target"]
    getter = getattr(value, "get_graph", None)
    if getter:
        params = parameters(getter)
        kwargs = {"xray": True} if "xray" in params else {}
        if "config" in params:
            kwargs["config"] = request.get("config") or None
        try:
            raw = getter(**kwargs)
        except (TypeError, NotImplementedError):
            if not kwargs:
                raise
            raw = getter()
        nodes = obs.field(raw, "nodes")
        edges = obs.field(raw, "edges")
        if nodes is None or edges is None:
            raise TypeError("Graph does not expose nodes and edges.")
        entries = list(nodes.items() if hasattr(nodes, "items") else enumerate(nodes))
        items = [
            (obs.field(n, "id") if obs.field(n, "id") is not None else k, n)
            for k, n in entries
        ]
        graph["kind"] = (
            "LangGraph" if any(k == "__start__" for k, n in items) else "LangChain"
        )
        mapping = {}
        for i, (ident, node) in enumerate(items):
            node_id = str(ident)
            # LCEL creates fresh UUIDs on every get_graph() call.
            if graph["kind"] == "LangChain" and re.fullmatch(
                r"[a-fA-F0-9]{32}", node_id
            ):
                node_id = f"runnable_{i}"
            mapping[ident] = node_id
            graph["nodes"].append(runtime_node(node, node_id))
        for edge in edges:
            source = obs.field(edge, "source", "from")
            dest = obs.field(edge, "target", "to")
            label = obs.field(edge, "data", "label")
            if source is None and isinstance(edge, (list, tuple)) and len(edge) >= 2:
                source, dest = edge[:2]
            if source not in mapping or dest not in mapping:
                continue
            graph["edges"].append(
                {
                    "from": mapping[source],
                    "to": mapping[dest],
                    "conditional": bool(obs.field(edge, "conditional")),
                    "label": str(label)[:200] if label is not None else "",
                }
            )
    else:
        graph["sourceFallback"] = True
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


def callback(emit, graph, nested=False):
    try:
        from langchain_core.callbacks import BaseCallbackHandler
    except ImportError:
        from langchain.callbacks.base import BaseCallbackHandler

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
            if nested:
                # The SDK already supplies task boundaries. Only add the inner
                # LangChain models, tools and retrievers that it doesn't report.
                if kind not in ("model", "tool", "retriever"):
                    return
                current = class_runtime.ACTIVE_NODE.get()
                if current:
                    node, parent = current
            # X-ray subgraphs prefix inner node IDs with their outer graph path.
            namespace = meta.get("langgraph_checkpoint_ns") or ""
            if node and "|" in namespace:
                path = [segment.split(":", 1)[0] for segment in namespace.split("|")]
                qualified = ":".join(path)
                if qualified in node_ids:
                    node = qualified
                elif meta.get("lc_agent_name"):
                    # Nested task agents can share a node name with their caller.
                    node = str(meta["lc_agent_name"]) + ":" + str(node)
            tags = kw.get("tags") or []
            if not parent and kind == "chain":
                kind = "root"
            elif kind == "chain" and (
                any(str(tag).startswith("graph:step:") for tag in tags)
                or (not tags and node and node == name and "langgraph_step" in meta)
            ):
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
                at = time.perf_counter()
                model = meta.get("ls_model_name")
                if kind == "model" and not model:
                    params = kw.get("invocation_params") or {}
                    model = obs.field(params, "model_name", "model", "deployment_name")
                query = (
                    obs.query_text(inputs, clean)
                    if kind in ("retriever", "node", "tool", "chain")
                    else ""
                )
                context = None
                if kind == "model" and isinstance(inputs, (list, tuple)):
                    messages = (
                        inputs[0]
                        if inputs and isinstance(inputs[0], (list, tuple))
                        else inputs
                    )
                    sizes = [
                        len(c)
                        for item in messages
                        if isinstance(
                            (
                                c := item
                                if isinstance(item, str)
                                else obs.field(item, "content")
                            ),
                            str,
                        )
                    ]
                    context = dict(
                        messages=len(messages),
                        chars=sum(sizes),
                        partial=len(sizes) < len(messages),
                    )
                self.starts[run] = (at, kind, str(name), query, node)
                emit(
                    dict(
                        type="start",
                        id=run,
                        parent=parent,
                        node=node,
                        kind=kind,
                        name=redact(str(name)[:200]),
                        context=context,
                        agent=redact(
                            str(
                                meta.get("lc_agent_name")
                                or meta.get("ls_agent_name")
                                or ""
                            )
                        )[:120],
                        step=meta.get("langgraph_step"),
                        model=redact(model[:180]) if isinstance(model, str) else None,
                        provider=redact(str(meta["ls_provider"])[:80])
                        if meta.get("ls_provider")
                        else None,
                        memory=obs.memory(),
                        at=round((at - self.start) * 1000, 2),
                        input=clean(inputs),
                    )
                )

        def finish(self, output=None, error=None, **kw):
            run = str(kw["run_id"])
            with self.lock:
                info = self.starts.pop(run, None)
                if info is None:
                    return
                start, kind, name, query, node = info
                event = dict(
                    type="finish",
                    id=run,
                    duration=round((time.perf_counter() - start) * 1000, 2),
                    endMemory=obs.memory(),
                )
                control = (
                    type(error).__name__
                    if type(error).__module__.startswith("langgraph.")
                    else None
                )
                if control in ("ParentCommand", "GraphInterrupt", "NodeInterrupt"):
                    event["control"] = control
                    event["output"] = clean(error.args[0] if error.args else None)
                elif error is not None:
                    event["error"] = redact(f"{type(error).__name__}: {error}"[:3000])
                    event["fault"] = obs.fault(error)
                else:
                    event["output"] = clean(output)
                    if kind == "model":
                        generations = obs.field(output, "generations")
                        first = (
                            generations[0][0]
                            if generations and generations[0]
                            else None
                        )
                        message = obs.field(first, "message")
                        metadata = obs.field(message, "response_metadata") or {}
                        llm_output = obs.field(output, "llm_output") or {}
                        reported = obs.field(
                            metadata, "model_name", "model", "deployment_name"
                        ) or obs.field(llm_output, "model_name", "model")
                        if isinstance(reported, str):
                            event["model"] = redact(reported[:180])
                        tokens = (
                            obs.field(message, "usage_metadata")
                            or obs.field(llm_output, "token_usage", "usage")
                            or obs.field(metadata, "token_usage", "usage")
                        )
                        if isinstance(tokens, dict):
                            event["tokens"] = {
                                k: v
                                for k, v in tokens.items()
                                if k
                                in (
                                    "input_tokens",
                                    "output_tokens",
                                    "total_tokens",
                                    "prompt_tokens",
                                    "completion_tokens",
                                )
                                and obs.number(v)
                            }
                    if kind in ("retriever", "node", "chain", "tool"):
                        try:
                            docs = obs.describe_documents(
                                output, kind, name, query, clean
                            )
                            if docs:
                                event["documents"] = docs
                        except Exception:
                            event["documentWarning"] = "Unsupported document shape"
                emit(event)

        def on_custom_event(self, name, data, *, run_id, metadata=None, **kw):
            if not isinstance(data, dict):
                return
            node = (metadata or {}).get("langgraph_node")
            if name == "agent_graph.documents":
                stage = data.get("stage")
                if stage not in ("chunks", "retrieval", "rerank"):
                    return
                batch = obs.describe_documents(
                    data, "custom", "", obs.query_text(data, clean), clean, stage
                )
                if batch:
                    emit(
                        dict(
                            type="documents", id=str(run_id), node=node, documents=batch
                        )
                    )
            if name == "agent_graph.connection" and data.get("status") in (
                "opened",
                "failed",
                "closed",
            ):
                driver = data.get("driver")
                if isinstance(driver, str) and re.fullmatch(
                    r"[a-zA-Z0-9 ._-]{1,60}", driver
                ):
                    emit(
                        dict(
                            type="connection",
                            driver=driver,
                            status=data["status"],
                            node=node,
                        )
                    )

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


async def execute(request, emit, reader=None):
    with ExitStack() as stack:
        return await execute_target(request, emit, reader, stack)


async def execute_target(request, emit, reader, stack):
    if request["action"] != "debug":
        obs.sqlite_observer(emit)
    env = request.get("envNames") or []
    try:
        value = await target(request, stack)
    finally:
        if env:
            emit(dict(type="environment", present=obs.environment_status(env)))
    graph = None
    method = getattr(value, "ainvoke", None) or getattr(value, "invoke", None)
    params = parameters(method)
    accepts_config = (
        not params
        or "config" in params
        or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    )
    try:
        graph = describe(value, request)
        graph["versions"] = obs.versions()
        graph["capabilities"] = dict(
            graph=callable(getattr(value, "get_graph", None)),
            config=accepts_config,
            asyncInvoke=callable(getattr(value, "ainvoke", None)),
        )
        emit({"type": "graph", "graph": safe_strings(graph)})
    except Exception as exc:
        if request["action"] == "load":
            raise
        emit(dict(type="warning", message=redact(f"Graph unavailable: {exc}")))
    if request["action"] == "load":
        return
    config = dict(request.get("config") or {})
    if "callbacks" in config:
        raise ValueError("The callbacks field is reserved for the trace recorder.")
    if not callable(method):
        raise TypeError(
            "This target exposes a graph but has no callable invoke or ainvoke."
        )
    if not accepts_config and config:
        raise TypeError("This target does not accept a runnable config.")
    profile = None
    handler = None
    if request["action"] in ("run", "debug"):
        adapted = isinstance(
            value, (class_runtime.TransformAgent, class_runtime.PackageAgent)
        )
        if adapted:
            value.visits = class_runtime.Visits(emit, clean, MAX_VISITS)
        if not accepts_config:
            # Some SDKs invoke a LangChain model without accepting RunnableConfig.
            # Register only in this worker's execution context, if supported.
            try:
                from contextvars import ContextVar
                from langchain_core.tracers.context import register_configure_hook

                hook = ContextVar("traceotter_callbacks", default=None)
                handler = callback(
                    emit, graph or {"nodes": [], "kind": ""}, nested=True
                )
                register_configure_hook(hook, True)
                stack.callback(hook.reset, hook.set(handler))
            except (ImportError, AttributeError, TypeError, ValueError):
                handler = None
            if not adapted:
                emit(
                    dict(
                        type="warning",
                        message="No config parameter. Trace coverage depends on available model callbacks.",
                    )
                )
        else:
            try:
                handler = callback(emit, graph or {"nodes": [], "kind": ""})
                config["callbacks"] = [handler]
            except ImportError:
                emit(
                    dict(
                        type="warning",
                        message="Callback API unavailable. Showing final output and process metrics.",
                    )
                )
        if request["action"] == "run":
            profile = obs.Profile(emit, request.get("profile") is True)
            profile.begin()
    start = time.perf_counter()
    if handler:
        handler.start = start
    try:
        submitted = clean(request["input"])
        payload = typed_payload(value, request["input"])
        if reader:
            settings = config.setdefault("configurable", {})
            settings.setdefault("thread_id", "traceotter-" + str(uuid.uuid4()))
        while True:
            # One invocation per explicit user action, including each approved resume.
            result = method(payload, **({"config": config} if accepts_config else {}))
            if inspect.isawaitable(result):
                result = await result
            pending = obs.field(result, "__interrupt__", "interrupts")
            if not pending or not reader:
                break
            from langgraph.types import Command

            emit(dict(type="interrupt", pending=clean(pending)))
            line = reader.readline()
            if not line:
                raise RuntimeError("Resume input closed.")
            payload = Command(resume=json.loads(line)["resume"])
    finally:
        elapsed = (time.perf_counter() - start) * 1000
        if profile:
            try:
                profile.finish()
            except Exception:
                emit(
                    dict(
                        type="warning",
                        message="Allocation details unavailable for this interpreter.",
                    )
                )
    emit(
        dict(
            type="result",
            output=clean(result),
            submitted=submitted,
            paused=bool(pending),
            duration=round(elapsed, 2),
        )
    )


def main():
    reader = stream = None
    interactive = sys.argv[1:] == ["--interactive"]
    debug = len(sys.argv) > 1 and not interactive
    if debug:
        file = Path(sys.argv[1])
        try:
            request = json.loads(file.read_text("utf8"))
        finally:
            file.unlink(missing_ok=True)

        if request.get("streamEvents"):
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
            fd = os.open(file.with_name("events.jsonl"), flags, 0o600)
            stream = os.fdopen(fd, "w", encoding="ascii")
        lock = threading.Lock()
        size = 0

        def emit(event):
            nonlocal size
            if stream:
                with lock:
                    line = json.dumps(event, ensure_ascii=True, allow_nan=False) + "\n"
                    size += len(line)
                    if size <= 24 * 1024 * 1024 or event["type"] == "result":
                        stream.write(line)
                        stream.flush()
                    elif size - len(line) <= 24 * 1024 * 1024:
                        stream.write(
                            '{"type":"warning","message":"Debug trace exceeded 24 MB. Further calls are hidden."}\n'
                        )
                        stream.flush()
            if event["type"] == "result":
                print(json.dumps(event["output"], ensure_ascii=False, indent=2))
    else:
        if interactive:
            reader = sys.stdin
            request = json.loads(reader.readline())
            sys.stdin = io.StringIO()
        else:
            request = json.load(sys.stdin)
        # Keep user prints and native libraries off the JSON-lines protocol.
        stream = os.fdopen(os.dup(1), "w", encoding="utf-8")
        os.dup2(2, 1)

        stream_lock = threading.Lock()

        def emit(event):
            line = json.dumps(event, ensure_ascii=True, allow_nan=False)
            with stream_lock:
                print(line, file=stream, flush=True)

    sys.argv = [request["path"]]
    try:
        asyncio.run(execute(request, emit, reader))
    except BaseException as exc:
        if debug:
            raise
        emit(
            dict(
                type="error",
                message=redact(f"{type(exc).__name__}: {exc}"[:3000]),
                fault=obs.fault(exc),
                traceback=redact(
                    "\n".join(
                        f"{frame.filename}:{frame.lineno} in {frame.name}"
                        for frame in traceback.extract_tb(exc.__traceback__)
                    )[-8000:]
                ),
            )
        )
        sys.exit(1)
    finally:
        if debug and stream:
            stream.close()


if __name__ == "__main__":
    main()
