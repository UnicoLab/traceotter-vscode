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

**Fields** uses available type hints to build the form. Switch to **JSON** for any JSON value. You can also [check expected outputs and rerun a case](testing.md). A chat agent often expects a list of messages inside an object.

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

## Find a prompt in a package

Open **Prompts** and scroll to **Source library**. Search for a version, placeholder or phrase. Expand a result and choose **Open source** to jump to its declaration. Where a local method or a literal prompt key links a node to a template, its node link opens the relevant part of the graph.

The preview looks for prompt constants, common LangChain constructors and local files such as `prompts.json`, `prompts.yaml` explicit prompt sections in package settings, and text or Jinja templates in a neighboring `prompts/` folder. The YAML reader handles simple mappings and block strings. Dynamic lookups, includes and complex YAML can require manual inspection.

A template in the library may be a fallback or one of several versions. **Model calls** shows messages seen by compatible callbacks, including nested LangChain models when their SDK preserves the callback context. An external prompt service or a model client without callbacks can leave this section empty.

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

TraceOtter follows active nodes and shows the paused line with the latest captured input in **Trace**. Choose a visit to inspect it, then use **Follow live** to resume following the current step. Outputs and state changes arrive at callback boundaries. VS Code’s **Variables** view shows live locals between those events. Pauses count toward debug durations, so use a separate **Run** for performance measurements.

[![TraceOtter paused on classify with a captured input beside the active node](debugging.png)](debugging.png)

Choose **Add breakpoint** on a recognized node to set one from the graph. The live stream applies to sessions started with TraceOtter’s **Debug** action. [Host-managed applications](architecture.md#follow-an-agent-that-needs-a-host) can require their own launcher.

## Navigate a large graph

Drag to pan, scroll to zoom, or use **Fit graph**. Search by node, field, prompt or tool. Press **Enter** or **Shift+Enter** to move between matches. Use **Switch layout direction** for wide graphs. Drag the divider to resize the inspector or double-click it to reset. Hide the inspector temporarily on a narrow screen. The canvas respects reduced-motion preferences.

[![The graph open beside a narrow editor](narrow.png)](narrow.png)
