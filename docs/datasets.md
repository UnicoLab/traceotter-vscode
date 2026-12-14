# Build a project dataset

A useful evaluation starts with questions real users ask. Agree on the evidence a good answer must contain, the actions the agent must take or avoid, and the behavior that would make a reviewer reject it. Keep examples under version control when they are safe to share.

**Test Lab → Dataset** accepts YAML and JSON. You can start with one run, work with a business reviewer in a text editor, or import cases prepared by another tool. Loading a file never starts a run.

## Try it in five minutes

1. Create the offline **Support workflow** example in a trusted folder. [Follow the quickstart](start.md) if needed.
2. Open **Test Lab → Dataset → Try support dataset**. Inspect the two questions below. Select **Apply to panel** to replace the current target’s cases.
3. Choose **Run suite**. Name the run *Reviewed questions*, review the target and select **Start suite**. Both cases should pass.
4. Choose **View dataset results → Pin suite baseline**. In **Edit / export**, change the first question to *Can I exchange a gift?* Leave the ID and checks unchanged. Apply and run the suite again with the label *Exchange question*.
5. Choose **Compare suite results**. The first case now goes to a specialist. Open **Answer changes** to see how its topic, policy and reply changed.

[![Comparing two named runs. The pass rate drops from 100% to 50% and the changed answer is expanded.](suite.png)](suite.png)

This exercise changes a question to demonstrate the comparison. To measure a prompt change, keep the dataset fixed, pin the initial results and edit the prompt in the agent project. Save the code, refresh the preview if needed and run the **same full suite**. Use **Override runnable config for this run** for parameters your runnable supports. The object replaces the full saved config for each case during that run. It does not update model settings unless your code uses those configurable fields.

## Agree on a small contract

[Download the support dataset](https://raw.githubusercontent.com/UnicoLab/traceotter-vscode/main/examples/support.traceotter.yaml) or paste a document like this in **Dataset → Paste data**.

```yaml
version: 1
name: Customer support
cases:
  - id: return-window
    name: Explain the return window
    notes: Mention the deadline and use a reviewed response.
    input:
      question: Can I return my order?
    expected:
      topic: returns
      approved: true
    match: subset
    checks:
      mustVisit: review
      mustAvoid: handoff
      field: reply
      contains: "30 days"
```

Use stable, unique string IDs. Quote values like `"001"`. Reordering the rows will keep comparisons aligned. A case needs an `input`, which can be a string, object, array, number, boolean or null. Add a readable `name` and reviewer `notes` when helpful.

| Field | How to use it |
| --- | --- |
| `expected` | Compare a structured answer. With `match: exact` (the default), all fields and array positions must match. |
| `match: subset` | Require the named object fields. Arrays still compare in full. |
| `checks.contains` | Require a case-sensitive phrase in a string output. Use `checks.field` to select one top-level string field. |
| `checks.mustVisit` and `checks.mustAvoid` | Name the required and forbidden recorded steps. |
| `checks.document` and `checks.topK` | Require a document ID or `hash:…` within the final retrieval or reranking cutoff. The default cutoff is two. |
| `checks.maxMs` and `checks.maxTokens` | Provide whole-number budgets. Unavailable measurements produce an incomplete check. |

Without an expectation or any checks, a case only tests completion. Exact comparison can be brittle for generated prose. Start with a structured field, a key phrase or a reference document, then have a reviewer read the answer. Passing these rules does not establish semantic correctness.

## Include retrieval evidence

Open the **SQLite retrieval and reranking** example and try this JSON dataset against that target. The relevant passage must reach the top two and the answer node must run.

```json
{
  "version": 1,
  "name": "Policy evidence",
  "cases": [
    {
      "id": "defective-return",
      "input": { "question": "How do I return a defective item?" },
      "checks": { "document": "id:returns:1", "topK": 2, "mustVisit": "answer" }
    }
  ]
}
```

For several queries or graded judgments, inspect [the RAG panel](rag.md) separately. A dataset check uses the final recorded ranking for that case.

## Review and grow the dataset

- Use **Cases → Needs review** to focus on failures and incomplete measurements. Expand a captured output. **Review answer** lets you write notes and optionally replace the expected value with that exact answer. Changing the expectation clears the verdict. Run again to check it.
- Use **Save case** on a completed trace to add an example. Check the original request, especially when it came from live data.
- **Dataset → Edit / export** opens a preview. Choose YAML or JSON. **Save file…** opens VS Code’s file picker in the project folder. Use a name like `tests/support.traceotter.yaml`. Save writes a file. **Apply to panel** updates the cases in memory. Use both actions to save edits and work with them immediately.
- Reopen a reviewed or externally expanded file with **Open file…**. The dataset replaces the selected target’s case list when applied. Validate new IDs, review any generated expectations and rerun. TraceOtter does not generate training examples or train a model.

[![Reviewing a versioned YAML dataset before applying or saving it](dataset.png)](dataset.png)

## Interpret a comparison

**Pin suite baseline** stores an entire completed suite. The separate [Pin baseline](experiments.md) action compares individual traces. A full suite records the run label, pass rate and mean measured duration. The panel keeps the last 12 full-run summaries. Running one case from a larger list updates that case only. Rerun the whole dataset for a new comparison.

**Regressed** means pass to fail. **Fixed** means fail to pass. Incomplete transitions stay uncertain. Changed captured answers can still pass. New and removed IDs are shown separately. Percentages include all rows in each run, so compare like-for-like questions and checks before attributing a change to the agent. Repeat noisy runs. Changes in retrieval, external state, model versions and timing can all affect results.

## File and privacy boundaries

- A panel accepts up to 200 cases in total. A file can be up to 2 MiB. Use one YAML document or one JSON object. Keys must be strings. The loader rejects duplicate IDs, unknown fields, YAML aliases, anchors and explicit tags. No Python path, callback or invocation target comes from a dataset.
- Datasets include inputs, notes, expectations and checks. They omit runnable config. **Include pinned results and answers** adds a baseline for comparison in a later session. That option can include sensitive model outputs. Review the entire file before saving or committing it. Format conversion can remove comments.
- **Apply to panel** resets case configs to empty objects. Starting a suite can call external services and affect real data. Test against a sandbox. **Stop** cancels the current worker and remaining cases. Clearing the panel leaves saved files untouched.
- For sharing counts and timings without text, use **Cases → Report**. [Review the data boundaries](privacy.md).
