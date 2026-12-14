# TraceOtter for VS Code

Trace a Python agent from the question it received to the documents it retrieved, the tools it called and the answer it returned. TraceOtter combines a live source preview, local execution, call replay and Python breakpoints. It works independently of FlowyML.

![A policy search with SQLite results, reranked document IDs and retrieval quality at k=2](docs/rag.png)

## Start with a working example

1. Choose **Extensions → … → Install from VSIX** and select `dist/traceotter.vsix`. The extension ID remains `UnicoLab.agent-graph-studio` so an existing Agent Graph Studio install can upgrade in place.
2. Open a trusted Python project in desktop VS Code. Use **Python: Select Interpreter** or set `agentGraph.pythonPath`. The source reader needs Python 3.10 or later and its standard library. The offline examples use `langchain` and `langgraph`. Team examples need the additional packages listed below.
3. Choose **TraceOtter: Create Offline Example** and select **SQLite retrieval and reranking**. Save the Python file, click **Run** and confirm the suggested question.
4. In **RAG**, switch from **Retrieval** to **Rerank**. Expand `returns:1` to see why it moved from position 3 to 2. Choose **Open source chunk** to inspect the original paragraph and offsets.
5. Choose **Add references** and paste the following JSON. The reference editor also accepts a local JSON file such as `examples/references.json`.

```json
[
  {
    "query": "How do I return a defective item?",
    "relevant": ["returns:1", "warranty:1"],
    "k": 2
  }
]
```

With those judgments, recall at two in this example improves from 50% to 100%. Change the cutoff without invoking the agent again. Run with `{"question":"unicorns"}` to see an empty result, a warning and a different route.

## See the graph as you work

Run **TraceOtter: Show Agent Graph** from a Python editor or its Explorer context menu. **Toggle Automatic Graph Preview** opens a preview beside recognized agents when you open their files. **Open Agent from Workspace** prioritizes locally indexed targets in [langgraph.json](https://docs.langchain.com/oss/python/langgraph/application-structure). Select a different graph from the toolbar when the file defines several.

| Control | Behavior |
| --- | --- |
| Source preview | Parses the unsaved editor buffer and directly imported local functions in isolated Python. It does not import the project. The Problems panel reports visible missing and duplicate nodes. |
| Load | Imports the saved module, calls the selected factory if applicable, and asks for its [runnable graph](https://reference.langchain.com/python/langchain-core/runnables/base/Runnable/get_graph), schemas and visible subgraphs. An uncompiled builder is compiled. |
| Run | Invokes saved code in a fresh process with JSON input and optional runnable config. Streams [callbacks](https://reference.langchain.com/python/langchain-core/callbacks/base/BaseCallbackHandler) and process measurements. Stop interrupts the worker. |
| Debug | Launches a separate invocation in Microsoft's Python Debugger. Set Python breakpoints, then use Variables, Call Stack and Debug Console. End it with VS Code's Stop control. |
| Replay | Walks recorded visits, including loops, without rerunning code. Select a visit chip or scrub individual nested calls with the slider. |
| Refresh | Clears the latest trace and returns to source. |

Use a module variable such as `agent` or `chain`, or a zero-argument factory such as `make_agent()`. Async factories are supported. Type a target directly if source preview cannot infer it. Wrap constructors with required arguments in a zero-argument function. Keep script entry points under an `if __name__ == "__main__"` guard.

The input may be any JSON value. A chat agent often takes `{"messages":[{"role":"user","content":"Track my order"}]}`. For an agent with a checkpointer, try `{"configurable":{"thread_id":"local-demo"},"recursion_limit":25}` in **Runnable config**.

![Local agent execution with selected node, state fields, model details and repeated visits](docs/studio.png)

### Inspector

- **Node** shows signatures, prompts, integrations, model names, neighbors and recorded visits. Click a line number to jump to source. The editor cursor can also select a node.
- **State** highlights readers and writers of a field. Reads and writes are inferred from syntax. Recorded updates show what a node returned before reducers merged its updates.
- **Prompts** compares source templates with rendered messages, responses, tool calls and reported token usage.
- **Trace** lists calls in start order. Filter by nodes, models, retrievers, tools or errors. Select a call for its input, output, duration, changed fields and children.
- **RAG** compares retrieved and reranked results, provider scores, Markdown or text chunks, source IDs, offsets, metadata and local relevance judgments.
- **Routes** distinguishes explicit router returns and `Command.goto` from transitions inferred from an unambiguous next step. Ambiguous parallel paths remain unknown. Handoffs link to the corresponding tool invocation.
- **Resources** lists detected databases, vector stores, embedders, splitters, models, retrievers, loaders and checkpoint stores. It shows authentication field names, environment variable presence after loading, source locations and runtime package versions. The warning button opens actionable diagnostics.
- **Performance** shows slow visits, process CPU time, resident memory high-water marks where available, model token counts and context growth. Enable **Trace Python allocations** in Run to inspect heap changes and jump from retained allocations to the source line.

Drag the canvas to pan and scroll to zoom. Search by node, field, prompt or tool, then press Enter or Shift+Enter to cycle through matches. Drag the divider to resize the inspector or double-click it to reset. The canvas respects reduced-motion preferences. Dashed edges represent possible conditional paths. Highlighting indicates selection or observed routing. Use the Routes evidence labels to distinguish returned and inferred transitions.

![Per-visit differences between state received and state returned](docs/trace.png)

## Team and interrupt examples

All examples use local fixtures or scripted responses. None need a provider key. The extra packages are needed only for the corresponding examples.

| File | Additional package | Try this |
| --- | --- | --- |
| `examples/research.py` | Python SQLite with FTS5 | Inspect preprocessing, BM25, reranking, references and empty retrieval |
| `examples/support.py` | — | Compare two drafts and their review decisions |
| `examples/chain.py` | — | Run the `chain` target with `{"city":"Lyon"}` |
| `examples/tool_agent.py` | — | Inspect a local tool call in `create_agent` |
| `examples/approval.py` | — | Resume an in-memory checkpoint with JSON `true` or `false` |
| `examples/deep_agent.py` | `deepagents` | Inspect a [Deep Agents subagent](https://docs.langchain.com/oss/python/deepagents/subagents) and its task |
| `examples/swarm.py` | `langgraph-swarm` | Follow the [swarm](https://github.com/langchain-ai/langgraph-swarm-py) from reception to billing |
| `examples/supervisor.py` | `langgraph-supervisor` | Inspect a [supervisor](https://github.com/langchain-ai/langgraph-supervisor-py) delegating a review |

The **Agents** and **Nodes** toggle switches between an inferred team diagram and the framework's expanded runtime graph. The team diagram uses visible declarations. Recorded handoffs and role attribution depend on the actual callback data. Custom middleware and dynamically registered agents can expose different levels of detail.

![Deep Agents task delegation and route evidence in the inspector](docs/deep_agent.png)

For [human-in-the-loop workflows](https://docs.langchain.com/oss/python/langgraph/interrupts), enable **Pause for LangGraph interrupts** before running. The agent must have a checkpointer. A temporary thread ID is supplied if omitted. The worker stays alive until you submit a non-null JSON resume value, stop or reach the timeout. For simultaneous interrupts, pass a map of interrupt IDs to resume values. A resumed node may execute earlier statements again. Use idempotent test tools. In-memory checkpoints disappear with the worker. Persistent checkpointers can retain state across runs.

## How to interpret the evidence

### Retrieval

Ranks follow the [returned document sequence](https://reference.langchain.com/python/langchain-core/callbacks/base/RetrieverManagerMixin/on_retriever_end). TraceOtter also recognizes named document lists, chunk outputs and document/score pairs. It preserves source units, including negative values and zero. A smaller [SQLite FTS5 BM25 value](https://www.sqlite.org/fts5.html#the_bm25_function) can rank first. When a provider supplies no score, the panel leaves it missing.

Mark relevant IDs on individual cards or load a JSON array with `query`, `relevant`, optional `k` and optional `answer`. Query matching is exact. Each ID is credited once. Precision uses k as its denominator even for short lists. Recall uses the number of unique relevant IDs. RR is the reciprocal rank of the first hit by k. nDCG uses binary relevance and logarithmic discounts. Missing IDs or an incomplete top k prevent scoring. The optional answer comparison trims outer whitespace and checks exact text. These metrics do not measure semantic faithfulness.

The inspector pairs a rerank with a unique earlier retrieval for the same query and overlapping IDs or complete text digests. Multiple potential matches suppress the comparison. Reference rows remain in the open webview and are never passed to the agent.

### Connections and custom instrumentation

Declarations are evidence of configuration only. The worker observes Python SQLite handle creation and recognizes common authentication, timeout, rate limit, connection and memory errors. It does not probe a service, validate credentials or issue extra queries. Environment presence is reported for variable names found in source. An unset optional variable may have a fallback. Other drivers can expose events through [LangChain custom callbacks](https://reference.langchain.com/python/langchain-core/callbacks/manager/dispatch_custom_event).

Inside a traced runnable, emit these events only after the corresponding operation. Pass actual values from your implementation.

```python
from langchain_core.callbacks.manager import dispatch_custom_event

dispatch_custom_event("agent_graph.connection", {"driver": "Postgres", "status": "opened"})
dispatch_custom_event("agent_graph.documents", {
    "stage": "rerank",
    "query": question,
    "documents": ranked_documents,
})
```

Supported statuses are `opened`, `closed` and `failed`. Document stages are `chunks`, `retrieval` and `rerank`. Keep credentials and connection strings out of event data.

### Memory and performance

![Traced heap over time with source lines responsible for retained allocations](docs/performance.png)

CPU, heap and resident memory readings apply to the whole Python worker. Concurrent calls overlap. The optional [tracemalloc](https://docs.python.org/3/library/tracemalloc.html) profile adds overhead. Its retained allocation list compares snapshots around invocation and filters to project files. A positive delta can include caches, callback bookkeeping or the final answer. It is not proof of a leak. Message counts and text characters describe the first model input batch. Token totals include only calls reporting usage.

## Trust, scope and settings

- Use a trusted file-backed workspace. The reader runs with Python isolation and site startup disabled. Interpreter selection uses `agentGraph.pythonPath`, the selected Microsoft Python environment, workspace `.venv`, then Python on PATH.
- Loading executes module and factory code. Running, debugging and resuming can call real providers, spend money or modify data. Stopping a local worker cannot undo external actions. Use test credentials. TraceOtter does not load `.env` files for you.
- TraceOtter has no telemetry service. Workers set `LANGSMITH_TRACING` and `LANGCHAIN_TRACING_V2` to false. Project code and providers can still transmit or persist data. A private debug input file is removed on read and cleaned up on termination.
- Structured credential keys and common URL or token patterns are masked on a best-effort basis. Review prompts, screenshots, document text, source, errors and debug output before sharing. **Clear** in Trace drops calls. Closing the panel discards form values and reference rows.
- The preview follows direct local imports and common declarations, including StateGraph, functional entry points, LangChain pipes, sequences, branches, parallel maps and agent factories. Dynamic registration, custom callbacks, middleware, reducers and imports across packages may require Load or explicit instrumentation. Raw provider calls outside callbacks may be invisible.
- The panel retains the latest run. Refresh, source edits or a new run replace it. The payload limit is 2 MB. Oversized values are shortened. Each document batch keeps up to 100 items, 6,000 characters per item and 84,000 characters overall. The recorder keeps 750 calls and stops the worker above 24 MB of protocol output.
- `agentGraph.autoShowGraph` enables automatic previews. `agentGraph.timeoutSeconds` defaults to 180 seconds including interrupt waits. `agentGraph.slowCallMs` and `agentGraph.heapGrowthMiB` default to 2,000 and 16. Zero disables the corresponding alert.

## Build and compatibility

Use Node.js 24 and Python 3.12 for the tested setup.

```sh
uv venv --python 3.12
uv pip install -r requirements-dev.txt
npm ci
npm test
npm run test:compat
npm run package
npm run test:host
```

Development pins describe the test environment. The extension selects your project's interpreter and imposes no upper framework version cap. Runtime adapters check available methods and event fields. An invocation is never automatically repeated to guess a signature. A target with no callback support can still return a final result and process measurements.

The compatibility suite runs isolated current, legacy and optional integration environments. The current lane resolves the latest compatible LangChain independently of optional integrations. The workflow in `.github/workflows/compatibility.yml` runs on pushes, pull requests and manual dispatch. The explicit `npm run test:compat -- --lane future` check requires `langchain>1.9`. It cannot resolve until that package version exists.

Verified on 14 December 2026 with [LangGraph 1.3.3](https://pypi.org/project/langgraph/1.3.3/), [LangChain 1.6.0](https://pypi.org/project/langchain/1.6.0/) and [LangChain Core 1.9.4](https://pypi.org/project/langchain-core/1.9.4/). The legacy checks cover LangGraph 0.6.11 and LangChain Core 0.3.79. Team tests cover Deep Agents 0.7.49, LangGraph Swarm 0.1.0 and LangGraph Supervisor 0.0.31. Future releases require verification.

Press F5 to launch the development host. The host test installs the VSIX in a temporary profile. Set `VSCODE_EXECUTABLE_PATH` to reuse an existing VS Code build and `AGENT_GRAPH_TEST_PYTHON` to select the project environment. Set `AGENT_GRAPH_TEST_DEBUG=1` for breakpoints and `AGENT_GRAPH_TEST_TEAMS=1` for all team examples. Set `AGENT_GRAPH_TEST_PYTHON_EXTENSIONS` to reuse installed Microsoft Python extensions. `AGENT_GRAPH_TEST_PREVIEWS` selects a screenshot folder. `TRACEOTTER_TOUR` selects a folder for silent webview capture frames.

The original extension ID and command identifiers remain stable. Adapted portions of FlowyML Studio are credited in NOTICE. See LICENSE and THIRD_PARTY_NOTICES for license terms.
