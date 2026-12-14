# Pause and resume a run

A LangGraph interrupt asks for a decision from outside the graph. Use a Python breakpoint when you want to examine a stack frame instead.

## Try both decisions

1. Choose **TraceOtter: Create Offline Example → Human approval**. Save [approval.py](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/approval.py).
2. Select **Run**, enable **Pause for LangGraph interrupts** and supply `{"request":"Publish the new product note"}`.
3. Read the draft in the interrupt panel. Enter the JSON boolean `true` and choose **Resume**. Follow the `accept` branch to “Draft approved locally.”
4. Start a new run and resume with `false`. Follow `decline` to “Draft held for review.”

[![The pending approval and JSON resume controls](approval.png)](approval.png)

Use a boolean without quotes. The string `"false"` fails this example’s type check.

## Run your own interrupt

Compile your graph with a checkpointer. With interrupt handling enabled, TraceOtter adds a temporary thread ID if you omit one. To select a persistent thread, open **Runnable config** and enter an ID you control.

```json
{"configurable":{"thread_id":"manual-review-01"}}
```

The worker remains alive while you decide. A single interrupt accepts a non-null JSON value that matches your graph’s contract. For simultaneous interrupts, pass a map using the actual interrupt IDs as keys.

```json
{"first-interrupt-id":true,"second-interrupt-id":false}
```

## What survives a stop

A resumed node can execute statements before `interrupt()` again. Make writes idempotent and use test tools. The [LangGraph interrupts guide](https://docs.langchain.com/oss/python/langgraph/interrupts) explains replay behavior.

The default 180-second timeout includes waiting. Adjust [agentGraph.timeoutSeconds](settings.md) before the run if you need more time. **Stop run** terminates the worker and its in-memory checkpointer. Persistent checkpointers can retain the thread and external actions can remain in effect.
