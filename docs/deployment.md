# Follow a packaged agent

A graph can explain a decision inside an agent. When the problem appears only after deployment, start one step earlier. Which Python package made it into the image? What object did the server load? Which services did the application pass to the request handler?

Open a Python file inside a trusted workspace, then choose **Architecture → Deployment**. To inspect another package, select its file in the repository map and choose **Deployment** on the file card. The package path appears under the heading.

TraceOtter reads saved project files locally. It does not import the application, build or launch containers, connect to services or retrieve credentials. Select a component on the canvas or use the component picker. Each source link opens the file and line that produced the finding.

## 1. Check what ships

In **Build**, start with **Python package**. Look for package-data declarations and local dependencies. Follow the build stage into the runtime image. Select **Launch command** to see a recognized server and module target. Select **Application** to find the exported Python object.

[![A multi-stage image launches an ASGI application with a local settings file](deployment.png)](deployment.png)

For example, consider a builder that installs a project into a virtual environment and copies only that environment into the runtime image. An edit in the source tree reaches the service only after the installed package changes. If a data file is missing, inspect both the build context and the package-data rules.

**Build inputs to check** lists unresolved local inputs and launch targets. TraceOtter checks simple copy paths relative to the container recipe, and local dependencies relative to the project manifest. A build may use another context, generate an input or fetch it in CI. A finding is a question to verify against that build. A clean list cannot guarantee a successful deployment.

## 2. Follow the request

Choose **Request**. Select **Routes** and follow a handler to the agent, request context, identity checks and policies that the source exposes. In **Connections**, click the relationship to select the other component. The line number opens the call or declaration.

[![A request handler receives the order desk agent and authentication dependencies](request.png)](request.png)

Outside Build, an arrow from A to B means A uses or receives B. Dashed links represent inferred relationships. **Source** points to a call or binding. **Declared** identifies a manifest or configuration entry. **Name match** is a component suggestion based on a class name. Similar components share a card, so use the source links to distinguish individual instances. The diagram does not establish execution order.

## 3. Separate identity and proxy settings

**Access** separates request authentication, service identity and model identity when the project exposes those roles. A registry client and a model client can use different providers. Click each component to find its configuration, initialization and visible credential lifecycle calls.

[![The proxy inspector distinguishes an unused declaration from a timeout read](access.png)](access.png)

| Evidence | What it establishes |
| --- | --- |
| Declared only | A configuration section exists. The scanner found no direct read in the selected package. A library can still consume it. |
| Timeout read | Code uses a timing parameter. This leaves the actual network route unresolved. |
| Explicit proxy argument | A client is constructed with a proxy option. Runtime values and effective routing remain unknown. |

Use an authorized deployment trace to confirm the effective service configuration and actual request path. Keep credential values outside screenshots and issue reports.

## 4. Inspect the services around the agent

**Services** groups model clients, persistence, events, callbacks and telemetry. Follow the handler to a storage client, or the agent to a model identity provider. Check [Resources](connections.md) for runtime events TraceOtter can observe. [Run and Debug](testing.md) start a fresh invocation when you confirm. A hosted application may need its own [launch configuration](architecture.md#follow-an-agent-that-needs-a-host).

## Coverage and limits

- The scanner starts at the nearest indexed `pyproject.toml`, `setup.py`, `Dockerfile`, `Dockerfile.*` or `Containerfile`. Without a manifest it starts in the selected file’s directory. Nested packages are scanned separately.
- Recognized inputs include Python, selected container instructions, local server commands in a Makefile, project scripts, common configuration sections and explicit Python dependencies. `.env` files are excluded. The Prompts tab separately recognizes explicit prompt sections in a nearby `settings.yaml` or `settings.yml`.
- Dynamic imports, code generation, external SDKs, alternative build contexts, service meshes, orchestrator overrides and live identity policies can change the deployed behavior. A missing edge is inconclusive.
- The [repository index](architecture.md) sets the file list. The package scan has a five-million-character budget, a 600 KB per-file cap and limits of 280 findings and 220 links. Select **Refresh** after saving edits, or **Architecture → Rescan** to include newly created files.
