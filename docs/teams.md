# Follow agent handoffs

Use **Agents** to see the roles declared in source. Use **Nodes** for the framework’s expanded graph after loading. Open **Routes** after a run and select a handoff to inspect the actual tool call. This helps distinguish a declared specialist from one that received a task.

## Prepare the examples

Install only the optional packages you plan to use in your selected environment. The full set is shown here.

```sh
python -m pip install deepagents langgraph-swarm langgraph-supervisor
```

Each example is in **TraceOtter: Create Offline Example**. Use the suggested input or a single chat message.

```json
{"messages":[{"role":"user","content":"Please help."}]}
```

## Deep Agents

Open **Deep Agents**, run the lead agent and select the `task` call. Read `subagent_type` and `description` in the arguments. The lead asks `policy-expert` about the coverage period. Compare the specialist’s answer with the lead’s summary. Both should report two years.

[![A task delegated to the policy expert with its arguments in Routes](deep_agent.png)](deep_agent.png)

See [the example](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/deep_agent.py) and [Deep Agents subagents](https://docs.langchain.com/oss/python/deepagents/subagents).

## Swarm

Open **Swarm**. The first active agent is `reception`. Follow `transfer_to_billing` in **Routes**, then inspect `active_agent` in the result. It should be `billing`. The invoice answer comes from that second agent.

[![Reception hands an invoice request to billing](swarm.png)](swarm.png)

See [the example](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/swarm.py) and [LangGraph Swarm](https://github.com/langchain-ai/langgraph-swarm-py).

## Supervisor

Open **Supervisor** and follow `transfer_to_reviewer`. Check the reviewer’s response and return to the supervisor’s final message. Filter **Trace** to tools if you want to separate the transfer from the surrounding model calls.

[![The supervisor assigns a record to a reviewer](supervisor.png)](supervisor.png)

See [the example](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/supervisor.py) and [LangGraph Supervisor](https://github.com/langchain-ai/langgraph-supervisor-py).

## Custom teams

The source view infers membership from visible declarations. Dynamic roles and middleware can change the runtime graph. Role attribution depends on callback metadata. TraceOtter recognizes delegation arguments and tool names such as `transfer_to_*`, `handoff_to_*` and `delegate_to_*`. If a tool uses a different convention, inspect its raw call and child events in **Trace**.
