<p align="center">
  <img src="media/icon.png" width="118" alt="TraceOtter, an otter inspecting a branching graph">
</p>
<h1 align="center">TraceOtter</h1>
<p align="center"><strong>Agent Graph Studio for LangGraph &amp; LangChain</strong><br>
A visual debugger and regression test lab for Python agents in VS Code.</p>
<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio"><strong>Install in VS Code</strong></a> &nbsp; · &nbsp;
  <a href="https://github.com/UnicoLab/traceotter-vscode/releases/latest/download/traceotter.vsix">Download VSIX</a> &nbsp; · &nbsp;
  <a href="https://unicolab.github.io/traceotter-vscode/">Documentation</a> &nbsp; · &nbsp;
  <a href="https://unicolab.github.io/traceotter-vscode/#tour">16-second tour</a> &nbsp; · &nbsp;
  <a href="https://github.com/UnicoLab/traceotter-vscode/releases">Releases</a> &nbsp; · &nbsp;
  <a href="https://github.com/UnicoLab/traceotter-vscode/issues/new/choose">Open an issue</a> &nbsp; · &nbsp;
  <a href="https://github.com/UnicoLab/traceotter-vscode/blob/main/CONTRIBUTING.md">Contribute</a>
</p>

**Open a Python agent, follow its decisions and turn a surprising run into a regression test.** TraceOtter draws the graph beside your code. Click a node to inspect state, prompts, retrieved documents and tool calls, or jump straight to its Python implementation.

Made for you with ♥ by [UnicoLab](https://unicolab.ai/) · [Apache 2.0](LICENSE) · [Contributions welcome](CONTRIBUTING.md)

| 🔀 **Follow a retry** | 🔎 **Check a retrieval** |
| --- | --- |
| [![Support workflow with two visits to draft_reply and a highlighted retry loop](docs/studio.png)](docs/studio.png) | [![Reranked SQLite documents with a jump from third to second and recall at two](docs/rag.png)](docs/rag.png) |
| The first reply missed the return window. Compare the two visits to see what changed. | A rental policy outranked the returns policy. See which two paragraphs reached the model. |

## 🚀 Run your first trace

1. **Install [TraceOtter](https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio)** in desktop VS Code 1.90+ or run `code --install-extension UnicoLab.agent-graph-studio`. For a manual installation, [download the VSIX](https://github.com/UnicoLab/traceotter-vscode/releases/latest/download/traceotter.vsix).
2. **Open a trusted Python folder.** Select Python 3.10+ with **Python: Select Interpreter** or set `agentGraph.pythonPath`. For the examples, run `python -m pip install langgraph langchain` in that environment. [Start with an empty folder →](docs/start.md)
3. **Open the Command Palette** with Ctrl+Shift+P or ⇧⌘P. Choose **TraceOtter: Create Offline Example → Support workflow**. Save the file, select **Run**, and accept the suggested input.
4. **Select `draft_reply`** and compare visits **#1** and **#2**. The second answer includes “30 days”. Open **Routes** to see how `review` sent the first draft back.

The nine examples use local fixtures and scripted responses. You don’t need an API key or a tracing account. For your own project, choose **TraceOtter: Show Agent Graph** or **TraceOtter: Open Agent from Workspace**.

> **Before running your code** · Source preview reads the editor buffer without importing your project. **Load** executes imports and factories. **Run**, **Debug** and **Resume** can call real services, incur costs or change data. Use a test environment and [review what gets captured](docs/privacy.md).

## ✨ Create a data point before the first run

Open **Test Lab → Create data point**. Enter a real user question, specify what a good response should contain and choose a storage format. TraceOtter creates the `datasets/` folder in your project on the first save.

| **1 · Input** | **2 · Expected output** | **3 · Storage** |
| --- | --- | --- |
| [![Guided input fields for a return request](docs/point-input.png)](docs/point-input.png) | [![Check the returned topic, route and time budget](docs/point-expected.png)](docs/point-expected.png) | [![Preview the JSONL file path and add another example](docs/point-save.png)](docs/point-save.png) |
| Use typed fields or JSON. | Match selected fields, exact values or a phrase. | Save JSONL, YAML or JSON, or keep it in the panel. |

[Follow the guide](docs/datasets.md#create-a-data-point) · [Get the two-case JSONL example](examples/support.traceotter.jsonl) · [Import another batch](docs/datasets.md#add-a-batch-without-losing-your-work)

## 📚 Build a test dataset with your users

Collect the questions your users ask, the answers they would accept and the documents the agent should cite. Open **Test Lab → Dataset → Try support dataset** to start with [two offline cases](examples/support.traceotter.yaml). Label the first run, pin the suite, change a prompt or runnable config and rerun. TraceOtter matches results by case ID.

| **Review examples together** | **Check the impact of a change** |
| --- | --- |
| [![YAML questions, expectations and reviewer notes in the dataset editor](docs/dataset.png)](docs/dataset.png) | [![Two named suites show a regression and changed answer fields](docs/suite.png)](docs/suite.png) |
| Save JSONL, YAML or JSON in your project. Reopen up to 200 cases, including examples prepared by other tools. | Track pass rates, time, regressions, fixes and changed answers. Accept a new expectation only after review. |

[Build your first evaluation dataset →](docs/datasets.md) · [Check a retrieval example →](docs/datasets.md#include-retrieval-evidence)

## 🧪 Test Lab · Catch a change before it ships

In **Trace**, choose **Pin baseline** after running the support example. Run it again with `{"question":"Help with a delivery"}` and select **Compare runs**. The first step changes the topic. The second takes a different route.

| **Where did the runs diverge?** | **Which behavior should stay stable?** |
| --- | --- |
| [![Changed graph nodes and the first route split at visit two](docs/compare.png)](docs/compare.png) | [![A passing return request and a delivery case that unexpectedly escalates](docs/lab.png)](docs/lab.png) |
| Inspect changed fields, model inputs, tools, ranked documents and timing. | Save requests, check output fields, set limits and find unvisited nodes. |

**Save case** keeps the request in the open panel. Require a visit, forbid an escalation, set millisecond and token limits or require a document in the top K. **Run suite** asks before invoking your agent again. **Report** previews a metrics-only Markdown table with numbered cases.

[Try the two-case walkthrough →](docs/experiments.md) · [Guard a RAG result →](docs/experiments.md#guard-a-retrieval-result) · [Understand what stays local →](docs/privacy.md)

## 🧩 Test a structured request

Choose **TraceOtter: Create Offline Example → Typed trail search**. Search for `lighthouse` on the `coast` with a four-hour limit. Expect one result. When two trails come back, expand `matches` to see why. Choose **Edit & rerun** and shorten the walk to two hours.

| **Build the request** | **Inspect the difference** |
| --- | --- |
| [![Pydantic request with nested filters and a check for one result](docs/structured.png)](docs/structured.png) | [![Trace flags a count mismatch and lists the two matching walks](docs/output.png)](docs/output.png) |
| Use typed fields, add optional keys and switch to JSON. | Check selected fields or pin the response for an exact comparison. |

[Try the walkthrough →](docs/testing.md) · [Follow a breakpoint →](docs/graph.md#stop-inside-python) · [Inspect slow methods →](docs/performance.md)

## 🗺️ Find an agent in a monorepo

Open a Python agent in a trusted folder. **Automatic preview is on by default.** Choose **Architecture** to search packages and trace imports, or right-click a folder in Explorer and choose **TraceOtter: Open Agent from Workspace**.

| **Architecture** · Navigate packages | **Python calls** · Follow a hosted agent |
| --- | --- |
| [![Clickable package and pipeline dependencies](docs/architecture.png)](docs/architecture.png) | [![A hosted agent with a conditional call and an awaited function](docs/calls.png)](docs/calls.png) |
| Follow a pipeline to its agent, contracts and helper modules. | Select a function, add a breakpoint and start your usual host debugger. |

TraceOtter recognizes class builders, typed graph methods, async transform adapters and supported SDK packages. Hosted handlers such as `execute(ctx)` get an inferred call graph. [See how detection, execution and breakpoints work →](docs/architecture.md)

## 📦 Follow the packaged service

Choose **Architecture → Deployment** to follow a container build into its Python entry point. Inspect the request handler, inbound authentication, model identity, proxies, persistence and callbacks. Click the file and line on a card to check the source.

| **What gets launched?** | **Which identity does it use?** |
| --- | --- |
| [![Image build, runtime files and Uvicorn launch command](docs/deployment.png)](docs/deployment.png) | [![Separate identity providers with proxy declarations and timeout reads](docs/access.png)](docs/access.png) |

[Read the deployment map →](docs/deployment.md) The map distinguishes declarations and source references. Confirm effective routing with a deployment trace.

## 🧭 Pick an investigation

| If you’re asking… | Start here |
| --- | --- |
| What changed in my state? | [Filter changed fields](docs/testing.md#follow-state-across-visits) and jump to the visit that produced a value. |
| Where does this prompt come from? | [Search local templates](docs/graph.md#find-a-prompt-in-a-package) and compare them with captured messages. |
| Why does a node run twice? | [Replay the trace](docs/graph.md), compare state updates and jump to Python breakpoints. |
| Where did this answer come from? | [Inspect chunks, ranks and scores](docs/rag.md), then measure recall with your own reference IDs. |
| Which agent took over? | [Follow Deep Agents, swarms and supervisors](docs/teams.md) through their handoff calls. |
| Can I test approval and rejection? | [Pause on a LangGraph interrupt](docs/interrupts.md) and resume with JSON. |
| Is the database actually connected? | [Inspect resources](docs/connections.md), environment hints and observed connections. |
| What used the memory or tokens? | [Profile a run](docs/performance.md) and jump to retained Python allocations. |

## 🖼️ Inside the inspector

Select a screenshot for a full-size view.

| **Prompts** · Inspect the rendered messages | **Trace** · Compare input and returned fields |
| --- | --- |
| [![Prompt template and model messages](docs/prompts.png)](docs/prompts.png) | [![State changes in a repeated visit](docs/trace.png)](docs/trace.png) |
| **Chunks** · Check offsets and source IDs | **Routes** · See the branch evidence |
| [![Source paragraphs from an offline retrieval pipeline](docs/chunks.png)](docs/chunks.png) | [![Observed decisions and branch labels](docs/routes.png)](docs/routes.png) |
| **Deep Agents** · Inspect a delegated task | **Swarm** · Follow reception to billing |
| [![A policy expert receives a task](docs/deep_agent.png)](docs/deep_agent.png) | [![A swarm transfers to the billing agent](docs/swarm.png)](docs/swarm.png) |
| **Resources** · Inspect a SQLite connection | **Performance** · Find retained allocations |
| [![Declared and observed resources](docs/resources.png)](docs/resources.png) | [![Python heap samples and project allocation sites](docs/performance.png)](docs/performance.png) |

### 🧪 Try a measurable RAG experiment

Choose **SQLite retrieval and reranking**, run the default question and open **RAG → Add references**. Paste this row or load [the sample judgments](examples/references.json).

```json
[{"query":"How do I return a defective item?","relevant":["returns:1","warranty:1"],"k":2}]
```

Switch from **Retrieval** to **Rerank**. The `returns:1` chunk moves from third to second, so **recall@2 rises from 50% to 100%** in this example. Expand the card and choose **Open source chunk**. Run again with `{"question":"unicorns"}` to investigate the empty route. [See the scoring rules →](docs/rag.md)

## 🛠️ Develop and contribute

**Found an agent pattern we missed?** [Open an issue](https://github.com/UnicoLab/traceotter-vscode/issues/new/choose) with a small synthetic example, improve a guide, or [send a pull request](CONTRIBUTING.md). Every change to `main` goes through a pull request, automated checks and administrator review. [Report vulnerabilities privately](SECURITY.md).

TraceOtter uses the workspace interpreter and detects available runnable methods and callback fields. The [compatibility checks](https://github.com/UnicoLab/traceotter-vscode/actions/workflows/release.yml) exercise current, legacy and multi-agent environments. Dynamic code can expose fewer details. See [tested versions and limitations](docs/development.md).

```sh
# Node.js 24 and uv
uv venv --python 3.12
uv pip install -r requirements-dev.txt
npm ci
npm test
npm run package
npm run test:host
```

Press **F5** for the development host or run **`npm run docs:dev`** for local documentation. Each successful push to `main` builds and tests the VSIX, publishes a [GitHub release](https://github.com/UnicoLab/traceotter-vscode/releases) and deploys the guide. [Marketplace configuration →](docs/releases.md)

The extension ID is `UnicoLab.agent-graph-studio` so existing installations keep their settings and upgrade path. The extension runs independently of FlowyML.

## 🤝 License and credit

TraceOtter is open source under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). You can use, modify and distribute it commercially under the license terms. Keep the applicable notices and mark modified files when redistributing. We appreciate a link back to [UnicoLab](https://unicolab.ai/). [Read about commercial use and attribution](docs/contribute.md#commercial-use-and-credit).

[Commands and settings](docs/settings.md) · [Troubleshooting](docs/troubleshooting.md) · [Report an issue](https://github.com/UnicoLab/traceotter-vscode/issues) · [Apache 2.0](LICENSE) · [Credits](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES)
