# Commands and settings

Open the Command Palette with **Ctrl+Shift+P** or **⇧⌘P** and type **TraceOtter**. Command IDs and settings keep the original `agentGraph` prefix for compatibility.

## Commands

| Command after “TraceOtter” | ID | Use |
| --- | --- | --- |
| Show Agent Graph | `agentGraph.open` | Preview the selected Python file. |
| Explore Agent Architecture | `agentGraph.architecture` | Search packages and navigate local dependencies. |
| Open Agent from Workspace | `agentGraph.pick` | Find indexed targets, prioritizing `langgraph.json`. |
| Create Offline Example | `agentGraph.example` | Save a runnable starter in your project. |
| Load Runtime Graph | `agentGraph.load` | Import a saved module and inspect its graph. |
| Run with Trace | `agentGraph.run` | Invoke a target with JSON input and optional config. |
| Debug with Breakpoints | `agentGraph.debug` | Launch Microsoft Python Debugger. |
| Toggle Automatic Graph Preview | `agentGraph.toggleLive` | Open previews for recognized Python files automatically. |

## Settings

Open **Settings** and search for `@ext:UnicoLab.agent-graph-studio`. Each setting can be scoped to a workspace folder.

| Setting | Default | Details |
| --- | --- | --- |
| `agentGraph.pythonPath` | Empty | Executable path. Supports `${workspaceFolder}`. |
| `agentGraph.autoShowGraph` | `true` | Automatically preview recognized Python agents. |
| `agentGraph.timeoutSeconds` | `180` | Between 1 and 3,600 seconds. Applies to Load and Run, including interrupt waits. |
| `agentGraph.slowCallMs` | `2000` | Alert above this many milliseconds. Zero disables the alert. |
| `agentGraph.heapGrowthMiB` | `16` | Alert above this many MiB of traced heap growth. Zero disables the alert. |

A macOS or Linux workspace might use these values in `.vscode/settings.json`.

```json
{
  "agentGraph.pythonPath": "${workspaceFolder}/.venv/bin/python",
  "agentGraph.autoShowGraph": true,
  "agentGraph.timeoutSeconds": 300,
  "agentGraph.slowCallMs": 1500,
  "agentGraph.heapGrowthMiB": 32
}
```

For Windows, use `${workspaceFolder}/.venv/Scripts/python.exe`. With no override, TraceOtter checks for the nearest nested `.venv` between the active file and the workspace root, then tries the selected Microsoft Python environment, the workspace `.venv` and finally `python3` on PATH (`python` on Windows).

## View controls

TraceOtter follows the VS Code theme. Use the canvas controls to fit the graph, change direction and hide the inspector. Search matches by pressing **Enter** or **Shift+Enter**.

[![Reviewing a node in the light VS Code theme](light.png)](light.png)

See [trace controls](graph.md), [data limits](privacy.md) and [common fixes](troubleshooting.md).
