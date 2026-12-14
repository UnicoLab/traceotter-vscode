# Test Lab

Two answers can look equally convincing even when one bypassed a required step. Use **Test Lab** to compare two executions of the same target, then turn the behavior you want into repeatable checks in this VS Code panel.

For reusable business examples, JSONL, YAML and JSON files, reviewer feedback and comparisons across full runs, [build a project dataset](datasets.md).

**Starting with a question?** [Create a data point](datasets.md#create-a-data-point) without running the agent. **Already have a result?** Choose **Trace → Create from trace** to check the original request and adjust the expected response before saving.

## Catch a route change in two runs

1. Choose **TraceOtter: Create Offline Example → Support workflow**. Save the file. [Set up the interpreter](start.md) if this is your first run.
2. Select **Run** and submit `{"question":"Can I return my order?"}`. The agent looks up the policy and reviews its draft twice.
3. In **Trace**, choose **Pin baseline**. Return to **Trace → Save case**. Call the case *Returns*, choose `review` under **Must visit**, and select **Save**.
4. Select **Run** again with `{"question":"Help with a delivery"}`. In **Trace**, select **Compare runs**.

[![A route split at visit two changes lookup_policy to handoff. The graph outlines changed nodes.](compare.png)](compare.png)

The first visit, `classify`, produced a different topic. The second visit took a different branch. Amber outlines mark nodes with changed input or output and nodes added or skipped. Expand **Changed fields** or **Visit inputs** to inspect exact paths, then click a current visit to see its call in **Trace**. A skipped visit has no current call.

**Compare** shows current values and their changes from the baseline. Expand sections for the final output, request, model names, model inputs, tools and document stages when they differ. Check the input first. A different question can explain a different route without any source change. For a code comparison, keep the same request, pin the first result and save your changes before rerunning.

### How visits align

TraceOtter matches recorded visits by agent, kind, name and occurrence. It sorts consecutive parallel node callbacks under the same parent and step by name. When graph events are unavailable it uses observed chain, model, tool and retriever calls. Recording order can still vary for concurrent or nested runs. A split is the first difference in that observed sequence. It does not prove a specific routing condition. Check [Routes](graph.md) for branch evidence.

The panel shows the first 100 visit rows and up to eight changed paths per section. Comparisons use captured values subject to masking, truncation and callback coverage. For full context, inspect the captured outputs below the comparison.

## Run a regression suite

1. Choose **Trace → Result** if a call is selected. Choose **Save case** for the delivery run. Set **Must avoid** to `handoff` to deliberately catch an escalation.
2. Under **Test Lab → Cases**, choose **Run suite**. Check the target and list of cases before choosing **Start suite**.
3. The returns check passes. The delivery check fails with **Unexpected visit · handoff**. Expand **Captured output** to read the response. Open **Edit checks**, change **Must avoid** to **None**, set **Must visit** to `handoff` and run the corrected case.

[![Two local cases, one forbidden handoff, latency and all five nodes visited](lab.png)](lab.png)

Expand the coverage count to find unvisited nodes and jump to them. It combines distinct recorded node IDs across the latest case results for this target. It excludes graph endpoints and hides the count when no callbacks map to nodes. Exercising every node can still leave branches or loop conditions untested.

| Check | What passes |
| --- | --- |
| Output | Match the captured output exactly, keep a [selected-field expectation](testing.md), or check completion and the other rules. Use stable fields for nondeterministic answers. |
| Answer contains | Match a case-sensitive phrase in a string output or choose a top-level string field. |
| Must visit / Must avoid | A named visit appears at least once or is absent from the observed visits. |
| Max duration | Agent invocation time stays at or below the millisecond limit. Interpreter startup is separate. |
| Max tokens | The sum of reported model tokens stays within the limit. Missing or partial usage gives **Incomplete**. A measured zero counts. |
| Required document | A document ID or digest appears within the first K results of the final captured retrieval or reranking stage. |

A failed rule takes precedence over missing measurements. A run interrupted before completion is **Incomplete**. A worker error or **Stop** ends the queue. Completed cases retain their latest verdicts. A source refresh invalidates verdicts and keeps case definitions and the pin.

## Guard a retrieval result

Choose **SQLite retrieval and reranking**, run the default question and choose **Save case**. Select `id:returns:1` as **Required document** and enter `2` for **In final top K**. The returns passage starts at rank three and finishes at rank two. Run this case, then change the cutoff to one and run it again to see the failure.

[![Saving a test that requires the returns document in the top two results](ranking.png)](ranking.png)

This check uses the last recorded retrieval or rerank, even when the agent issued several queries. Missing stages and insufficient captured ranks are **Incomplete**. A captured empty result fails the check. Open [RAG](rag.md) for per-query judgments, rank movements, recall and nDCG.

## Keep the evidence local

- **Run** beside a case reruns only that case. **Open input** restores its original JSON and config in the normal run form. Edit the values and save a new case to keep both versions.
- The panel holds one trace baseline and up to 200 cases across targets. The Dataset view also supports a suite baseline per target. Cases retain their original inputs and config in memory. **Clear lab** removes cases and the pin. **Clear** in Trace also clears the current run and input drafts. Close the panel to discard the session. Files explicitly saved through Dataset remain on disk.
- Suite runs invoke saved project code sequentially, with profiling and interactive resumes off. Each run can contact real services, incur charges or change data. Reusing a configured thread ID can reuse external state. [Review the execution boundaries](privacy.md).
- **Report** previews a Markdown table with numbered cases, status, duration, token count and visit count. **Copy Markdown** copies that table. It omits names, paths, prompts, inputs, outputs, configuration and error text. Review the numbers before sharing.
