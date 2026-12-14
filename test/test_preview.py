from pathlib import Path
from tempfile import TemporaryDirectory
import textwrap
import unittest

from python.preview import preview


ROOT = Path(__file__).resolve().parents[1]


def analyze(source):
    return preview(
        dict(path=str(ROOT / "test" / "sample.py"), source=textwrap.dedent(source))
    )


class SourceTests(unittest.TestCase):
    def test_examples(self):
        for name, count in [("support", 7), ("tool_agent", 4), ("chain", 5)]:
            with self.subTest(name=name):
                graphs = analyze((ROOT / "examples" / f"{name}.py").read_text())[
                    "graphs"
                ]
                self.assertEqual(len(graphs), 1)
                graph = graphs[0]
                self.assertEqual(len(graph["nodes"]), count)
                self.assertEqual(graph["issues"], [])
                self.assertTrue(any(n.get("prompts") for n in graph["nodes"]))

    def test_syntax_error(self):
        self.assertIn("Line 2", analyze("\nx = (")["error"])

    def test_factory_aliases_and_cycle(self):
        (graph,) = analyze("""
            from langgraph.graph import StateGraph as Builder, START as IN, END as OUT
            from typing import Literal
            def handle(state):
                return {"number": state.get("number",0)+1}
            def route(state) -> Literal["again", "__end__"]:
                return "again" if state["number"] < 3 else "__end__"
            def build():
                b=Builder(dict)
                b.add_node("again",handle)
                b.add_edge(IN,"again")
                b.add_conditional_edges("again",route)
                return b.compile()
        """)["graphs"]
        self.assertTrue(graph["factory"])
        self.assertEqual(graph["name"], "build")
        self.assertEqual(graph["issues"], [])
        self.assertEqual(
            [e["to"] for e in graph["edges"]], ["again", "again", "__end__"]
        )
        self.assertEqual(graph["nodes"][1]["reads"], ["number"])
        self.assertEqual(graph["nodes"][1]["writes"], ["number"])

    def test_command_and_parallel_join(self):
        (graph,) = analyze("""
            def send(state):
                return Command(goto="collect",update={"text":state["question"]})
            def fetch(state):
                return {"count":0}
            def collect(state):
                return {"result":state.get("text")}
            app=(StateGraph(State).add_node(send).add_node(fetch).add_node(collect)
                .add_edge(START,"send").add_edge(START,"fetch")
                .add_edge(["fetch","send"],"collect").add_edge("collect",END).compile())
        """)["graphs"]
        self.assertEqual(graph["nodes"][1]["writes"], ["text"])
        self.assertTrue(any(e["via"] == "Command" for e in graph["edges"]))
        self.assertEqual(len([e for e in graph["edges"] if e["to"] == "collect"]), 3)

    def test_locals_unsaved_imports_and_no_import_side_effects(self):
        with TemporaryDirectory() as d:
            root = Path(d)
            node = root / "nodes.py"
            node.write_text("raise AssertionError()")
            path = root / "workflow.py"
            source = """
                from .nodes import respond as fn
                from pathlib import Path
                Path(MARKER).touch()
                b=StateGraph(State)
                b.add_node("step",fn)
                b.set_entry_point("step")
                b.set_finish_point("step")
                graph=b.compile()
            """
            marker = root / "never"
            result = preview(
                dict(
                    path=str(path),
                    source=textwrap.dedent(source).replace("MARKER", repr(str(marker))),
                    buffers={
                        str(node): 'def respond(s):\n return {"answer":s["question"]}'
                    },
                )
            )
            self.assertFalse(marker.exists())
            self.assertEqual(result["watched"], [str(node)])
            row = result["graphs"][0]["nodes"][1]
            self.assertEqual(row["file"], str(node))
            self.assertEqual(row["reads"], ["question"])
            self.assertEqual(row["writes"], ["answer"])

    def test_diagnostics_and_independent_graphs(self):
        a, b = analyze("""
            first=StateGraph(dict)
            first.add_node("one",fn)
            first.add_node("one",other)
            first.add_edge(START,"missing")
            second=create_agent(model="dummy",tools=[tool],system_prompt="Hello")
        """)["graphs"]
        self.assertEqual(len(a["issues"]), 2)
        self.assertEqual(b["nodes"][1]["prompts"], [dict(role="system", text="Hello")])
        self.assertEqual(b["nodes"][2]["tools"], ["tool"])
        self.assertEqual(len(b["edges"]), 4)

    def test_pipe_alias_and_parallel(self):
        (chain,) = analyze("""
            prompt=PromptTemplate.from_template("Question: {text}")
            parallel={"a":foo,"b":bar}
            chain=prompt | parallel | parser
        """)["graphs"]
        self.assertEqual(chain["nodes"][1]["reads"], ["text"])
        self.assertEqual([n["name"] for n in chain["nodes"][2:4]], ["a", "b"])
        self.assertEqual(len(chain["edges"]), 6)

    def test_dynamic_route_is_explicit(self):
        (graph,) = analyze("""
            b=StateGraph(State)
            b.add_node("decide",fn)
            b.add_edge(START,"decide")
            b.add_conditional_edges("decide",dynamic_route)
        """)["graphs"]
        self.assertEqual(len(graph["edges"]), 1)
        self.assertIn("Dynamic route", graph["issues"][0]["message"])

    def test_functional_entrypoint_is_not_a_factory(self):
        (graph,) = analyze("""
            from langgraph.func import entrypoint
            @entrypoint()
            def workflow(state):
                return {"answer":state["question"]}
        """)["graphs"]
        self.assertEqual(graph["symbol"], "workflow")
        self.assertFalse(graph["factory"])
        self.assertEqual(graph["nodes"][1]["reads"], ["question"])
