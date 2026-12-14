# Test structured inputs and outputs

Use **Run** to try an input, check part of the response, and repeat the same case after changing one field. **Debug** opens the same form and follows the invocation through Microsoft Python Debugger.

Want to compare two executions or run several saved requests? [Open Test Lab](experiments.md) or [import a project dataset](datasets.md).

## Try a nested request

Choose **TraceOtter: Create Offline Example → Typed trail search** and save [trails.py](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/trails.py). This example uses a LangChain runnable and two Pydantic models. Everything runs locally.

1. Select **Run**. Under **Input**, enter `lighthouse` for `query`. Expand `filters` and set `terrain` to `coast`.
2. Enter `9` for `hours` and confirm. The editor points to `$.filters.hours` because the walk must take at most eight hours. Change it to `4`.
3. Enable **Check expected output**. Keep **Only these fields**, add `total` and enter `1`. Select **Run agent**.

[![A request for a four-hour coastal walk with an expected total of one match](structured.png)](structured.png)

The **JSON** tab accepts the equivalent request.

```json
{
  "query": "lighthouse",
  "filters": { "terrain": "coast", "hours": 4 }
}
```

## Investigate a difference

The report contains **two** walks. **Trace** marks the difference at `$.total`. Expand `matches` to see the duration of each walk. The shorter path takes two hours, while the loop takes three.

[![The expected count differs from the returned count. Expandable rows show both trails.](output.png)](output.png)

Choose **Edit & rerun**. Change `hours` to `2` and run again. The selected-field check now passes. Choose **Use as expected** to set the current captured response as the baseline for an exact comparison. Review it before rerunning.

| Mode | What passes |
| --- | --- |
| Only these fields | The expected keys match at every object level. Additional object keys are ignored. Lists must have the same length and order. |
| Exact match | Every JSON key and value matches. Object key order is irrelevant. List order matters. |
| Check disabled | Trace shows the output without a verdict. |

A missing key differs from an explicit `null`. A Boolean differs from a number. The verdict compares the **captured JSON**, which may contain masked or shortened values. A passing check cannot establish equality of hidden data. For generative answers, check stable fields such as a route or status.

## Use your own schema

- **Fields** uses available Python annotations, including nested Pydantic models, typed dictionaries, lists, optional fields and literal choices. Select a plus control to include an optional field. Removing it lets Python apply its default. For dictionaries, add a key and enter its value as JSON when the type is unknown.
- **Inferred keys** come from dictionary accesses in input adapters. They can represent alternatives. Start with the keys your entry point actually consumes.
- **Load** asks a trusted runnable for runtime schemas. It imports your code and may call a factory. Choose it when annotations are incomplete. TraceOtter expands bounded local schema references and never retrieves remote schema URLs.
- **JSON** handles complex unions, dynamic keys and large values. Use this view to bypass form hints. The Python target remains responsible for complete validation.
- A directly annotated Pydantic parameter on a runnable’s invocation method or standalone `RunnableLambda` receives a validated model. Graph state, ordinary dictionaries and SDK-managed inputs retain their usual wire format. A schema alone does not force conversion.

## Follow state across visits

In **Support workflow**, run the default question. Open **State → Changed** and select `attempts`. The two visits to `draft_reply` leave different values. Select the visit to inspect its full input, returned update and nested calls. **This node** narrows the list to the current selection. The graph highlights inferred readers and writers.

[![The attempts field changes across two visits to the draft node](state.png)](state.png)

Trace uses colored, expandable objects and arrays. Choose **JSON** to see a formatted snapshot, or **Copy** to copy it. Where clipboard access is unavailable, the text is selected for manual copying. Large lists load in groups. The final state may include changes from a graph reducer after a node returned.

Submitted cases stay in the open panel, separately for each target. Expected values stay in the webview. **Clear** in Trace drops recorded calls and saved cases. Read [trust and data](privacy.md) before sharing any output.
