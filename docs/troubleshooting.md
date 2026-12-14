# Troubleshooting

Start by running **Create Offline Example → Support workflow** in the same interpreter. If it succeeds, compare your target, imports, input and callbacks with the [working example](start.md).

## The preview is empty or incomplete

- Automatic preview is on by default. If you previously turned it off, check `agentGraph.autoShowGraph`. Use **TraceOtter: Show Agent Graph** to reopen a dismissed preview.
- Open a saved Python file in a trusted folder using desktop VS Code. Check **Problems** for syntax errors, duplicate node names and unresolved edges.
- Confirm the executable in [settings](settings.md). A virtual environment selected in your terminal may differ from the one selected in VS Code.
- For dynamic imports, custom builders, decorators or middleware, save all watched files and choose **Load**. Enter a module variable or zero-argument factory directly. Select a discovered class method directly from the toolbar. Free-form Python expressions are unsupported.
- If the project is packaged, open the repository root and install its dependencies into the selected environment.

## My agent expects an execution context

A [hosted call graph](architecture.md#follow-an-agent-that-needs-a-host) can be explored without running the application. Choose **Add breakpoint** on a function and launch your host with the Microsoft Python debugger. Enter a separate runnable for **Run**. For a package with relative imports, open the repository root or the folder that contains its `src/` directory.

## A module or SQLite feature is missing

Run these checks in the environment shown by the extension.

```sh
python -c "import sys; print(sys.executable, sys.version)"
python -m pip show langgraph langchain langchain-core
python -c "import sqlite3; sqlite3.connect(':memory:').execute('CREATE VIRTUAL TABLE t USING fts5(body)')"
```

If the last command reports `no such module: fts5`, use a Python build with SQLite FTS5 support or try the support workflow. Team examples have [additional requirements](teams.md).

## The output appears but no calls do

Callback visibility depends on the runnable. Check whether it accepts and forwards the runnable config to nested calls. Raw provider calls outside the framework can be invisible. For a custom integration, [emit an event](connections.md#custom-events) or [set a breakpoint](graph.md#stop-inside-python).

If a route is **Unknown**, inspect the children of the call and the router’s return value. Parallel paths may lack enough evidence to identify a unique edge.

## Retrieval scores are blank

A provider may return an ordered list without scores. For local reference metrics, check the exact query string, stable IDs, cutoff and capture limits. [Review the scoring rules](rag.md#understand-missing-scores).

## The run waits, times out or fails

Check the warning button and **Resources** for the failure category. Confirm that environment variables are available to the worker. Use a test endpoint and check provider logs if necessary. A checkpointer typically needs a `configurable.thread_id`. For a waiting [interrupt](interrupts.md), supply the expected JSON before the timeout.

## I see a graph but no model messages

Open [Prompts](graph.md#find-a-prompt-in-a-package) and search the **Source library** for a version or variable name. Use **Refresh** after adding a prompt file. The inspector can display templates even if the SDK supplies no model callbacks. Verify the selected Python environment and check whether your model call actually ran on the chosen route.

## The debugger does not stop

Install Microsoft Python Debugger in the workspace environment. Put a breakpoint on an executable line reached by the chosen input, save the file and use **Debug**. **Run** collects events without starting a debugger.

## Report a reproducible issue

[Open an issue](https://github.com/UnicoLab/traceotter-vscode/issues/new) with your OS, VS Code version, extension version, interpreter version and framework versions. Include a small key-free example, input, expected result and what appeared. Remove private document text, credentials, connection strings and personal paths.
