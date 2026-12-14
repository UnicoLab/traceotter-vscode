# Explore a repository

Open the folder that contains your agent packages in desktop VS Code. In a trusted workspace, opening a recognized Python file brings up a preview beside the editor. Your code stays in focus.

TraceOtter recognizes common graph builders and imports from LangGraph, LangChain, Deep Agents and compatible SDK packages. It also looks for Python agent classes with an execution method. This source pass needs no provider credentials and never imports the application.

## Find the right entry point

1. Open a Python file and select **Architecture**, or choose **TraceOtter: Explore Agent Architecture**. The first visit indexes the current workspace folder. In a multi-root window the active file determines which folder is scanned.
2. **Overview** groups the index into agent files, entry points, prompts, packages and Python modules. Choose a group on the canvas or **Explore this file** to follow the current agent. **Agents** lists candidate declarations. **All files** includes documentation and project metadata. Search by class, module, dependency or relative path. Press **Enter** to select the first match.
3. Select a file to center its neighborhood. **File map** lists incoming references, imports and nearby files. **Open source** jumps to the file. Select a symbol with its line number to open the corresponding agent view.
4. Choose **Back to agent** to return to the starting file or **Node** to leave the repository map. **Rescan** picks up new files, renames and dependency changes.

[![Overview of a repository with entry points, prompt files and agents](overview.png)](overview.png)

[![Repository map linking a pipeline, a class and its contracts, prompts and helper files](architecture.png)](architecture.png)

On the **File map**, solid arrows connect imports, package entry points and recognized pipeline references. Dashed links show files in the same folder. A nearby prompt file may be unused. The diagram shows a subset of the busiest neighborhoods so the labels stay readable. The inspector lists the remaining links.

For a faster starting point, right-click a folder in Explorer and choose **TraceOtter: Open Agent from Workspace**. It prioritizes `langgraph.json` targets and typical entry filenames such as `agent.py`, `graph.py` and `workflow.py`.

## Inspect a deployed service

Choose **Deployment** on the overview or a selected file card. Follow the package into its runtime image, find the application entry point and navigate request authentication, proxies, service clients and callback code. [Read the deployment map](deployment.md) to understand the difference between a declaration and a runtime observation.

## Read a class-based graph

Open a class with `build_graph(self)`. TraceOtter follows `StateGraph(...)` and `self.new_graph()`, resolves bound methods such as `self.review` and uses state annotations to populate **State**. Click a node to jump to the method definition. Select **Input** or **Output** to inspect visible contracts and conversion methods.

| Source pattern | What appears |
| --- | --- |
| A class returning a builder or compiled graph | Named nodes, direct and conditional edges, method signatures and visible state fields |
| A typed `graph(self, request)` method | An inferred operation between its input and output contracts, plus recognizable child calls |
| `graph = chain(First, Second)` | Ordered agents with links to visible definitions |
| A class or static graph factory | A selectable method target, including async factories |
| A module that imports a framework without declaring a graph | A shortcut to a neighboring entry file when available, plus **Find agent** and **Load target** |

The target selector lists discovered factories. **Run** can invoke a zero-argument class that exposes a runnable or returns a builder from a supported method. For classes requiring arguments, expose an explicit test factory that supplies safe dependencies.

### Package runtimes

- For compatible graph classes with an async `atransform` method, the worker uses the agent’s async transform and records compatible node handlers for the duration of a run. Input conversion and output conversion stay with the agent.
- For an `agent.py` whose imported base class matches a `<provider>_build` backend in `pyproject.toml`, the worker uses the installed SDK’s source loader and local runtime. Install the SDK and required sibling distributions into the [selected environment](settings.md). A small literal `example_input` can prefill the JSON editor. Review it before running. Missing local model or service bindings can prevent execution.
- These adapters use their own invocation contracts. Leave **Runnable config** empty. If a runtime lacks a native graph export, **Source topology** keeps the static diagram alongside available measurements and task events.

## Follow an agent that needs a host

An application may construct a service agent with settings, a client and an authentication manager. Open the class definition or a module that instantiates the imported class. **Python calls · Inferred** shows the entry method and the local functions it can reach.

[![A request handler calls a routing function with a conditional branch and an awaited assignment](calls.png)](calls.png)

Click a function to center its callers and callees. Search by name and press **Enter** to jump beyond the visible neighborhood. A line number beside a call takes you to the call site. The line number on the function takes you to its definition. **Back to entry** recenters the original handler.

Choose **Add breakpoint** on a function, then start the host using its normal Python debug configuration. Only the host can supply its real execution context. For direct execution from TraceOtter, choose a standalone runnable or test factory. The inferred edges show possible calls. Their placement does not establish order, timing or the branch taken in a particular request.

## Boundaries

- The source reader checks explicit local imports, relative packages, selected re-exports, nested `src/` layouts and unambiguous sibling entry points. Dynamic imports, injected services, runtime registration and opaque decorators may hide relationships.
- The workspace index considers up to 5,000 files, with a 600 KB per-file limit and a scan budget of approximately 48 million source characters. It skips common dependency and build directories. Open a smaller project folder when the index reports skipped files.
- A hosted call graph follows up to five levels of calls and displays at most 64 functions and 170 edges. Repeated calls to the same function share a link. Inspect source to confirm dynamic dispatch and control flow.
- Automatic preview can be disabled with **TraceOtter: Toggle Automatic Graph Preview**. Closing a preview suppresses automatic reopening for that file in the current window. **TraceOtter: Show Agent Graph** reopens it.

See [trust and data](privacy.md) before invoking real agents and [troubleshooting](troubleshooting.md) for missing imports or interpreter errors.
