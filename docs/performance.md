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

## Trace slow code to its source

The **Visit timeline** places up to 20 captured visits on the same time axis. Click a bar to inspect its input and result. **Slowest visits** ranks individual calls. Use **Node** to see a step in the graph or select a line number to open its definition.

Enable **Profile Python methods and allocations** in **Run** for the **Project methods** list. Select a method to open its definition. A node link appears when a visible node covers the same source location. Compare the method with its nested model or retriever calls in **Trace**.

[![Project methods ranked by measured time with line and node links](methods.png)](methods.png)

The profiler records up to 30 slow methods by total elapsed time across observed intervals. Each coroutine or generator resume starts a new interval. The measurement includes nested calls and blocking work, and excludes time while an await is suspended. It covers the Python worker and newly created Python threads when profiling hooks are available. Existing profilers, subprocesses and native code can limit coverage. Avoid adding method times together.

## Investigate retained memory

1. Run the same case again with **Profile Python methods and allocations** enabled. This adds [tracemalloc](https://docs.python.org/3/library/tracemalloc.html) overhead. Keep the ordinary run as the timing baseline.
2. Follow the traced heap around expensive visits. Compare the peak with the final delta.
3. Click a retained allocation to open the corresponding project line. TraceOtter compares snapshots around invocation and filters to project files.
4. Repeat with a smaller batch or a bounded loop. A cache, the final result and callback bookkeeping can all retain objects. Check whether growth tracks useful output or unnecessary copies.

A fresh worker starts for each run. To investigate growth across requests in a long-lived service, reproduce several iterations inside a single test target. Whole-process measurements cannot isolate native allocations belonging to a single concurrent node.

## Set alert thresholds

The defaults flag calls over 2,000 ms and traced heap growth over 16 MiB. Adjust `agentGraph.slowCallMs` and `agentGraph.heapGrowthMiB` in [settings](settings.md). Use zero to disable the corresponding alert. Heap growth requires allocation tracing.
