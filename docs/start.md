# Your first trace

Run a support agent that gets its first answer wrong. In two visits you’ll see exactly which rule made it try again. All responses come from local fixtures.

## Install TraceOtter

1. In desktop VS Code **1.90 or later**, open **Extensions** and install [TraceOtter by UnicoLab](https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio). Reload if VS Code asks.
2. Open a folder you trust. TraceOtter needs a file-backed workspace and a Python **3.10+** interpreter. Python 3.12 is the tested starting point.

If the VS Code CLI is on your path, you can also install from a terminal.

```sh
code --install-extension UnicoLab.agent-graph-studio
```

Search Extensions for `@id:UnicoLab.agent-graph-studio` to verify the installation. The name in the list is **TraceOtter**. For manual installation, [download the latest VSIX](https://github.com/UnicoLab/traceotter-vscode/releases/latest/download/traceotter.vsix) and choose **Extensions → … → Install from VSIX…**.

You can [create a data point](datasets.md#create-a-data-point) as soon as the agent preview opens. Authoring examples does not require invoking the agent.

## Prepare a Python environment

Source preview uses just Python’s standard library. To run the examples, install the frameworks into the interpreter VS Code will use. For a fresh project open an empty folder and run the commands for your system in its integrated terminal.

**macOS or Linux**

```sh
python3 -m venv .venv
.venv/bin/python -m pip install langgraph langchain
```

**Windows PowerShell**

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install langgraph langchain
```

**With uv** on either platform

```sh
uv venv --python 3.12
uv pip install langgraph langchain
```

Open the Command Palette with **Ctrl+Shift+P** or **⇧⌘P** on macOS. Run **Python: Select Interpreter** if you have Microsoft’s Python extension and choose the new virtual environment. Otherwise TraceOtter looks for a workspace `.venv` or you can [set an executable path](settings.md).

## Catch the retry

1. Choose **TraceOtter: Create Offline Example → Support workflow**. Save as `support.py`. The graph opens beside the file.
2. Select **Run** and confirm the `agent` target. Use the suggested question or switch to **JSON** and paste the following input.
3. Click **draft_reply**. Under **Recorded visits**, open the first visit and then the second. Compare the returned `reply` and `attempts`.
4. Select **Routes** and find the decision after the first `review`. Then click **Result** to read the final answer.

```json
{"question":"Can I return my order?"}
```

[![Two visits to draft_reply and a retry path back from review](studio.png)](studio.png)

The first answer omits the return window. The review function checks for “30 days”, so it sends the draft back. The next reply passes. Expect `attempts` to be `2` and `approved` to be `true`.

**Change one thing.** Run with `{"question":"Help!"}`. Now `classify` sends the ticket to `handoff`. There’s no model call on that branch.

## Choose a second experiment

Each row is available from **Create Offline Example**. Source files live in [examples on GitHub](https://github.com/UnicoLab/traceotter-vscode/tree/main/examples).

| Example | What to watch | Additional requirement |
| --- | --- | --- |
| Support workflow | [Retry and replay](graph.md) | — |
| Prompt chain | Select `chain` and send `{"city":"Lyon"}` | — |
| Tool agent | Inspect `order_status` and the model response | LangChain with `create_agent` |
| SQLite retrieval and reranking | [Score the top two results](rag.md) | SQLite with FTS5 |
| Human approval | [Resume with a boolean](interrupts.md) | — |
| Deep Agents | [Inspect a specialist task](teams.md) | `deepagents` |
| Swarm | [See the active agent change](teams.md) | `langgraph-swarm` |
| Supervisor | [Follow a review delegation](teams.md) | `langgraph-supervisor` |

## Open an existing project

Select **TraceOtter: Open Agent from Workspace** to pick an indexed target, including entries in [langgraph.json](https://docs.langchain.com/oss/python/langgraph/application-structure). Or open a Python file and run **TraceOtter: Show Agent Graph**. Automatic preview is on by default. Choose **Architecture** to [explore class-based agents, nested packages and hosted handlers](architecture.md).

**Load** runs imports and factories. **Run** invokes the saved agent. Check [trust and data](privacy.md) before trying either on a real service. For incomplete graphs and interpreter errors see [troubleshooting](troubleshooting.md).
