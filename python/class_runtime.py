"""Adapters for explicit runs of class-based graphs. Never loaded by the source reader."""

from __future__ import annotations

from contextvars import ContextVar
import dataclasses
import functools
import inspect
import importlib
import sys
from pathlib import Path
import time
import uuid


ACTIVE_NODE = ContextVar("traceotter_active_node", default=None)


class Visits:
    """Map SDK task boundaries to the same event stream as LangChain callbacks."""

    def __init__(self, emit, clean, limit):
        self.emit, self.clean, self.limit = emit, clean, limit
        self.pending = {}
        self.count = 0
        self.started = time.perf_counter()

    def begin(self, name, payload, agent=""):
        self.count += 1
        if self.count > self.limit:
            if self.count == self.limit + 1:
                self.emit(
                    dict(
                        type="warning",
                        message=f"Showing only the first {self.limit} calls.",
                    )
                )
            return None
        now = time.perf_counter()
        ident = str(uuid.uuid4())
        self.pending[ident] = now
        self.emit(
            dict(
                type="start",
                id=ident,
                name=self.clean(name),
                kind="node",
                node=self.clean(name),
                agent=self.clean(agent),
                parent="",
                step=self.count,
                at=(now - self.started) * 1000,
                input=self.clean(payload),
            )
        )
        return ident

    def end(self, ident, result, error=None):
        if ident not in self.pending:
            return
        event = dict(
            type="finish",
            id=ident,
            duration=(time.perf_counter() - self.pending.pop(ident)) * 1000,
        )
        if error is not None:
            event["error"] = self.clean(str(error))
        else:
            event["output"] = self.clean(result)
        self.emit(event)


def wrap_handler(handler, name, visits):
    """Preserve whether the SDK dispatches a node inline or on its worker thread."""
    if inspect.iscoroutinefunction(handler):

        @functools.wraps(handler)
        async def handler_async(state):
            key = visits.begin(name, state)
            token = ACTIVE_NODE.set((name, key))
            try:
                output = await handler(state)
            except Exception as exc:
                visits.end(key, None, exc)
                raise
            finally:
                ACTIVE_NODE.reset(token)
            visits.end(key, output if output is not None else state)
            return output

        return handler_async

    @functools.wraps(handler)
    def handler_sync(state):
        key = visits.begin(name, state)
        token = ACTIVE_NODE.set((name, key))
        try:
            output = handler(state)
        except Exception as exc:
            visits.end(key, None, exc)
            raise
        finally:
            ACTIVE_NODE.reset(token)
        visits.end(key, output if output is not None else state)
        return output

    return handler_sync


class TransformAgent:
    def __init__(self, agent):
        self.agent = agent
        self.visits = None

    async def ainvoke(self, payload):
        # Use the agent's public transform so input/output conversion still happens.
        # Only the fresh worker's graph is instrumented. Restore handlers even on failure.
        if self.visits is None:
            return await self.agent.atransform(payload)
        nodes = getattr(self.agent.graph, "nodes", None)
        original = {}
        try:
            if isinstance(nodes, dict):
                for name, node in list(nodes.items()):
                    if dataclasses.is_dataclass(node) and callable(
                        getattr(node, "handler", None)
                    ):
                        original[name] = node
                        nodes[name] = dataclasses.replace(
                            node, handler=wrap_handler(node.handler, name, self.visits)
                        )
            if not original:
                self.visits.emit(
                    dict(
                        type="warning",
                        message="Node handlers unavailable. Showing the final output and worker measurements.",
                    )
                )
            return await self.agent.atransform(payload)
        finally:
            if original:
                nodes.update(original)


class TaskEvents:
    """Subscribe only to task boundaries. Ignore raw prompts and unrelated host events."""

    def __init__(self, visits, runtime):
        self.visits = visits
        self.runtime = runtime
        self.tasks = {}

    def append(self, kind, *, run_id, agent, data):
        if kind != "graph.tasks" or not isinstance(data, dict):
            return
        task = data.get("value")
        if not isinstance(task, dict) or not task.get("id"):
            return
        key = (run_id, task["id"])
        if "result" in task or "error" in task:
            self.visits.end(
                self.tasks.pop(key, None), task.get("result"), task.get("error")
            )
        elif key not in self.tasks:
            name = task.get("name") or "run"
            if agent != "agent":
                bound = getattr(self.runtime, "agents", {}).get(agent)
                name = type(bound).__name__ if bound else agent
            self.tasks[key] = self.visits.begin(name, task.get("input"), agent)


class PackageAgent:
    def __init__(self, request, stack):
        self.provider = request.get("provider", "")
        if not self.provider.isidentifier() or self.provider.startswith("__"):
            raise ValueError("Invalid local package provider.")
        try:
            Project = importlib.import_module(self.provider + "_build.project").Project
        except (ImportError, AttributeError) as exc:
            raise ImportError(
                "Select the environment with the project's build and runtime SDKs."
            ) from exc
        project = Project.read(Path(request["path"]).parent)
        if project.class_name != request["symbol"]:
            raise ValueError(
                "Select the package's declared agent class or a module-level runnable."
            )
        self.cls = stack.enter_context(project.source())
        self.visits = None

    def get_input_jsonschema(self):
        return self.cls.input_model.model_json_schema()

    def get_output_jsonschema(self):
        return self.cls.output_model.model_json_schema()

    async def ainvoke(self, payload):
        local_runtime = importlib.import_module(self.provider + ".folder").local_runtime
        runtime = local_runtime(self.cls)
        async with runtime:
            token = None
            if self.visits:
                # Only use a tracing context exposed by the loaded runtime itself.
                root = type(runtime).__module__.split(".")[0]
                tracing = sys.modules.get(root + ".tracing")
                current_trace = getattr(tracing, "current_trace", None)
                if isinstance(current_trace, ContextVar):
                    token = current_trace.set(TaskEvents(self.visits, runtime))
                else:
                    self.visits.emit(
                        dict(
                            type="warning",
                            message="SDK task events unavailable. Showing the final output.",
                        )
                    )
            try:
                result = await runtime.invoke("agent", payload)
                return runtime.require_output(result)
            finally:
                if token is not None:
                    current_trace.reset(token)
