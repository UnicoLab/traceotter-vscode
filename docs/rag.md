# Evaluate retrieval

A search can find the right document and still leave it out of the prompt. This walkthrough isolates the step that pushed it below the cutoff.

## Reproduce the search

Choose **TraceOtter: Create Offline Example → SQLite retrieval and reranking**, save `research.py` and run `agent` with the following input. The [example source](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/research.py) uses a local in-memory SQLite FTS5 index and a scripted chat response.

```json
{"question":"How do I return a defective item?"}
```

In **RAG**, use the document stage selector to inspect the three batches.

| Stage | Expected result | What to check |
| --- | --- | --- |
| Chunks | 6 paragraphs from 3 policy pages | Expand `returns:1`. Look at its source, offsets and chunk index. |
| Retrieval | 4 candidates | A rental policy outranks the standard returns instructions. Find `returns:1` at rank 3. |
| Rerank | 2 documents | The example boosts warranty guidance and standard returns. `returns:1` now ranks second. |

[![Six chunks with paragraph offsets and document IDs](chunks.png)](chunks.png)

Filter by text, ID or metadata. Expand the reranked card and click **Open source chunk** to compare its original paragraph. That link requires a unique source match. In **Prompts**, check the context actually passed to the model. The two IDs should be `warranty:1` and `returns:1`.

## Score the same run

Choose **Add references** and paste the following JSON, then **Apply references**. You can also use **Open JSON file** with [examples/references.json](https://github.com/UnicoLab/traceotter-vscode/blob/main/examples/references.json) or expand individual cards and choose **Mark as relevant**.

```json
[
  {
    "query": "How do I return a defective item?",
    "relevant": ["returns:1", "warranty:1"],
    "k": 2
  }
]
```

At **Top 2**, retrieval includes one of the two relevant IDs. Reranking includes both. Recall rises from **50% to 100%**. Change the cutoff without invoking the agent again. At `k=3`, a two-item rerank with two hits has 100% recall and 67% precision.

[![Rank movement and the measured improvement in recall at two](rag.png)](rag.png)

### Read the metrics

| Metric | Calculation for this query |
| --- | --- |
| Precision@k | Distinct relevant IDs in the first k positions divided by k, even when fewer results came back. |
| Recall@k | Distinct hits divided by the number of unique relevant IDs in the reference row. |
| RR@k | One divided by the rank of the first hit by k, or zero when there is no hit. |
| nDCG@k | Each first hit contributes `1 / log2(rank + 1)`. Divide the sum by the best possible discounted gain at k. |

Judgments are binary. A duplicate ID gets credit once. The optional `answer` string enables an exact comparison after trimming outer whitespace. A correct document rank alone cannot establish whether a generated answer is faithful.

### Understand missing scores

- The order follows the returned document sequence. Provider scores keep their original units. Smaller [SQLite FTS5 BM25](https://www.sqlite.org/fts5.html#the_bm25_function) values rank higher. A missing provider score stays missing.
- Each query must exactly match one reference string, including case and punctuation. Combine relevant IDs into one row per query. Supply strings or numbers for IDs and an optional integer `k` between 1 and 100.
- Reference files must fit within 1 MiB and contain at most 5,000 queries. Closing the panel discards the labels. Keep your original JSON file for repeatable comparisons.
- Reference metrics require at least one relevant ID and a complete captured top k with usable IDs. A genuinely short result list can still be scored. A truncated capture may leave the top k incomplete.
- Movement requires one earlier retrieval with the same query and overlapping IDs, or matching complete text digests for documents without IDs. When multiple searches match, inspect them separately.

## Check the failure path

Run with `{"question":"unicorns"}`. **Routes** should take `empty` to `ask_for_details`. Look for the empty retrieval warning. There is no rerank or model step on that path.

For your own pipeline, propagate stable chunk IDs through preprocessing and ranking. TraceOtter recognizes retriever callbacks, named document lists, chunk outputs and document/score pairs. If a custom driver hides a stage, [emit a document event](connections.md#custom-events).

## Check a result on every test run

In **Test Lab**, save a completed case and choose a reference from the last retrieval or reranking stage. Set the top K cutoff and rerun the case alongside your other requests. [Follow the ranked-document walkthrough](experiments.md#guard-a-retrieval-result) or [save the check in a JSON dataset](datasets.md#include-retrieval-evidence).
