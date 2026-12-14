# Development

TraceOtter is a standalone VS Code extension. Its repository is [UnicoLab/traceotter-vscode](https://github.com/UnicoLab/traceotter-vscode). Install Node.js 24 and [uv](https://docs.astral.sh/uv/) for the development setup.

[Start a contribution](contribute.md) or [report a problem](https://github.com/UnicoLab/traceotter-vscode/issues/new/choose). Keep reproductions synthetic, especially when collecting screenshots and tour frames.

## Build and test

```sh
git clone https://github.com/UnicoLab/traceotter-vscode.git
cd traceotter-vscode
uv venv --python 3.12
uv pip install -r requirements-dev.txt
npm ci
npm test
npm run test:compat
npm run package
npm run verify:vsix
npm run test:host
```

Press **F5** for the development host. The package task builds the browser bundle and writes `dist/traceotter.vsix` plus a byte-identical `dist/agent-graph-studio.vsix` for compatibility. The host test installs that package into an isolated profile. On headless Linux run `xvfb-run -a npm run test:host`.

| Test variable | Purpose |
| --- | --- |
| `VSCODE_EXECUTABLE_PATH` | Reuse a local VS Code executable instead of downloading stable. |
| `AGENT_GRAPH_TEST_PYTHON` | Override the test interpreter. |
| `AGENT_GRAPH_TEST_TEAMS=1` | Add all three team examples. |
| `AGENT_GRAPH_TEST_DEBUG=1` | Exercise a real breakpoint. The launcher can install the Python debugger into the isolated profile. |
| `AGENT_GRAPH_TEST_PYTHON_EXTENSIONS` | Reuse installed Microsoft Python extensions for debugger tests. |
| `AGENT_GRAPH_TEST_PREVIEWS` | Save screenshots of the packaged webview to this directory. |
| `TRACEOTTER_TOUR` | Save silent tour frames and a frame timing list to this directory. |

## Compatibility

The extension uses the project interpreter. It checks runnable methods and event fields at runtime, with no upper framework version cap. A runnable without callbacks can still return a final result and process measurements. TraceOtter never automatically repeats an invocation to guess a signature.

These are the combinations exercised on 14 December 2026. Each CI run logs the versions it resolved.

| Lane | Packages | Coverage |
| --- | --- | --- |
| Current | LangGraph 1.3.3, LangChain 1.6.0, LangChain Core 1.9.4 | Routes, typed requests, chain, RAG, interrupt and tool calls |
| Legacy | LangGraph 0.6.11, LangChain Core 0.3.79 | Routes, typed requests, chain, RAG and interrupt |
| Teams | Current set with Deep Agents 0.7.49, LangGraph Swarm 0.1.0 and LangGraph Supervisor 0.0.31 | Current tests plus three delegations |

Run one environment with `npm run test:compat -- --lane latest`, `legacy` or `teams`. The current lane resolves independently of optional integrations. The separate `npm run test:compat -- --lane future` probe requires `langchain>1.9`. It needs a matching published package before it can verify that range. LangChain and LangChain Core have separate versions.

## Find the right layer

| Path | Responsibility |
| --- | --- |
| `src/` | VS Code commands, workspace discovery, process control and debugger launch |
| `python/preview.py` | Python source analysis without project imports |
| `python/runtime.py` | Loading, invocation, callbacks and interrupt handling |
| `python/observations.py` | Document normalization, connection events and profiling |
| `ui/` and `media/` | Graph, inspector, styles and webview assets. Edit `ui/` and rebuild `media/app.js`. |
| `examples/` and `test/` | Key-free agents, unit tests, compatibility suite and VS Code host driver |

## Edit the documentation

The site uses [Zensical](https://zensical.org/docs/). You only need Node.js and uv for the docs. The first run downloads the pinned documentation tool.

```sh
npm run docs:dev
npm run docs:build
```

The preview command prints a local URL. The build checks Markdown links in the README and links, fragments and images in the generated site. Edit `docs/*.md`, add pages to `zensical.toml`, and keep images next to the guides. The build copies the extension icon automatically. Generated output in `site/` stays out of Git and the VSIX.

See the [release guide](releases.md) for automation and [NOTICE](https://github.com/UnicoLab/traceotter-vscode/blob/main/NOTICE) for attribution.
