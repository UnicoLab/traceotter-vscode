# Agent Graph Studio for VS Code

Explore a Python agent beside its source, then run it to see which branches it took, what each node returned and what reached the model. The extension works with LangGraph and LangChain. It runs locally and has no FlowyML dependency.

![A support agent with a retry loop, two visits to draft_reply, and its prompt templates](docs/studio.png)

## Try a complete workflow

1. Install `dist/agent-graph-studio.vsix` using **Extensions → … → Install from VSIX**. Open a trusted Python workspace in desktop VS Code.
2. Select your project interpreter with **Python: Select Interpreter** or set `agentGraph.pythonPath`. The source preview uses the Python standard library. Use Python 3.10 or later. To run the examples, install `langchain` and `langgraph` in the selected environment.
3. Run **Agent Graph Studio: Create Offline Example** from the Command Palette, pick **Support workflow** and save the file. You can also open `examples/support.py` from this repository and click **Show agent graph** above the builder.
4. Choose **Run** and confirm the suggested input `{"question":"Can I return my order?"}`. Select `draft_reply` and click its second recorded visit. The first reply omitted the return window. The review routed it back for a second draft.
5. Open **Prompts** to compare the rendered messages and responses. Run again with `{"question":"Help!"}` to take the handoff branch and skip the model.

The bundled examples use scripted responses and local Python tools. They need no account, API key or hosted service.

| Example | Target | What to inspect |
| --- | --- | --- |
| `examples/support.py` | `agent` | A LangGraph workflow with a conditional route, async node and retry |
| `examples/tool_agent.py` | `agent` | A LangChain `create_agent` loop with an order lookup tool |
| `examples/chain.py` | `chain` | A prompt, chat model and output parser connected by Python's pipe operator. Try `{"city":"Lyon"}` |

## Use an existing project

Open a Python file and run **Agent Graph Studio: Show Agent Graph**. The command also appears in Explorer's context menu. **Open Agent from Workspace** lists declared Python targets from [LangGraph project files](https://docs.langchain.com/oss/python/langgraph/application-structure) before other Python files. Use the selector above the graph when a file contains several definitions.

| Action | What happens |
| --- | --- |
| **Show Agent Graph** | Parses the current editor buffer and directly imported local functions without importing your project. Edits refresh the preview. The Problems panel reports visible missing and duplicate nodes. |
| **Load** | Imports the saved module, calls the selected factory if applicable, and inspects the [runnable graph](https://reference.langchain.com/python/langchain-core/runnables/base/Runnable/get_graph) and available input and output schemas. An uncompiled builder is compiled. |
| **Run** | Imports the saved code in a fresh process, invokes it once with JSON input and optional runnable config, and streams [LangChain callback events](https://reference.langchain.com/python/langchain-core/callbacks/base/BaseCallbackHandler) to the inspector. Stop interrupts the local worker. |
| **Debug** | Launches a separate invocation under Microsoft's Python Debugger. Set a breakpoint in the Python editor, then inspect variables, the stack and Debug Console. Use VS Code's Stop control to end a debug session. |
| **Refresh** | Returns to the source preview and clears the trace. |

**Load**, **Run** and **Debug** open a form before they execute. Use a module variable such as `agent` or `chain`, or a zero-argument factory such as `make_agent()`. Async factories are supported. You can type a target even if the source preview is empty. Wrap constructors with required arguments in a zero-argument function. Keep script entry points under an `if __name__ == "__main__"` guard.

The input may be any JSON value. A chat agent often takes `{"messages":[{"role":"user","content":"Track my order"}]}`. For a checkpointer, try `{"configurable":{"thread_id":"local-demo"},"recursion_limit":25}` in **Runnable config**. In-memory checkpoints disappear with the worker. A persistent checkpointer can retain state across runs.

## Read the graph

- **Node** shows source locations, function signatures, incoming and outgoing connections, prompt templates and recorded visits. Click the line number to open the definition. Moving the editor cursor into a visible function selects its node.
- **State** highlights readers and writers of a selected field. Source accesses are inferred. Recorded updates show the node's return value before any reducer merges it into shared state.
- **Prompts** shows available templates, rendered messages, responses, tool calls and token usage when provided by the model.
- **Trace** lists calls in start order, including repeated visits and concurrent work. Filter by nodes, models, tools or errors. Select a call for its input, output, duration, changed fields and nested calls. The slider browses recorded calls without invoking the agent again.

![The second draft compared with the state received by that invocation](docs/trace.png)

Dashed edges show conditional routes. A check mark indicates a completed visit. The diagram shows possible connections. Use the trace for execution order. Search by node, field, tool or prompt text and use Enter or Shift+Enter to cycle through matches. Drag to pan, scroll to zoom, or use the fit, orientation and inspector controls to make room.

## Trust and data

- The extension requires a trusted file-backed workspace. The source reader uses Python in isolated mode with site initialization disabled. Interpreter selection uses `agentGraph.pythonPath`, the active Microsoft Python environment, the workspace's `.venv`, then Python on PATH.
- Loading executes module and factory code. Running and debugging can call real models, spend money, write files or invoke tools. Stopping a local process cannot undo external actions. Use test credentials and a safe project environment. The extension does not read `.env` files for you.
- The extension keeps the latest trace in the webview and has no telemetry service. It sets `LANGSMITH_TRACING` and `LANGCHAIN_TRACING_V2` to false for workers. Project code and providers can still transmit or persist data. Debug input goes through a temporary file removed on read and cleaned up on session termination.
- Common credential keys in structured runtime snapshots are masked. Free text, templates, tracebacks, source code and debug output can still contain secrets. Review them before sharing screenshots. Use **Clear** in Trace to discard recorded calls, or close the panel to discard its form values as well.

## Coverage and limits

The source reader recognizes common StateGraph builders, direct and conditional edges, literal route maps, common `Command` destinations, `create_agent`, `create_react_agent`, functional entry points and LangChain pipe expressions. Loops are valid. Dynamic dispatch, decorators, middleware, arbitrary factories, custom reducers and imports across packages can hide relationships. Load the runtime graph for generated nodes and expanded subgraphs where supported. Functional tasks and custom runnables may expose more detail in callbacks than in their graph.

The preview follows direct local `from … import …` definitions on a best-effort basis. Save project changes before runtime actions. The extension uses the workspace folder as the working directory. Callbacks depend on framework propagation. Raw provider calls outside LangChain may have no corresponding event. The inspector retains one trace per open panel. Source changes, a new run, or a refresh replace it. Interrupt resumption and editing running state are outside this version.

Input and config together are limited to 2 MB. Snapshots truncate deep, long or large values. The recorder keeps up to 750 calls and stops the worker if protocol output exceeds 24 MB. The default load/run timeout is 180 seconds. Change `agentGraph.timeoutSeconds` for longer calls or `agentGraph.autoShowGraph` to open previews automatically.

## Develop and test

Use Node.js 24 and Python 3.12 for the tested setup. From this repository run

```sh
uv venv --python 3.12
uv pip install -r requirements-dev.txt
npm ci
npm test
npm run package
npm run test:host
```

The Python pins describe the offline test environment. They do not replace dependencies in a user's agent project. The installed extension only needs the project's Python environment. Build the webview with `npm run build` or press F5 to launch the extension development host. JavaScript and CSS sources are in `src/`, `ui/` and `media/`. The source reader and runtime bridge live in `python/`.

The host test installs the VSIX in a temporary VS Code profile. It uses `VSCODE_EXECUTABLE_PATH` when set and otherwise downloads a test build. Set `AGENT_GRAPH_TEST_PYTHON` to override the repository's virtual environment. Set `AGENT_GRAPH_TEST_DEBUG=1` for a breakpoint test. Set `AGENT_GRAPH_TEST_PYTHON_EXTENSIONS` to a directory of installed Microsoft Python extensions to reuse them. Set `AGENT_GRAPH_TEST_PREVIEWS` to an output directory for screenshots.

Adapted portions of FlowyML Studio are credited in NOTICE. See LICENSE and THIRD_PARTY_NOTICES for license terms.
