---
title: TraceOtter for VS Code
description: See which path a Python agent took, read its prompts and inspect retrieved documents in VS Code.
hide:
  - navigation
  - toc
  - title
---

<div class="ot-home" markdown="1">
<div class="ot-hero" markdown="1">
<div class="ot-copy" markdown="1">

<span class="ot-label">Python &nbsp; / &nbsp; VS Code</span>

# See why your agent took that turn.

Follow a LangGraph or LangChain run from the first prompt to the last tool call. Click a node to inspect its state, compare visits or jump to the Python that ran.

<div class="ot-actions" markdown="1">

[Get started →](start.md){ .ot-primary }
[Install in VS Code](https://marketplace.visualstudio.com/items?itemName=UnicoLab.agent-graph-studio){ .ot-secondary }

</div>

<span class="ot-note">Nine offline examples · No API key required</span>

</div>
<figure id="tour" class="ot-demo">
<video controls playsinline muted preload="metadata" width="982" height="910" poster="rag.png" aria-label="TraceOtter in VS Code. Replay a policy search and compare the results before and after reranking.">
  <source src="assets/traceotter-tour.mp4" type="video/mp4">
  <a href="assets/traceotter-tour.mp4">Download the silent walkthrough</a>
</video>
<figcaption>16-second tour &nbsp;·&nbsp; SQLite policy search &nbsp;·&nbsp; Silent</figcaption>
</figure>
</div>

## Turn a trace into a regression test

Pin a good run, try another request and inspect the first changed visit. Save a case to protect a required route, a response field or a document’s place in the results. [Try Test Lab →](experiments.md)

[![Test Lab highlights a route change in a support workflow](compare.png)](experiments.md)

## Measure a prompt change across a dataset

Choose **Test Lab → Create data point** to collect questions, expected answers and retrieval requirements before your first run. Save a JSONL, YAML or JSON file in your project and compare a new run against a pinned suite. [Build a project dataset →](datasets.md)

[![Regression results for a two-case dataset](suite.png)](datasets.md)

## What are you investigating?

<div class="ot-cards" markdown="1">

- [**Did the response match?**](testing.md) Edit a Pydantic request and check the returned fields.
- [**How is the project organized?**](architecture.md) Explore entry points and follow file dependencies.
- [**Why did it retry?**](graph.md) Compare two drafts, find the rejected one and follow the decision back to source.
- [**Did retrieval help?**](rag.md) Trace a paragraph from chunking to the final prompt and measure recall at two.
- [**Who took over?**](teams.md) Inspect a Deep Agents task, a swarm handoff and a supervisor delegation.
- [**Can I pause it here?**](interrupts.md) Submit an approval, try a rejection and understand what runs again.
- [**Did it connect?**](connections.md) Separate configured resources from observed connections and failures.
- [**Where did the memory go?**](performance.md) Find slow calls, growing model context and retained allocations.

</div>

## Bring your own graph

Open a Python file in a trusted workspace. TraceOtter previews recognized agents as you edit. [Explore a repository](architecture.md) to follow imports, package entry points and hosted Python calls. Use [Deployment](deployment.md) to inspect packaging, authentication and service wiring. Read [what runs in each mode](privacy.md) before loading a live agent.

[Commands and settings](settings.md) · [Troubleshooting](troubleshooting.md) · [Build from source](development.md) · [Contribute](contribute.md)

Made for you with ♥ by [UnicoLab](https://unicolab.ai/).

</div>
