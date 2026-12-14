import json
from pathlib import Path
import tempfile
import textwrap
import unittest

from python.preview import preview
from python.runtime import clean, describe
from python.observations import describe_documents, fault
from test.test_runtime import run, ROOT


class InspectionTests(unittest.TestCase):
    def test_scored_documents_keep_metadata_order_and_zero(self):
        items = [
            (
                {
                    "page_content": "First",
                    "metadata": {
                        "chunk_id": "first",
                        "api_key": "sensitive",
                        "distance": 0,
                    },
                },
                -2.0,
            ),
            (
                {"page_content": "Second", "id": "other", "metadata": {"score": 0.8}},
                4.5,
            ),
        ]
        docs = describe_documents(items, "retriever", "index", "query", clean)
        self.assertEqual(
            docs["items"][0]["scores"], {"distance": 0, "returned_score": -2.0}
        )
        self.assertEqual([d["id"] for d in docs["items"]], ["first", "other"])
        self.assertEqual(docs["items"][1]["rank"], 2)
        self.assertNotIn("sensitive", json.dumps(docs))

    def test_chunking_bounds_and_unknown_scores(self):
        batch = describe_documents(
            {"chunks": ["x" * 9000] * 110}, "node", "split", "", clean
        )
        self.assertEqual(batch["stage"], "chunks")
        self.assertEqual(len(batch["items"]), 100)
        self.assertTrue(batch["truncated"])
        self.assertTrue(batch["items"][0]["truncated"])
        self.assertEqual(batch["items"][0]["scores"], {})
        self.assertIsNone(
            describe_documents({"messages": ["a"]}, "node", "model", "", clean)
        )

    def test_static_integrations_redact_credentials_and_follow_links(self):
        source = textwrap.dedent("""
            from sqlalchemy import create_engine
            import os
            engine=create_engine("postgresql://dev:NOT_VISIBLE@localhost/db")
            model=ChatOpenAI(model="example-model",api_key=os.environ["MY_API_KEY"])
            store=PGVector(connection=os.getenv("DB_URI"),password="NO_SECRET")
            retriever=store.as_retriever(search_kwargs={"k":8})
            splitter=RecursiveCharacterTextSplitter(chunk_size=300,chunk_overlap=25)
            def retrieve(state):
                chunks=splitter.split_documents(state["docs"])
                return {"result":model.invoke(retriever.invoke(state["question"]))}
            g=StateGraph(State).add_node(retrieve).add_edge(START,"retrieve").compile()
        """)
        result = preview(dict(path=str(ROOT / "demo.py"), source=source))
        graph = result["graphs"][0]
        self.assertNotIn("NOT_VISIBLE", json.dumps(result))
        self.assertNotIn("NO_SECRET", json.dumps(result))
        rows = {r["driver"]: r for r in graph["resources"]}
        self.assertTrue(rows["create_engine"]["literal"])
        self.assertTrue(rows["PGVector"]["literal"])
        self.assertEqual(rows["ChatOpenAI"]["env"], ["MY_API_KEY"])
        self.assertEqual(rows["PGVector"]["nodes"], ["retrieve"])
        self.assertEqual(rows["as_retriever"]["options"]["k"], 8)
        self.assertEqual(
            rows["RecursiveCharacterTextSplitter"]["options"]["chunk_size"], 300
        )
        self.assertEqual(graph["nodes"][1]["model"], "example-model")

    def test_raw_failures_do_not_expose_embedded_passwords(self):
        self.assertEqual(fault(Exception("authentication failed")), "Authentication")
        self.assertEqual(fault(ConnectionError("refused")), "Connection")
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "fail.py"
            file.write_text(
                'raise ConnectionError("authentication failed for postgresql://a:NOT_VISIBLE@example.com/db?token=EXAMPLE")'
            )
            records = run(file, success=False)
            self.assertEqual(records[-1]["fault"], "Authentication")
            self.assertNotIn("NOT_VISIBLE", json.dumps(records))
            self.assertNotIn("EXAMPLE", json.dumps(records))

    def test_simple_graph_shapes_and_old_schema_api(self):
        class Schema:
            @classmethod
            def schema(cls):
                return {"title": "Input", "properties": {"topic": {"type": "string"}}}

        class Runnable:
            def get_graph(self):
                return {
                    "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                    "edges": [("a", "b")],
                }

            def get_input_schema(self):
                return Schema

        graph = describe(Runnable(), {"symbol": "obj"})
        self.assertEqual(graph["nodes"][0]["name"], "A")
        self.assertEqual(graph["edges"][0]["to"], "b")
        self.assertEqual(graph["fields"][0]["name"], "topic")

    def test_non_configurable_target_invoked_once(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "simple.py"
            file.write_text(
                "class Local:\n def invoke(self,x): return 42\nagent=Local()"
            )
            records = run(file)
            self.assertEqual(records[-1]["output"], 42)
            self.assertTrue(any(r["type"] == "warning" for r in records))
            file.write_text(
                'from pathlib import Path\nclass Local:\n def invoke(self,x,config=None):\n  with Path("calls").open("a") as f: f.write("x")\n  raise TypeError("project bug")\nagent=Local()'
            )
            run(file, success=False)
            self.assertEqual((Path(folder) / "calls").read_text(), "x")

    def test_real_sqlite_ranking(self):
        records = run(ROOT / "examples" / "research.py")
        batches = [r["documents"] for r in records if r.get("documents")]
        self.assertEqual(
            [b["stage"] for b in batches], ["chunks", "retrieval", "rerank"]
        )
        self.assertEqual([b["total"] for b in batches], [6, 4, 2])
        self.assertEqual(batches[1]["items"][2]["id"], "returns:1")
        self.assertEqual(batches[2]["items"][1]["id"], "returns:1")
        self.assertIn("bm25", batches[1]["items"][0]["scores"])
        self.assertEqual(sum(r["type"] == "connection" for r in records), 1)
        self.assertTrue(any(r["type"] == "profile" for r in records))

    def test_static_teams(self):
        for file, name in [
            ("deep_agent", "policy-expert"),
            ("swarm", "billing"),
            ("supervisor", "reviewer"),
        ]:
            p = ROOT / "examples" / (file + ".py")
            graph = preview(dict(path=str(p), source=p.read_text()))["graphs"][0]
            self.assertEqual(graph["symbol"], "agent")
            self.assertIn(name, graph["team"]["members"])
            self.assertTrue(any(e["to"] == name for e in graph["edges"]))

    def test_explicit_parallel_and_pipe(self):
        source = textwrap.dedent("""
            from langchain_core.runnables import RunnableParallel
            branches=RunnableParallel(lexical=search,semantic=embedding)
            chain=branches.pipe(merge)
        """)
        graphs = preview(dict(path=str(ROOT / "demo.py"), source=source))["graphs"]
        self.assertEqual(len(graphs), 2)
        self.assertEqual(
            [x["name"] for x in graphs[1]["nodes"]],
            ["Input", "lexical", "semantic", "merge", "Output"],
        )
        self.assertEqual(len(graphs[1]["edges"]), 5)

    def test_explicit_events_and_credentials_are_bounded(self):
        from python.runtime import callback
        import uuid

        events = []
        recorder = callback(events.append, {"nodes": [], "kind": "LangGraph"})
        run_id = uuid.uuid4()
        recorder.on_custom_event(
            "agent_graph.connection",
            {"driver": "custom store", "status": "opened", "password": "DO_NOT_SEND"},
            run_id=run_id,
        )
        recorder.on_custom_event(
            "agent_graph.documents",
            {
                "stage": "rerank",
                "query": "q",
                "documents": [
                    {
                        "id": "one",
                        "text": "Excerpt",
                        "metadata": {"credentials": "DO_NOT_SEND"},
                    }
                ],
            },
            run_id=run_id,
        )
        self.assertEqual(events[0]["status"], "opened")
        self.assertEqual(events[1]["documents"]["items"][0]["id"], "one")
        self.assertNotIn("DO_NOT_SEND", json.dumps(events))

    def test_model_metadata_survives_truncated_content(self):
        from python.runtime import callback
        import uuid

        events = []
        recorder = callback(events.append, {"nodes": [], "kind": "LangChain"})
        run_id = uuid.uuid4()
        recorder.on_chat_model_start(
            None,
            [[{"content": "hi"}, {"content": "there"}]],
            run_id=run_id,
            metadata={"ls_provider": "fixture"},
        )
        recorder.on_llm_end(
            {
                "generations": [
                    [
                        {
                            "text": "x" * 15000,
                            "message": {
                                "response_metadata": {"model_name": "reported-version"},
                                "usage_metadata": {
                                    "input_tokens": 10,
                                    "output_tokens": 5,
                                    "total_tokens": 15,
                                },
                            },
                        }
                    ]
                ]
            },
            run_id=run_id,
        )
        self.assertEqual(events[0]["context"], dict(chars=7, messages=2, partial=False))
        self.assertEqual(events[-1]["model"], "reported-version")
        self.assertEqual(events[-1]["tokens"]["total_tokens"], 15)
