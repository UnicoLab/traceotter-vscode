# Trust and data

TraceOtter runs local Python processes using your selected interpreter. Use trusted, file-backed workspaces. Review the project and its Python environment before running any code.

## What executes

| Action | Boundary |
| --- | --- |
| Preview | Runs the source reader with Python isolation and site startup disabled. Reads the open buffer, visible local imports and recognized nearby prompt files and explicit prompt sections in package settings without importing the project. |
| Architecture | Indexes local Python source and recognized package and pipeline declarations on demand. Links to neighboring prompt assets and documentation use filenames. |
| Deployment | Reads saved Python and selected packaging files in the chosen package. Shows source symbols, local build inputs and configuration names. It never builds images or contacts identity services. |
| Load | Imports saved Python code, calls the selected factory if present and can compile a builder. Top-level statements can have side effects. |
| Run and Debug | Execute a new invocation. Models, tools and checkpointers can send data, spend money or modify systems. |
| Resume | Continues a waiting run. A LangGraph node can repeat earlier statements. |
| Test Lab | Comparisons stay in the panel unless you explicitly save a dataset or copy a report. Starting a suite invokes saved code with the selected inputs and config. |
| Replay | Navigates captured visits locally. |
| Stop | Terminates the local worker. External writes and provider requests may already have completed. |

Use disposable credentials and test resources. The worker inherits the environment. TraceOtter does not parse `.env` files. Project code may load its own configuration.

## What gets captured

TraceOtter has no telemetry service. Workers set `LANGSMITH_TRACING` and `LANGCHAIN_TRACING_V2` to false. Your application, SDKs and providers can still transmit or persist data. Debug inputs use a private temporary request file removed on read. The worker streams bounded events through a second file in the same private directory. TraceOtter removes the directory when the session ends. An abrupt crash can leave temporary files behind.

The inspector can show prompts, state, retrieved text, tool arguments, errors, model output and source locations. Structured credentials and common token or URL patterns are masked on a best-effort basis. Review the actual text before sharing screenshots, debug output or issue reports.

**Test Lab** stores up to 200 cases, a pinned trace and optional suite baselines. A case retains the original input and runnable configuration in the webview, including sensitive values entered by the developer. Budget limits, route rules and expected outputs stay in the webview. A metrics report uses numbered rows, statuses and numeric measurements. Copying is explicit. Review the report before sharing. The footer opens external links only when you follow them.

**[Dataset files](datasets.md)** are written only after an explicit save. The guided editor creates `datasets/` at the workspace root on the first project save. In a standalone file it uses the Python file’s folder. **This panel only** keeps a point in memory. **Browse project** lists TraceOtter filenames in `datasets/` and loads the one you choose. You can also use VS Code’s file picker to open or export files in other locations. Review the original inputs, expectations, notes and checks. Pinned results and model answers can be included by choice. Files exclude runnable config. Treat an imported dataset as untrusted input. Review it before applying and executing it. You can apply an edited dataset without saving it. Clearing panel memory does not remove files.

**Clear** in Trace drops recorded calls and submitted test cases. The extension keeps the original form values in panel memory for reruns. Expected outputs stay in the webview and are never passed to Python. **Copy** writes the displayed snapshot to the clipboard when available. Refreshing, editing source or starting another run replaces the latest trace. Reference judgments stay in the open panel and are never passed to the agent. Close the panel to discard form values and labels. External data stores and files you saved remain independent.

## Capture limits

| Item | Limit |
| --- | --- |
| Serialized request including input and config | 2 MiB |
| Recorded calls | First 750 |
| Worker protocol output | Run stops above 24 MiB. Debug stops recording further calls at that threshold and still attempts to return the final output. |
| Source library | Up to 80 templates, 12,000 characters each and 96,000 characters combined |
| Documents | First 100 per batch |
| Document previews | Up to 6,000 characters per item and 84,000 per batch |
| Reference file | 1 MiB and up to 5,000 queries |

Oversized values may be shortened. Reduce the input, requested result count or recursion limit when investigating a truncated trace. [Troubleshooting](troubleshooting.md) covers missing events and failed runs.
