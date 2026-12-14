"""Regression cases for source-only discovery, nested imports and class execution."""

from pathlib import Path
import tempfile
import textwrap
import unittest

from python.preview import preview
from python.project_index import index
from test.test_runtime import run
from test.test_preview import analyze


class PackageTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def file(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(content))
        return path

    def request(self, path, **extra):
        return dict(
            path=str(path), root=str(self.root), source=path.read_text(), **extra
        )

    def test_graph_class_and_streaming_wrapper(self):
        result = analyze("""
            from demo_sdk import BaseGraphAgent as Base
            class Frame:
                text: str
                count: int
            class Pipeline(Base[Frame]):
                def build_graph(self):
                    g = self.new_graph()
                    g.add_node('measure', self.measure)
                    g.set_entry_point('measure')
                    g.set_finish_point('measure')
                    return Wrapped(g.compile())
                async def measure(self, state: Frame):
                    state.count = len(state.text)
                    self.client.send()
                    return state
        """)
        (graph,) = result["graphs"]
        self.assertEqual(graph["symbol"], "Pipeline")
        self.assertTrue(graph["factory"])
        self.assertNotIn("requiresArgs", graph)
        self.assertEqual(
            [n["id"] for n in graph["nodes"]], ["__start__", "measure", "__end__"]
        )
        node = graph["nodes"][1]
        self.assertEqual(node["reads"], ["text"])
        self.assertEqual(node["writes"], ["count"])
        self.assertIn("self.client.send", node["calls"])
        self.assertEqual([f["name"] for f in graph["fields"]], ["text", "count"])
        self.assertEqual(graph["issues"], [])

    def test_typed_agent_and_chain_without_sdk(self):
        result = analyze("""
            from demo_sdk import GraphAgent, chain
            class Input:
                text: str
            class Result:
                count: int
            class Words(GraphAgent[Input,Result]):
                example_input = {"text":"two words"}
                def graph(self, request: Input) -> Result:
                    return Result(count=len(request.text.split()))
            class Combined(GraphAgent[Input,Result]):
                graph = chain(First, Words)
                example_input = {"token": "private"}
        """)
        first, composed = result["graphs"]
        self.assertNotIn("provider", first)
        self.assertEqual(first["sample"], {"text": "two words"})
        self.assertEqual(first["nodes"][1]["writes"], ["count"])
        self.assertEqual(first["inputs"]["required"], ["text"])
        self.assertIsNone(composed["sample"])
        self.assertEqual(
            [n["id"] for n in composed["nodes"]],
            ["__start__", "First", "Words", "__end__"],
        )

    def test_sdk_source_loader_needs_matching_manifest_and_base(self):
        entry = self.file(
            "tool/agent.py",
            """
            from demo_sdk import GraphAgent
            class Words(GraphAgent[dict, dict]):
                def graph(self, request: dict) -> dict:
                    return {"count": 1}
        """,
        )
        for sdk in ("different", "demo_sdk"):
            self.file(
                "tool/pyproject.toml", f'[build-system]\nbuild-backend = "{sdk}_build"'
            )
            (graph,) = preview(self.request(entry))["graphs"]
            self.assertEqual(
                graph.get("provider"), "demo_sdk" if sdk == "demo_sdk" else None
            )

    def test_method_branch_and_inherited_contract(self):
        (graph,) = analyze("""
            from langgraph.graph import StateGraph, START, END
            from typing import Literal
            class Base:
                enabled: bool
            class State(Base):
                done: bool
            class Steps:
                @staticmethod
                def next(state: State) -> Literal["yes", "no"]:
                    return "yes" if state.enabled else "no"
                def build_graph(self):
                    graph = StateGraph(State)
                    graph.add_node("check", self.next)
                    graph.add_node("yes", self.ok)
                    graph.add_node("no", self.fail)
                    graph.add_edge(START,"check")
                    graph.add_conditional_edges("check", self.next)
                    graph.add_edge("yes",END)
                    graph.add_edge("no",END)
                    return graph
        """)["graphs"]
        self.assertEqual(len(graph["fields"]), 2)
        self.assertEqual(
            [e["to"] for e in graph["edges"] if e["conditional"]], ["yes", "no"]
        )
        self.assertFalse(graph["issues"])

    def test_reexports_and_fresh_class_instance(self):
        self.file("src/tickets/__init__.py", "from .agent import Service")
        self.file("src/tickets/steps/__init__.py", "from .words import run_step")
        self.file(
            "src/tickets/steps/words.py",
            "def run_step(state): return {'text': state['text'].upper()}",
        )
        module = self.file(
            "src/tickets/agent.py",
            """
            from .steps import run_step
            from typing import TypedDict
            from langgraph.graph import StateGraph, START, END
            class State(TypedDict):
                text: str
            class Service:
                def build_graph(self):
                    g=StateGraph(State)
                    g.add_node("work", run_step)
                    g.add_edge(START,"work")
                    g.add_edge("work",END)
                    return g
        """,
        )
        result = preview(self.request(module))
        self.assertTrue(
            result["graphs"][0]["nodes"][1]["file"].endswith("steps/words.py")
        )
        events = run(module, symbol="Service", factory=True, data={"text": "hello"})
        self.assertEqual(events[-1]["output"], {"text": "HELLO"})

    def test_hosted_app_never_imports_and_tracks_relative_sources(self):
        self.file(
            "apps/service/src/desk/logic.py", "async def lookup(ctx): return ctx.query"
        )
        self.file(
            "apps/service/src/desk/api/agent.py",
            """
            from ..logic import lookup
            class MyAgent(HostedAgent):
                def __init__(self, client): self.client = client
                async def execute(self, ctx: Request) -> Reply:
                    if ctx.query:
                        return await lookup(ctx)
                    return self.fallback(ctx)
                def fallback(self, ctx):
                    return "unknown"
        """,
        )
        file = self.file(
            "apps/service/src/desk/app.py",
            """
            from desk.api.agent import MyAgent
            raise RuntimeError("no imports allowed")
            agent=MyAgent(client)
        """,
        )
        result = preview(self.request(file))
        (graph,) = result["graphs"]
        self.assertEqual(graph["entry"], "agent.execute")
        self.assertTrue(graph["sourceOnly"])
        self.assertTrue(any(f.endswith("logic.py") for f in result["watched"]))
        self.assertTrue(
            next(e for e in graph["edges"] if e["to"] == "lookup")["conditional"]
        )
        self.assertTrue(graph["edges"][0]["file"].endswith("api/agent.py"))

    def test_project_index_maps_distribution_names_and_pipeline_users(self):
        conf = self.file(
            "packages/clean/pyproject.toml",
            '[project.entry-points."python_agents.v1"]\n"clean" = "packaged_clean.agent:Clean"',
        )
        stage = self.file(
            "packages/clean/agent.py",
            "class Clean(GraphAgent):\n    def graph(self, value): return value",
        )
        caller = self.file("packages/main/agent.py", "from packaged_clean import Clean")
        pipeline = self.file(
            "pipelines/steps.yaml", "steps:\n  - name: first\n    agent: clean"
        )
        data = index(
            self.request(
                stage,
                paths=[
                    str(p.relative_to(self.root))
                    for p in (conf, stage, caller, pipeline)
                ],
            )
        )
        self.assertEqual(
            data["links"], [(0, 1, "entry"), (2, 1, "import"), (3, 1, "pipeline")]
        )
        self.assertEqual(data["files"][1]["targets"], [("Clean", 0)])

    def test_two_factories_are_individually_addressable(self):
        graph, other = analyze("""
            class Builders:
                def __init__(self, dependency): pass
                @staticmethod
                def primary():
                    return StateGraph(State).add_node("a", worker).set_entry_point("a").compile()
                @classmethod
                async def fallback(cls):
                    return StateGraph(State).add_node("b", worker).set_entry_point("b").compile()
        """)["graphs"]
        self.assertEqual(graph["target"], "Builders.primary()")
        self.assertEqual(other["target"], "Builders.fallback()")
        self.assertFalse(graph["requiresArgs"])
