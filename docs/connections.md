# Inspect connections and integrations

Run **SQLite retrieval and reranking** and open **Resources**. Find the database declaration and the recorded SQLite handle. The first tells you where the project configures a resource. The second shows that the worker opened a handle during this run.

[![SQLite resources, environment information and runtime packages](resources.png)](resources.png)

## Read the evidence

- **Source** can reveal databases, vector stores, embedders, splitters, models, retrievers, loaders and checkpoint stores. Select a line number to inspect the declaration.
- **Environment** reports whether variables identified in source are present after loading. An unset optional variable might have a fallback. A variable’s presence says nothing about whether a provider will accept the credential.
- **Runtime** reports package versions and observed events. TraceOtter observes Python SQLite handle creation. A handle alone cannot tell you whether the subsequent query succeeded.
- **Diagnostics** groups recognized authentication, connection, timeout, rate limit and memory errors. Open the warning button, then locate the failing call in **Trace** to check its input and error.

TraceOtter does not probe services, issue test queries or validate access tokens. For a live database, reproduce the problem against a disposable test instance.

## Custom events

If a library hides its operations, emit [LangChain custom events](https://reference.langchain.com/python/langchain-core/callbacks/manager/dispatch_custom_event) inside a traced runnable. These helpers show where to place events in your own implementation.

```python
from langchain_core.callbacks.manager import dispatch_custom_event

def open_database(connect):
    try:
        db = connect()
    except Exception:
        dispatch_custom_event("agent_graph.connection",
                              {"driver": "Postgres", "status": "failed"})
        raise
    dispatch_custom_event("agent_graph.connection",
                          {"driver": "Postgres", "status": "opened"})
    return db
```

Report `closed` only after closing the connection. Driver names allow up to 60 ASCII letters, digits, spaces, dots, underscores or hyphens. Keep credentials, hosts and connection strings out of the driver name.

```python
def record_ranking(question, ranked_documents):
    dispatch_custom_event("agent_graph.documents", {
        "stage": "rerank",
        "query": question,
        "documents": ranked_documents,
    })
```

Call this after ranking with the original ordered list. Set `stage` to `chunks`, `retrieval` or `rerank`. Supply stable IDs and original scores on the documents. Preserve the query across stages for [rank comparisons](rag.md). Use one event per operation so repeated instrumentation won’t create ambiguous matches.
