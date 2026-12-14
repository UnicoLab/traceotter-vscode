# Build a project dataset

A useful evaluation starts with questions real users ask. Agree on the evidence a good answer must contain, the actions the agent must take or avoid, and the behavior that would make a reviewer reject it. Keep examples under version control when they are safe to share.

Open **Test Lab → Create data point** from the graph preview. You can build a dataset before the agent is ready to run. The same button is available under **Dataset**. Creating a point or opening a file never invokes the agent.

## Create a data point

Try this with **TraceOtter: Create Offline Example → Support workflow**. Save the Python file and open its graph. [Set up the preview](start.md) if needed.

### 1 · Input

Name the point *Review returns*. The editor suggests `review-returns` as its ID. Enter *Can I return an unused item?* in `question`. Keep IDs stable across edits so later runs can match the same examples.

[![Typed question, data point name and automatically generated ID](point-input.png)](point-input.png)

The inputs come from the selected target. Nested models, arrays and dictionary fields use the same editor as **Run**. Use **JSON** for a custom shape. An agent without a known schema also offers plain text. The wizard checks recognized constraints, including missing required keys and numeric limits.

### 2 · Expected output

Choose **Match selected fields**, add `topic` and type `returns`. Open **Routes, retrieval and budgets**. Under **Must visit**, select `review`. Set a maximum duration of `10000` ms and add a reviewer note explaining the policy.

[![Checking one returned field, a required graph visit and a time limit](point-expected.png)](point-expected.png)

For prose, choose **Look for a phrase**. Set **Output field** to `reply` if the agent returns an object. Leave it blank for a string response. For a RAG question, type the reference ID under **Required document** and set the cutoff. The wizard can also suggest IDs from the latest retrieval. If you only know the desired route, choose **Check behavior or completion only** and add that rule.

### 3 · Storage

Name the dataset *Support contract*. The preview shows the file that will be created. Choose **JSONL**, check **Add another after saving**, and select **Save data point**. TraceOtter creates `datasets/support-contract.traceotter.jsonl` in the active workspace folder. With a standalone Python file it uses the folder containing the file. No folder is created on cancel or when you choose **This panel only**.

[![Storage format, suggested project filename, preview and option to add another point](point-save.png)](point-save.png)

For the next point use *Is my parcel delayed?* and require `reply` to contain `specialist`. Saving to the same linked dataset includes both points. Choose **Run suite** when ready to test. [Download the finished JSONL example](https://raw.githubusercontent.com/UnicoLab/traceotter-vscode/main/examples/support.traceotter.jsonl).

| Start with | Choose |
| --- | --- |
| A question from a reviewer | **Cases → Create data point** |
| A request and response you just observed | **Trace → Create from trace** |
| A variation on an existing case | **Duplicate** and give the copy a new ID |
| A previously saved dataset | **Dataset → Browse project → Review file** |
| An external dataset | **Open file…** or **Paste data** |
| A point you want to keep private for now | **This panel only**, then **Save dataset** later if appropriate |

Project saves use lowercase letters, digits, hyphens and underscores in the filename and add `.traceotter.jsonl`, `.traceotter.yaml` or `.traceotter.json`. Click the linked filename to open it in VS Code. If a file changed on disk or has unsaved editor changes, review those edits and reopen it, or save a copy under a different name. A project update serializes the whole dataset and can remove comments and formatting.

## Choose a format

- **JSONL** keeps one case per line for evaluation scripts, line-by-line reviews and external augmentation. The picker also accepts `.ndjson`.
- **YAML** works well when business reviewers want to read and edit nested fields by hand.
- **JSON** keeps the entire dataset in a single object for other programs.

The JSONL loader accepts plain input and output pairs such as the two lines below. The `output` key is an alias for `expected`. Choose one per row. Missing IDs receive positional IDs like `case-1`. Assign durable IDs before reordering a dataset.

```jsonl
{"id":"return","input":{"question":"Can I return a gift?"},"expected":{"topic":"returns"},"match":"subset"}
{"id":"parcel","input":{"question":"Where is my delivery?"},"checks":{"field":"reply","contains":"specialist"}}
```

Every exported JSONL line contains a data point. The first includes a `_traceotter` object with the dataset name, version and optional pinned baseline. External tools can ignore that key. Blank lines are ignored and malformed JSON identifies its line number. For YAML or JSON use the versioned document shown below.

## Compare your first two runs

1. Create the offline **Support workflow** example in a trusted folder. [Follow the quickstart](start.md) if needed.
2. Start in a fresh panel. Open **Test Lab → Dataset → Try support dataset** and inspect the two questions. Select **Apply to panel**.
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

## Add a batch without losing your work

Use **Dataset → Paste more** or **Open file…** with an existing dataset. Choose **Add new IDs to current dataset**. The preview counts new and identical cases. Identical IDs with matching content are skipped. A conflicting ID stops the import until you rename or resolve it. Changes stay in the panel until you select **Save dataset**. Use **Replace current dataset** to switch datasets instead.

Expand **Dataset checks** to see repeated inputs, different rules for the same input, missing input fields or cases with no checks beyond completion. Select a suggestion to edit the point. Duplicate inputs can be intentional. The checks are advisory.

## Review and grow the dataset

- Use **Cases → Needs review** to focus on failures and incomplete measurements. Expand a captured output. **Review answer** lets you write notes and optionally replace the expected value with that exact answer. Changing the expectation clears the verdict. Run again to check it.
- **Save case** on a completed trace is a shortcut for adding an example to panel memory. **Create from trace** lets you change the input or expected answer and choose storage.
- Search three or more visible cases by name, ID, notes or input. **Rerun flagged** appears when only some cases need review. Check the selected cases before starting. Run the entire dataset again for a comparable suite snapshot.
- **Dataset → Edit / export** opens a preview. Choose JSONL, YAML or JSON. **Save file…** opens VS Code’s file picker in the project folder. Use a name like `tests/support.traceotter.yaml`. Save writes a file. **Apply to panel** updates the cases in memory. Use both actions to save edits and work with them immediately.
- Review any examples prepared by other tools before running them. TraceOtter evaluates examples and leaves model training and data augmentation to your own tools.

[![Reviewing a versioned YAML dataset before applying or saving it](dataset.png)](dataset.png)

## Interpret a comparison

**Pin suite baseline** stores an entire completed suite. The separate [Pin baseline](experiments.md) action compares individual traces. A full suite records the run label, pass rate and mean measured duration. The panel keeps the last 12 full-run summaries. Running one case from a larger list updates that case only. Rerun the whole dataset for a new comparison.

**Regressed** means pass to fail. **Fixed** means fail to pass. Incomplete transitions stay uncertain. Changed captured answers can still pass. New and removed IDs are shown separately. Percentages include all rows in each run, so compare like-for-like questions and checks before attributing a change to the agent. Repeat noisy runs. Changes in retrieval, external state, model versions and timing can all affect results.

## File and privacy boundaries

- A panel accepts up to 200 cases in total. A file can be up to 2 MiB. Use a single YAML or JSON document, or one JSON object per line for JSONL. Keys must be strings. The loader rejects duplicate IDs, unknown fields, YAML aliases, anchors and explicit tags. No Python path, callback or invocation target comes from a dataset.
- Datasets include inputs, notes, expectations and checks. They omit runnable config. **Include pinned results and answers** adds a baseline for comparison in a later session. That option can include sensitive model outputs. Review the entire file before saving or committing it. Format conversion can remove comments.
- Replacing the dataset resets case configs to empty objects. Adding new IDs preserves existing configs. Starting a suite can call external services and affect real data. Test against a sandbox. **Stop** cancels the current worker and remaining cases. Clearing the panel leaves saved files untouched.
- For sharing counts and timings without text, use **Cases → Report**. [Review the data boundaries](privacy.md).
