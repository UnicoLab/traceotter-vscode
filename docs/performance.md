# Profile performance

Start with a fixed input and an ordinary **Run**. Open **Performance**, locate the slowest visit and inspect its child calls in **Trace**. A slow model, an expensive retriever and a graph that repeatedly calls a fast tool require different fixes.

[![A traced heap with slow visits and source locations for retained allocations](performance.png)](performance.png)

## Read the measurements

| Signal | How to use it |
| --- | --- |
| Elapsed time | Compare completed runs with the same input. Nested and concurrent calls overlap, so adding durations overcounts time. |
| CPU time | Compare whole-worker CPU time with elapsed time. A large gap can reflect waiting on a service. |
| Peak resident memory | The worker’s high-water mark where the platform exposes it. It can stay high after objects are freed. |
| Tokens | Sum of model calls that report usage. Check individual calls before estimating costs. |
| Context | Compare message count and text characters for the first input batch of each model call. Character count is only a proxy for context size. |

## Investigate retained memory

1. Run the same case again with **Trace Python allocations** enabled. This adds [tracemalloc](https://docs.python.org/3/library/tracemalloc.html) overhead. Keep the ordinary run as the timing baseline.
2. Follow the traced heap around expensive visits. Compare the peak with the final delta.
3. Click a retained allocation to open the corresponding project line. TraceOtter compares snapshots around invocation and filters to project files.
4. Repeat with a smaller batch or a bounded loop. A cache, the final result and callback bookkeeping can all retain objects. Check whether growth tracks useful output or unnecessary copies.

A fresh worker starts for each run. To investigate growth across requests in a long-lived service, reproduce several iterations inside a single test target. Whole-process measurements cannot isolate native allocations belonging to a single concurrent node.

## Set alert thresholds

The defaults flag calls over 2,000 ms and traced heap growth over 16 MiB. Adjust `agentGraph.slowCallMs` and `agentGraph.heapGrowthMiB` in [settings](settings.md). Use zero to disable the corresponding alert. Heap growth requires allocation tracing.
