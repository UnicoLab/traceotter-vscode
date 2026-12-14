"""Static package and service wiring. Never import an application or evaluate configuration."""

from __future__ import annotations

import ast
from collections import defaultdict
import json
from pathlib import Path
import re
import shlex
import sys

if __package__:
    from .project_index import parse_source, read, within
else:
    sys.path.insert(0, str(Path(__file__).parent))
    from project_index import parse_source, read, within

BUILD = {"Dockerfile", "Containerfile"}
MANIFESTS = BUILD | {"pyproject.toml", "setup.py"}
CONFIG = {
    "settings.yaml",
    "settings.yml",
    "config.yaml",
    "config.yml",
    "settings.toml",
    "config.toml",
}
MODULE = re.compile(
    r"(?<![\w./])([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*):([a-zA-Z_]\w*)(?![.\w])"
)
IDENTIFIER = re.compile(r"[A-Za-z_][\w.]*\Z")
SAFE_PATH = re.compile(r"[\w./+*-]{1,140}\Z")
LIMIT = 5_000_000


def short(expr):
    return getattr(expr, "attr", getattr(expr, "id", ""))


def category(symbol):
    """Classify names only. A matching name is a clue, never proof of live traffic."""
    name = re.sub(r"[^a-z0-9]", "", symbol.lower())
    if not name:
        return None
    if "proxy" in name or "proxies" in name:
        return "proxy"
    if re.search(r"guardrail|allowlist|safetyfilter", name):
        return "policy"
    if ("llm" in name or "model" in name) and re.search(
        "oidc|auth|token|credential", name
    ):
        return "modelAuth"
    if re.search(
        "tokeninspector|tokenvalidator|oidcvalidator|authentication|verifytoken|validatejwt|verifyjwt|bearerauth|authmiddleware|authvalidator|httpbearer|oauth2passwordbearer",
        name,
    ):
        return "auth"
    if re.search(
        "tokencreator|oidc|tokenprovider|tokencache|acquiretoken|getaccesstoken|identityclient|tokencredential|defaultazurecredential|oauth2|clientcredential|authmanager",
        name,
    ):
        return "identity"
    if re.search("registryclient|registrycache|servicediscovery", name):
        return "registry"
    if re.search(
        "cosmosdb|persistence|checkpointer|postgres|redisclient|mongoclient|createengine|vectorstore|sqlalchemy|dynamodb|blobstorage",
        name,
    ):
        return "storage"
    if re.search("eventqueue|messagequeue|servicebus|kafka|eventhub|queueclient", name):
        return "events"
    if re.search(
        "requesthandler|callcontextbuilder|requestcontextbuilder|agentexecutor|messagedispatcher|requestdispatcher",
        name,
    ):
        return "handler"
    if re.search(
        "webhook|callbacknotifier|callbackclient|callbackdelivery|sendcallback", name
    ):
        return "callbacks"
    if re.search(
        "monitoring|trac(eclient|ing)|telemetry|opentelemetry|instrumentator|setupmetrics",
        name,
    ):
        return "telemetry"
    if re.search(
        "a2a(routes|server)|includerouter|apirouter|addroute|registerblueprint|buildroutes|addroutes",
        name,
    ):
        return "routes"
    if name in {"fastapi", "starlette", "flask", "quart", "falcon", "asgi", "wsgi"}:
        return "app"
    if name in {
        "loadsettings",
        "getsettings",
        "loadconfig",
        "configurationbuilder",
        "settings",
        "appsettings",
        "basesettings",
    }:
        return "settings"
    if re.search(
        "litellm|chatopenai|openai|anthropic|bedrock|vertexai|chatmodel|completionscreate|acompletion|llmcall",
        name,
    ) or name in {"llm", "llmclient"}:
        return "model"
    if name.endswith("agent") or name in {
        "stategraph",
        "createagent",
        "creategraph",
        "buildgraph",
        "createswarm",
        "createsupervisor",
    }:
        return "agent"
    return None


class Report:
    def __init__(self, paths, root, base):
        self.ids = {f: i for i, f in enumerate(paths)}
        self.root = root
        self.base = base
        self.items = []
        self.edges = []
        self.seen = set()
        self.limited = False
        self.skipped = 0
        self.targets = []
        self.symbols = {}
        self.settings = set()
        self.references = defaultdict(set)

    def add(self, group, file, line, title, detail="", kind="source"):
        key = (group, file, line, title, detail)
        if key in self.seen:
            return
        if len(self.items) >= 280:
            self.limited = True
            return
        self.seen.add(key)
        self.items.append(
            dict(
                group=group,
                file=self.ids[file],
                line=line,
                title=title[:140],
                detail=detail[:220],
                kind=kind,
            )
        )

    def link(self, src, dst, file, line, reason, inferred=False):
        if not src or not dst or src == dst:
            return
        key = (src, dst, file, line, reason)
        if key in self.seen:
            return
        if len(self.edges) >= 220:
            self.limited = True
            return
        self.seen.add(key)
        self.edges.append(
            dict(
                source=src,
                target=dst,
                file=self.ids[file],
                line=line,
                reason=reason[:150],
                inferred=inferred,
            )
        )

    def local(self, file, line, relative, group):
        relative = relative.strip("/")
        if (
            not relative
            or relative == "."
            or ".." in relative.split("/")
            or "*" in relative
            or not SAFE_PATH.fullmatch(relative)
        ):
            return
        path = file.parent / relative
        if not within(path, self.root):
            return
        if not path.exists():
            self.add(
                group,
                file,
                line,
                relative,
                "Absent beside this manifest. Check the build context or generated inputs.",
                "check",
            )

    def launch(self, file, line, command, container=False):
        runner = re.search(
            r"\b(uvicorn|gunicorn|hypercorn|daphne|granian|fastapi)\b", command, re.I
        )
        target = MODULE.search(command)
        if not runner or not target:
            return
        module, symbol = target.groups()
        self.targets.append((module, symbol, file, line))
        self.add(
            "launch",
            file,
            line,
            runner[1] + " · " + module + ":" + symbol,
            "Image launch command" if container else "Local launch command",
            "declared",
        )
        if container:
            self.link("image", "launch", file, line, "Container command")

    def docker(self, file, text):
        instructions = []
        pending = ""
        for i, raw in enumerate(text.splitlines()):
            s = raw.strip()
            if not s or s.startswith("#"):
                continue
            if not pending:
                start = i
            pending += s.rstrip("\\") + " "
            if s.endswith("\\"):
                continue
            op, _, arg = pending.strip().partition(" ")
            instructions.append((start, op.upper(), arg))
            pending = ""
        last = max((i for i, op, _ in instructions if op == "FROM"), default=0)
        for i, op, arg in instructions:
            group = "image" if i >= last else "build"
            if op == "FROM":
                label = re.search(r"\s+AS\s+([\w.-]+)$", arg, re.I)
                self.add(
                    group,
                    file,
                    i,
                    "Runtime stage" if group == "image" else "Build stage",
                    label[1] if label else "Base image declaration",
                    "declared",
                )
            if op in ("COPY", "ADD"):
                # Suppress arbitrary arguments, destinations and remote URLs.
                origin = re.search(r"--from(?:=|\s+)([\w.-]+)", arg)
                if origin:
                    self.add(
                        group,
                        file,
                        i,
                        "Copy from " + origin[1],
                        "Python environment" if ".venv" in arg else "Stage artifact",
                        "declared",
                    )
                    if group == "image":
                        self.link("build", "image", file, i, "COPY from " + origin[1])
                    continue
                args = re.sub(r"^(?:--\S+\s+)+", "", arg)
                try:
                    parts = (
                        json.loads(args) if args.startswith("[") else shlex.split(args)
                    )
                except (ValueError, TypeError):
                    continue
                if not isinstance(parts, list):
                    continue
                for item in parts[:-1]:
                    if (
                        not isinstance(item, str)
                        or not SAFE_PATH.fullmatch(item)
                        or ".." in item.split("/")
                    ):
                        continue
                    if item.startswith(".") and item not in (".", "./"):
                        continue
                    self.add(
                        group,
                        file,
                        i,
                        op + " " + item,
                        "Build context input",
                        "declared",
                    )
                    self.local(file, i, item, group)
                    if Path(item).name in (
                        "pyproject.toml",
                        "requirements.txt",
                        "setup.py",
                    ):
                        self.link(
                            "package", group, file, i, "Dependency manifest copied"
                        )
                    if Path(item).name in CONFIG:
                        self.link(
                            group,
                            "settings",
                            file,
                            i,
                            "Configuration copied into image",
                        )
            elif op == "RUN":
                match = re.search(
                    r"\b(uv sync|uv build|pip install|poetry install|python -m build|pip wheel)\b",
                    arg,
                )
                if match:
                    modes = [
                        label
                        for flag, label in (
                            ("--frozen", "frozen lock"),
                            ("--no-dev", "production dependencies"),
                            ("--no-install-project", "dependencies only"),
                            ("--no-editable", "installed package"),
                        )
                        if flag in arg
                    ]
                    self.add(
                        group,
                        file,
                        i,
                        match[1],
                        " · ".join(modes) or "Installation step",
                        "declared",
                    )
            elif op == "EXPOSE" and re.fullmatch(r"[\d /a-z]+", arg):
                self.add(
                    group,
                    file,
                    i,
                    "EXPOSE " + arg,
                    "Image metadata. Host port mapping is external.",
                    "declared",
                )
            elif op in ("ENTRYPOINT", "CMD") and group == "image":
                self.launch(file, i, arg, True)
            elif op in ("ENV", "ARG"):
                for key in re.findall(r"\b((?:HTTP|HTTPS|ALL|NO)_PROXY)\b", arg, re.I):
                    self.add(
                        "proxy",
                        file,
                        i,
                        key,
                        op + " in the container recipe",
                        "declared",
                    )

    def manifest(self, file, text):
        section = ""
        for i, line in enumerate(text.splitlines()):
            s = line.strip()
            if s.startswith("["):
                section = s.strip("[]")
            if section == "project" and re.match(r"name\s*=", s):
                self.add(
                    "package", file, i, "Python project", "Package metadata", "declared"
                )
            if section == "build-system" and s.startswith("build-backend"):
                name = re.search(r"""["']([\w.:-]+)["']""", s)
                self.add(
                    "package",
                    file,
                    i,
                    "Build backend",
                    name[1] if name else "Configured",
                    "declared",
                )
            if (
                section.startswith(
                    ("tool.setuptools.package-data", "tool.hatch.build.targets.wheel")
                )
                and "=" in s
            ):
                self.add(
                    "package",
                    file,
                    i,
                    "Bundled assets",
                    "Package data rules. Verify the wheel contains the required files.",
                    "declared",
                )
            if section.startswith("tool.uv.sources") or section.startswith(
                "tool.poetry.dependencies"
            ):
                for name in re.findall(r"""\bpath\s*=\s*['"]([\w./-]+)['"]""", s):
                    self.add(
                        "package",
                        file,
                        i,
                        "Local dependency",
                        Path(name).name,
                        "declared",
                    )
                    self.local(file, i, name, "package")
            if section == "project.scripts" and (match := MODULE.search(s)):
                self.targets.append((*match.groups(), file, i))
                self.add("launch", file, i, "Console script", match[0], "declared")
                self.link("package", "launch", file, i, "Project script")

    def config(self, file, text):
        for i, line in enumerate(text.splitlines()):
            match = re.match(r"^([a-zA-Z_]\w*)\s*:", line) or re.match(
                r"^\[([\w.]+)\]", line
            )
            if not match:
                continue
            key = match[1]
            group = category(key)
            if key.lower() in ("callbacks", "webhooks"):
                group = "callbacks"
            if group:
                self.settings.add(key)
                self.add(
                    group,
                    file,
                    i,
                    key,
                    "Configuration section · values hidden",
                    "declared",
                )
                self.link(group, "settings", file, i, "Configuration section", True)

    def python(self, file, tree):
        owner = {}
        functions = (ast.FunctionDef, ast.AsyncFunctionDef)
        self.symbols[file] = {}
        for stmt in tree.body:
            if isinstance(stmt, (*functions, ast.ClassDef)):
                self.symbols[file][stmt.name] = stmt.lineno - 1
            if isinstance(stmt, (ast.Assign, ast.AnnAssign)):
                for var in (
                    stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
                ):
                    if isinstance(var, ast.Name):
                        self.symbols[file][var.id] = stmt.lineno - 1
            if isinstance(stmt, ast.ImportFrom):
                for imported in stmt.names:
                    self.symbols[file][imported.asname or imported.name] = (
                        stmt.lineno - 1
                    )
        bindings = {}

        def block(node):
            while node in owner:
                node = owner[node]
                if isinstance(node, functions):
                    return node
            return tree

        aliases = {}
        models = "llm" in file.stem.lower() or "model" in file.stem.lower()

        def classify(name):
            group = category(aliases.get(name, name))
            return "modelAuth" if models and group == "identity" else group

        for parent in ast.walk(tree):
            if isinstance(parent, ast.ImportFrom):
                aliases.update({a.asname: a.name for a in parent.names if a.asname})
            if isinstance(parent, (ast.Assign, ast.AnnAssign)) and isinstance(
                parent.value, ast.Call
            ):
                target = (
                    parent.targets[0]
                    if isinstance(parent, ast.Assign)
                    else parent.target
                )
                name = short(target)
                if name:
                    group = classify(name) or classify(short(parent.value.func))
                    if group:
                        bindings[block(parent), name] = group
            for child in ast.iter_child_nodes(parent):
                owner[child] = parent

        def scope(n):
            while n in owner:
                n = owner[n]
                if isinstance(n, functions):
                    if n.name in ("execute", "invoke", "ainvoke", "run_agent"):
                        return "agent"
                    if n.name in ("on_message_send", "handle_request"):
                        return "handler"
                    if any(
                        short(d.func)
                        in (
                            "post",
                            "get",
                            "put",
                            "delete",
                            "patch",
                            "route",
                            "websocket",
                        )
                        for d in n.decorator_list
                        if isinstance(d, ast.Call)
                    ):
                        return "routes"
                    if group := classify(n.name):
                        return group
                if isinstance(n, ast.ClassDef):
                    return classify(n.name) or next(
                        (classify(short(b)) for b in n.bases if classify(short(b))),
                        None,
                    )
            return None

        def ident(n):
            name = short(n)
            return (
                bindings.get((block(n), name))
                or bindings.get((tree, name))
                or classify(name)
            )

        for n in ast.walk(tree):
            if not hasattr(n, "lineno"):
                continue
            line = n.lineno - 1
            if isinstance(n, ast.ClassDef):
                group = classify(n.name) or next(
                    (classify(short(b)) for b in n.bases if classify(short(b))), None
                )
                if group:
                    self.add(group, file, line, n.name, "Class declaration", "inferred")
            if isinstance(n, functions):
                if n.name in (
                    "execute",
                    "invoke",
                    "ainvoke",
                    "run_agent",
                    "on_message_send",
                    "handle_request",
                ):
                    self.add(
                        scope(n) or "agent",
                        file,
                        line,
                        n.name + "()",
                        "Request handling method",
                    )
                if n.name.strip("_") in ("lifespan", "startup", "shutdown"):
                    self.add("app", file, line, n.name + "()", "Application lifecycle")
                for d in n.decorator_list:
                    if not isinstance(d, ast.Call):
                        continue
                    verb = short(d.func)
                    if verb in (
                        "get",
                        "post",
                        "route",
                        "put",
                        "patch",
                        "delete",
                        "websocket",
                        "api_route",
                    ):
                        self.add(
                            "routes",
                            file,
                            d.lineno - 1,
                            verb.upper() + " · " + n.name,
                            "Route declaration",
                        )
                        self.link(
                            "app", "routes", file, d.lineno - 1, "Route registration"
                        )
            if isinstance(n, ast.Attribute) and not isinstance(
                owner.get(n), ast.Attribute
            ):
                expr = ast.unparse(n)
                if not IDENTIFIER.fullmatch(expr):
                    continue
                parts = expr.split(".")
                for idx, key in enumerate(parts):
                    if key not in self.settings and not key.lower().startswith(
                        ("proxy_", "proxies")
                    ):
                        continue
                    if idx == 0 or parts[idx - 1].lower().lstrip("_") not in {
                        "settings",
                        "config",
                        "cfg",
                    }:
                        continue
                    group = classify(key)
                    if group == "proxy":
                        member = parts[idx + 1] if len(parts) > idx + 1 else ""
                        self.references[key].add(member)
                        self.add(
                            "proxy",
                            file,
                            line,
                            key + ("." + member if member else ""),
                            "Python reads this setting. Routing is unverified.",
                        )
                        parent = n
                        while parent in owner and not isinstance(parent, ast.Call):
                            parent = owner[parent]
                        if isinstance(parent, ast.Call):
                            self.link(
                                classify(short(parent.func)) or scope(n),
                                "proxy",
                                file,
                                line,
                                "Reads " + key + ("." + member if member else ""),
                            )
            if not isinstance(n, ast.Call):
                continue
            name = short(n.func)
            line = (n.func.end_lineno or n.lineno) - 1
            source = scope(n)
            target = classify(name)
            if name in (
                "add_yaml_file",
                "add_env_file",
                "add_environment_variables",
                "add_source",
                "add_toml_file",
            ):
                self.add(
                    "settings",
                    file,
                    line,
                    name + "()",
                    "Configuration loader in source order",
                )
            if (
                name in ("getenv", "get")
                and n.args
                and isinstance(n.args[0], ast.Constant)
                and str(n.args[0].value).upper()
                in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")
            ):
                self.add(
                    "proxy",
                    file,
                    line,
                    str(n.args[0].value),
                    "Environment lookup. Value and runtime presence unknown.",
                )
            if name in (
                "get_access_token_async",
                "get_access_token",
                "get_token",
                "refresh_token",
                "invalidate",
            ) and source in ("identity", "modelAuth"):
                self.add(source, file, line, name + "()", "Credential lifecycle call")
            if (
                source in ("identity", "modelAuth")
                and name in ("get", "set", "delete")
                and isinstance(n.func, ast.Attribute)
                and "cache" in short(n.func.value).lower()
            ):
                self.add(
                    source,
                    file,
                    line,
                    "Cache · " + name + "()",
                    "Credential cache operation",
                )
            if name in ("post", "put", "send", "request") and source == "callbacks":
                self.add("callbacks", file, line, name + "()", "Outbound client call")
            if name in ("is_allowed", "_sign", "sign") and source in (
                "handler",
                "callbacks",
            ):
                self.add("callbacks", file, line, name + "()", "Callback delivery code")
            if name in ("Depends", "Security", "add_middleware") and n.args:
                component = n.args[0]
                dependency = classify(
                    short(
                        component.func if isinstance(component, ast.Call) else component
                    )
                )
                if dependency == "auth" or re.search(
                    r"auth|verify|token", short(component), re.I
                ):
                    self.add(
                        "auth", file, line, name + "()", "Authentication dependency"
                    )
                    self.link(
                        "routes" if name != "add_middleware" else "app",
                        "auth",
                        file,
                        line,
                        "Authentication dependency",
                    )
            if any(k.arg in ("proxy", "proxies", "proxy_url") for k in n.keywords):
                self.add(
                    "proxy",
                    file,
                    line,
                    (name or "Client") + "()",
                    "Explicit proxy argument. The resolved endpoint stays hidden.",
                )
                self.link(source, "proxy", file, line, "Proxy option supplied")
            if not target:
                continue
            enclosing = block(n)
            detail = (
                "Called in " + enclosing.name + "()"
                if enclosing != tree
                else "Module initialization"
            )
            parent = owner.get(n)
            if isinstance(parent, (ast.Assign, ast.AnnAssign)):
                variable = short(
                    parent.targets[0]
                    if isinstance(parent, ast.Assign)
                    else parent.target
                )
                if variable:
                    detail += " · binds " + variable
            self.add(target, file, line, name + "()", detail)
            if source and source != target:
                self.link(source, target, file, line, "Calls " + name + "()")
            if target == "routes":
                self.link("app", "routes", file, line, "Route builder", True)
            for arg in [*n.args, *(k.value for k in n.keywords)]:
                for value in ast.walk(arg):
                    if not isinstance(value, (ast.Name, ast.Attribute)):
                        continue
                    dependency = ident(value)
                    if not dependency or dependency == target or dependency == "proxy":
                        continue
                    if dependency == "settings" and target not in ("app", "modelAuth"):
                        continue
                    label = short(value)
                    if label in ("app", "self", "cls"):
                        continue
                    self.link(
                        target, dependency, file, line, name + " receives " + label
                    )

    def finish(self, paths):
        for module, symbol, file, line in self.targets:
            rel = module.replace(".", "/")
            options = [
                p
                for p in paths
                if any(
                    p.as_posix().endswith("/" + rel + suffix)
                    for suffix in (".py", "/__init__.py")
                )
            ]
            if len(options) == 1:
                entry = options[0]
                location = self.symbols.get(entry, {}).get(symbol)
                self.add(
                    "app",
                    entry,
                    location or 0,
                    module + ":" + symbol,
                    "Launch target declaration"
                    if location is not None
                    else "Module located. Export unresolved.",
                    "source" if location is not None else "inferred",
                )
                self.link("launch", "app", file, line, "Module target")
            else:
                self.add(
                    "launch",
                    file,
                    line,
                    module + ":" + symbol,
                    "No unique module found in the indexed package.",
                    "check",
                )
        for row in self.items[:]:
            if row["group"] != "proxy" or row["kind"] != "declared":
                continue
            keys = self.references.get(row["title"], set())
            if not keys:
                row["detail"] = (
                    "Declared only. No direct Python read found in this package."
                )
            elif all("timeout" in key.lower() for key in keys):
                row["detail"] = (
                    "Only timeout reads found. The proxy route remains unconfirmed."
                )
        self.items.sort(key=lambda i: (i["file"], i["line"]))
        groups = {item["group"] for item in self.items}
        edges = [e for e in self.edges if {e["source"], e["target"]} <= groups]
        return dict(
            package=self.base.relative_to(self.root).as_posix(),
            items=self.items,
            edges=edges,
            limited=self.limited,
            skipped=self.skipped,
        )


def analyze(request):
    root = Path(request["root"]).absolute()
    entry = Path(request["path"]).absolute()
    paths = [root / name for name in request["paths"]]
    if entry not in paths or not within(entry, root):
        raise ValueError("Select an indexed file in this workspace.")
    ancestors = [parent for parent in entry.parents if parent.is_relative_to(root)]
    boundaries = {
        p.parent
        for p in paths
        if p.name in MANIFESTS or p.name.startswith("Dockerfile.")
    }
    base = next((folder for folder in ancestors if folder in boundaries), entry.parent)
    report = Report(paths, root, base)
    files = []
    for f in paths:
        if not f.is_relative_to(base):
            continue
        rel = f.relative_to(base)
        if (
            any(
                part
                in ("tests", "test", "fixtures", "examples", "site-packages", "venv")
                or part.startswith(".")
                for part in rel.parts[:-1]
            )
            and f != entry
        ):
            continue
        if any(
            parent in boundaries
            for parent in f.parents
            if parent != base and parent.is_relative_to(base)
        ):
            continue
        if f.suffix == ".py" or (
            f.parent == base
            and (
                f.name in (MANIFESTS | CONFIG | {"Makefile", "requirements.txt"})
                or f.name.startswith("Dockerfile.")
            )
        ):
            files.append(f)
    budget = LIMIT

    def order(f):
        return (
            0
            if f.suffix != ".py"
            else 1
            if f == entry or f.name in ("app.py", "main.py", "agent.py", "settings.py")
            else 2,
            str(f),
        )

    for f in sorted(files, key=order):
        if budget <= 0 or len(report.items) >= 280:
            report.limited = True
            break
        if not within(f, root) or f.is_symlink():
            report.skipped += 1
            continue
        text = request.get("buffers", {}).get(str(f))
        if text is None:
            text = read(f, root)
        if text is None or len(text) > 600000:
            report.skipped += 1
            continue
        budget -= len(text)
        if f.name in BUILD or f.name.startswith("Dockerfile."):
            report.docker(f, text)
        elif f.name == "pyproject.toml":
            report.manifest(f, text)
        elif f.name == "requirements.txt":
            report.add(
                "package", f, 0, "Dependency list", "Python requirements", "declared"
            )
        elif f.name == "Makefile":
            for i, line in enumerate(text.splitlines()):
                if line.startswith("\t"):
                    report.launch(f, i, line)
        elif f.name in CONFIG:
            report.add(
                "settings",
                f,
                0,
                "Configuration file",
                "Local declarations only",
                "declared",
            )
            report.config(f, text)
        elif f.suffix == ".py":
            try:
                report.python(f, parse_source(text))
            except (SyntaxError, ValueError, RecursionError):
                report.skipped += 1
    return report.finish(files)


if __name__ == "__main__":
    print(json.dumps(analyze(json.load(sys.stdin))))
