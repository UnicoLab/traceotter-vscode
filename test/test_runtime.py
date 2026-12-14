import json
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

from python.runtime import clean

ROOT = Path(__file__).resolve().parents[1]


def run(
    file,
    *,
    action="run",
    symbol="agent",
    factory=False,
    data=None,
    config=None,
    success=True,
):
    request = dict(
        path=str(file),
        symbol=symbol,
        factory=factory,
        input=data if data is not None else {},
        config=config or {},
        action=action,
    )
    result = subprocess.run(
        [sys.executable, "-B", str(ROOT / "python" / "runtime.py")],
        input=json.dumps(request),
        text=True,
        capture_output=True,
        timeout=20,
        cwd=file.parent,
    )
    records = [json.loads(line) for line in result.stdout.splitlines()]
    if success != (result.returncode == 0):
        raise AssertionError(str(records[-1:]) + result.stderr)
    return records


class RuntimeTests(unittest.TestCase):
    def test_load_without_invocation(self):
        events = run(ROOT / "examples" / "support.py", action="load")
        self.assertEqual(len(events), 1)
        graph = events[0]["graph"]
        self.assertTrue(graph["runtime"])
        self.assertIn("question", graph["inputs"]["properties"])
        self.assertTrue(any(e["label"] == "retry" for e in graph["edges"]))

    def test_repeated_visits_and_conditional_route(self):
        events = run(ROOT / "examples" / "support.py")
        visits = [e for e in events if e.get("kind") == "node"]
        self.assertEqual(
            [v["node"] for v in visits],
            [
                "classify",
                "lookup_policy",
                "draft_reply",
                "review",
                "draft_reply",
                "review",
            ],
        )
        self.assertEqual(visits[4]["input"]["attempts"], 1)
        self.assertEqual(events[-1]["output"]["attempts"], 2)
        self.assertTrue(events[-1]["output"]["approved"])
        self.assertEqual(
            {e["id"] for e in events if e["type"] == "start"},
            {e["id"] for e in events if e["type"] == "finish"},
        )

    def test_other_route(self):
        events = run(ROOT / "examples" / "support.py", data={"question": "Help!"})
        self.assertEqual(
            [e["node"] for e in events if e.get("kind") == "node"],
            ["classify", "handoff"],
        )
        self.assertFalse(any(e.get("kind") == "model" for e in events))

    def test_tool_call_and_messages(self):
        events = run(
            ROOT / "examples" / "tool_agent.py",
            data={"messages": [{"role": "user", "content": "Track"}]},
        )
        (tool,) = [e for e in events if e.get("kind") == "tool"]
        self.assertEqual(tool["node"], "tools")
        self.assertEqual(tool["name"], "order_status")
        model1, model2 = [e for e in events if e.get("kind") == "model"]
        self.assertEqual(model1["input"][0][0]["type"], "system")
        self.assertEqual(model2["input"][0][-1]["content"], "Order A17 has shipped.")
        self.assertIn("shipped", events[-1]["output"]["messages"][-1]["content"])

    def test_chain_and_messages(self):
        events = run(
            ROOT / "examples" / "chain.py", symbol="chain", data={"city": "Lyon"}
        )
        ids = {n["id"] for n in events[0]["graph"]["nodes"]}
        calls = [e for e in events if e.get("kind") in ("prompt", "model", "parser")]
        self.assertEqual(len(calls), 3)
        self.assertTrue(all(c["node"] in ids for c in calls))
        self.assertIn("Lyon", calls[1]["input"][0][1]["content"])

    def test_package_async_factory_config_and_user_stdout(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d) / "local_package"
            folder.mkdir()
            (folder / "__init__.py").touch()
            (folder / "constant.py").write_text("value=42")
            file = folder / "main.py"
            file.write_text(
                textwrap.dedent("""
                from .constant import value
                from langchain_core.runnables import RunnableLambda
                import os
                os.write(1,b"native noise")
                print("user output")
                async def build():
                    def fn(data,config):
                        return data+value+config['configurable']['offset']
                    return RunnableLambda(fn)
            """)
            )
            events = run(
                file,
                symbol="build",
                factory=True,
                data=1,
                config={"configurable": {"offset": 5}},
            )
            self.assertEqual(events[-1]["output"], 48)
            events = run(file, symbol="absent", success=False)
            self.assertIn("absent", events[-1]["message"])

    def test_errors_are_linked_to_calls(self):
        events = run(
            ROOT / "examples" / "chain.py",
            symbol="chain",
            data={"wrong": 1},
            success=False,
        )
        self.assertTrue(any(e["type"] == "finish" and "error" in e for e in events))
        self.assertEqual(events[-1]["type"], "error")
        self.assertIn("city", events[-1]["message"])

    def test_bounded_masking(self):
        obj = {
            "api_key": "sensitive",
            "content": "x" * 18000,
            "details": {"access_token": "sensitive", "total_tokens": 55},
        }
        obj["cycle"] = obj
        safe = clean(obj)
        self.assertNotIn("sensitive", json.dumps(safe))
        self.assertLess(len(safe["content"]), 13000)
        self.assertEqual(safe["details"]["total_tokens"], 55)

    def test_expanded_subgraph_visit_ids_and_sources(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "parent.py"
            file.write_text(
                textwrap.dedent("""
                from langgraph.graph import START,END,StateGraph
                from typing_extensions import TypedDict
                class State(TypedDict):
                    count:int
                def inc(s):
                    return {"count":s["count"]+1}
                child=(StateGraph(State).add_node("a",inc).add_node("b",inc)
                    .add_edge(START,"a").add_edge("a","b").add_edge("b",END).compile())
                agent=(StateGraph(State).add_node("inner",child)
                    .add_edge(START,"inner").add_edge("inner",END).compile())
            """)
            )
            events = run(file, data={"count": 1})
            nodes = events[0]["graph"]["nodes"]
            ids = {n["id"] for n in nodes if n.get("line") is not None}
            self.assertEqual(ids, {"inner:a", "inner:b"})
            self.assertTrue(ids.issubset({e.get("node") for e in events}))
            self.assertEqual(events[-1]["output"]["count"], 3)
