from pathlib import Path
import tempfile
import textwrap
import unittest

from python.input_schema import inline_refs
from python.preview import preview
from test.test_preview import analyze
from test.test_runtime import run, ROOT


class StructuredTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def file(self, name, source):
        file = self.root / name
        file.write_text(textwrap.dedent(source))
        return file

    def test_graph_contracts_do_not_conflate_internal_state_and_wire_fields(self):
        graph = analyze("""
            class Base(TypedDict,total=False):
                locale: str
            class Query(Base):
                filters: list[dict[str, int]]
                verbose: NotRequired[bool]
            class Result(BaseModel):
                text: str
            class State(TypedDict):
                scratch: str
            builder=StateGraph(State,input_schema=Query, output_schema=Result)
            builder.add_node('fetch', fetch)
        """)["graphs"][0]
        self.assertEqual(graph["inputs"]["required"], ["filters"])
        self.assertEqual(
            graph["inputs"]["properties"]["filters"]["items"]["additionalProperties"],
            {"type": "integer"},
        )
        self.assertEqual(graph["outputs"]["required"], ["text"])
        self.assertNotIn("scratch", graph["inputs"]["properties"])

    def test_structured_runnable_and_bounded_schemas(self):
        f = ROOT / "examples/trails.py"
        graph = analyze(f.read_text())["graphs"][0]
        self.assertEqual(graph["inputs"]["title"], "TrailRequest")
        self.assertEqual(
            graph["outputs"]["properties"]["matches"]["items"]["properties"]["dogs"][
                "type"
            ],
            "boolean",
        )
        events = run(
            f, data={"query": "lighthouse", "filters": {"terrain": "coast", "hours": 4}}
        )
        self.assertEqual(events[-1]["output"]["matches"][0]["dogs"], False)
        self.assertEqual(
            events[0]["graph"]["inputs"]["properties"]["filters"]["properties"][
                "hours"
            ]["minimum"],
            1,
        )
        self.assertEqual(
            run(f, data={"query": "abc", "filters": {"terrain": "forest", "hours": 1}})[
                -1
            ]["output"]["best_match"],
            None,
        )
        broken = run(
            f,
            data={
                "filters": {"hours": 42, "terrain": "forest"},
                "query": "xyz hidden input",
            },
            success=False,
        )
        self.assertIn("filters.hours", broken[-1]["message"])
        self.assertNotIn("xyz hidden input", broken[-1]["message"])
        model = {
            "$defs": {
                "Item": {
                    "type": "object",
                    "properties": {"child": {"$ref": "#/$defs/Item"}},
                }
            },
            "$ref": "#/$defs/Item",
        }
        self.assertLess(len(str(inline_refs(model))), 250)
        self.assertEqual(
            inline_refs(
                {
                    "definitions": {"Count": {"type": "integer"}},
                    "$ref": "#/definitions/Count",
                }
            ),
            {"type": "integer"},
        )

    def test_postponed_annotations_and_schema_only_runnables(self):
        file = self.file(
            "model.py",
            """
            from __future__ import annotations
            from pydantic import BaseModel
            class Request(BaseModel):
                count:int
            class Typed:
                async def ainvoke(self,request:Request)->Request:
                    assert isinstance(request,Request)
                    return Request(count=request.count+1)
            class Wire:
                def get_input_schema(self):return Request
                def invoke(self,data):
                    assert isinstance(data,dict)
                    return data
            agent=Typed()
            other=Wire()
        """,
        )
        events = run(file, data={"count": 0})
        self.assertEqual(
            events[0]["graph"]["inputs"]["properties"]["count"]["type"], "integer"
        )
        self.assertEqual(events[-1]["output"], {"count": 1})
        self.assertEqual(
            run(file, symbol="other", data={"count": 0})[-1]["output"], {"count": 0}
        )

    def test_untyped_dictionary_adapter_and_optional_keys(self):
        graph = analyze("""
            from agentomatic import BaseGraphAgent
            class State:
                name:str
            class A(BaseGraphAgent[State]):
                def build_graph(self):
                    g=self.new_graph()
                    g.add_node('work',self.work)
                    return g
                def input_to_state(self, request: dict[str,Any]):
                    data=normalize(request)
                    return State(name=data.get("name"), loud=bool(data.get('loud')))
                def state_to_output(self,state):
                    return {"name":state.name}
        """)["graphs"][0]
        self.assertTrue(graph["inputs"]["inferred"])
        self.assertEqual(graph["inputs"]["properties"]["loud"]["type"], "boolean")
        self.assertEqual(graph["outputs"]["properties"]["name"]["type"], "string")
        self.assertFalse(graph["inputs"].get("required"))

    def test_source_prompt_library_versions_overlays_redaction_and_navigation(self):
        agent = self.file(
            "agent.py",
            """
            DEFAULT_SYSTEM = "Ask one question about {city}."
            def answer(state):
                return manager.get_prompt("v2",prompt_type="system")
            plan=StateGraph(dict)
            plan.add_node("answer",answer)
            raise RuntimeError("no imports")
        """,
        )
        side = self.file(
            "prompts.json", '{"v1":{"system":"draft","api_key":"sensitive"}}'
        )
        self.file(
            "prompts.yaml",
            "v2:\n  system: |\n    Welcome to {{city}}.\n    Ask for a date.\n  token: ignore\n",
        )
        result = preview(
            dict(
                path=str(agent),
                source=agent.read_text(),
                root=str(self.root),
                buffers={str(side): '{"v1":{"system":"edited","api_key":"sensitive"}}'},
            )
        )
        self.assertIn(str(side), result["watched"])
        self.assertNotIn("sensitive", str(result["templates"]))
        self.assertEqual(result["templates"][0]["text"], "edited")
        self.assertIn("{{city}}", result["templates"][1]["text"])
        self.assertEqual(result["templates"][1]["line"], 1)
        self.assertEqual(result["templates"][2]["name"], "DEFAULT_SYSTEM")
        self.assertEqual(
            next(n for n in result["graphs"][0]["nodes"] if n["id"] == "answer")[
                "templates"
            ],
            [0, 1],
        )

    def test_context_callback_and_masked_debug_snapshot(self):
        file = self.file(
            "plain.py",
            """
            from langchain_core.language_models.fake_chat_models import FakeListChatModel
            class Wrapper:
                def invoke(self,request):
                    model=FakeListChatModel(responses=["ok"])
                    return model.invoke(request["q"]).content
            agent=Wrapper()
        """,
        )
        events = run(file, data={"q": "Hello", "token": "hidden"}, action="debug")
        calls = [e for e in events if e.get("kind") == "model"]
        self.assertEqual(calls[0]["input"][0][0]["content"], "Hello")
        self.assertEqual(events[-1]["submitted"]["token"], "[masked]")
        self.assertEqual(events[-1]["output"], "ok")
