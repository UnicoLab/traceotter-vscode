# Trace a graph

Start with **TraceOtter: Show Agent Graph** in a Python editor or its Explorer context menu. A graph may contain cycles. A retry appears as another visit to the same node.

For agents defined inside classes or built by a host, [explore the package and its call graph](architecture.md).

## Choose a target

Select a symbol in the toolbar if a module has multiple graphs. In **Run**, you can enter a module variable such as `agent`, a runnable such as `chain`, or a zero-argument factory such as `build()`. Async factories work too. Wrap a constructor that needs parameters in a function in your project.

```python
from my_project import make_agent

def build():
    return make_agent(environment="test")
```

Keep script entry points under `if __name__ == "__main__":` so loading the module won’t launch a second run.

| Control | What happens |
| --- | --- |
| Source preview | Reads the current editor buffer and directly imported local functions in isolated Python. Check **Problems** for visible duplicate or missing nodes. |
| Load | Imports the saved module, calls the selected factory if present and inspects [the runnable graph](https://reference.langchain.com/python/langchain-core/runnables/base/Runnable/get_graph), schemas and visible subgraphs. Compiles an uncompiled builder. |
| Run | Invokes saved code in a fresh worker and streams callback events and process measurements. **Stop** interrupts the worker. |
| Debug | Starts a separate Python debugger session with your input and breakpoints. |
| Replay | Walks previous visits using the recorded calls. It makes no new model calls. |
| Refresh | Clears the latest trace and returns to source preview. |

## Run with the right input

Input accepts any JSON value. A chat agent often expects a list of messages inside an object.

```json
{"messages":[{"role":"user","content":"Track my order"}]}
```

Open **Runnable config** to supply a separate JSON object, for example to select a checkpoint thread and cap recursion. TraceOtter manages callbacks. Leave `callbacks` out of the config.

```json
{"configurable":{"thread_id":"local-demo"},"recursion_limit":25}
```

A persistent checkpointer can reuse prior state for the same thread. Use a fresh thread ID for an independent experiment.

## Connect a prompt to a state update

Open [Support workflow](start.md). Select `draft_reply` and click its line number to open the definition. Moving the editor cursor inside another recognized function also selects its node.

1. In **Node**, check the signature, model, input fields and outgoing edges.
2. In **State**, select `policy` to highlight where it’s written and read. Source analysis infers these relationships from syntax.
3. In **Prompts**, compare the template with the rendered system and human messages. Look for an empty variable, the wrong policy or a stale question.
4. In **Trace**, filter by model, select a call and check the response. Follow its parent visit to compare input with the update the node returned. Reducers may merge the update into a different final state.

[![Prompt template, rendered messages and model response](prompts.png)](prompts.png)

[![The second draft changes the reply and the attempt counter](trace.png)](trace.png)

## Follow the actual route

Dashed edges show possible conditional branches. Selection also highlights edges, so check the evidence label in **Routes** before drawing a conclusion.

| Evidence | Interpretation |
| --- | --- |
| Returned | A router returned a matching decision or the call exposed `Command.goto`. |
| Inferred | The next observed step identifies an unambiguous transition. |
| Unknown | Events leave multiple possibilities, as in some parallel branches, or no destination was visible. |

[![Review decisions and evidence for the retry path](routes.png)](routes.png)

Use the visit chips below the canvas to jump between repeated nodes, or the slider and arrows to inspect nested calls. **Trace** lists calls in start order. **Result** returns to the final output. Review this run before editing the source or starting another one.

[![Calls in start order alongside the graph and playback controls](timeline.png)](timeline.png)

## Stop inside Python

Install [Microsoft Python Debugger](https://marketplace.visualstudio.com/items?itemName=ms-python.debugpy). Set a breakpoint on the `return` inside `classify`, select **Debug**, and confirm the same input. Inspect `question` in **Variables** and step through the branch. Use VS Code’s **Stop** to end the session. A debug launch executes code again, so use test tools for side effects.

## Navigate a large graph

Drag to pan, scroll to zoom, or use **Fit graph**. Search by node, field, prompt or tool. Press **Enter** or **Shift+Enter** to move between matches. Use **Switch layout direction** for wide graphs. Drag the divider to resize the inspector or double-click it to reset. Hide the inspector temporarily on a narrow screen. The canvas respects reduced-motion preferences.

[![The graph open beside a narrow editor](narrow.png)](narrow.png)
