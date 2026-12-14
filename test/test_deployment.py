"""Package selection, deployment evidence and private configuration boundaries."""

import json
from pathlib import Path
import tempfile
import textwrap
import unittest

from python.deployment import analyze
from python.preview import preview


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.base = self.root / "nested" / "desk"
        self.files = []

    def write(self, path, body):
        f = self.base / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(textwrap.dedent(body).lstrip("\n"))
        self.files.append(f)
        return f

    def report(self, entry):
        return analyze(
            dict(
                path=str(entry),
                root=str(self.root),
                paths=[f.relative_to(self.root).as_posix() for f in self.files],
            )
        )

    def test_build_context_and_python_target(self):
        self.write(
            "pyproject.toml",
            """
            [project]
            name = "desk"
            [build-system]
            build-backend = "setuptools.build_meta"
            [tool.setuptools.package-data]
            desk = ["examples/*.json"]
            [tool.uv.sources]
            private = {path="packages/client.whl"}
        """,
        )
        container = self.write(
            "Dockerfile",
            """
            FROM private.example/image AS build
            ARG TOKEN=sensitive-value
            COPY --chown=app:0 pyproject.toml uv.lock ./
            RUN uv sync --frozen --no-editable
            FROM another.example/image AS runner
            COPY --from=build /workspace/.venv .venv
            COPY settings.yaml ./
            EXPOSE 8000
            CMD ["uvicorn", "desk.app:api", "--port", "8000"]
        """,
        )
        entry = self.write(
            "src/desk/agent.py", 'raise AssertionError("must never import")'
        )
        app = self.write(
            "src/desk/app.py", "from fastapi import FastAPI\napi = FastAPI()\n"
        )
        self.write("settings.yaml", "oidc:\n  issuer: confidential-url\n")
        self.write("subproject/pyproject.toml", "[project]\nname='other'")
        self.write("subproject/other.py", "db = MongoClient('external')\n")
        d = self.report(entry)
        self.assertEqual(d["package"], "nested/desk")
        checks = [r for r in d["items"] if r["kind"] == "check"]
        self.assertEqual(
            {row["title"] for row in checks}, {"uv.lock", "packages/client.whl"}
        )
        self.assertEqual(
            next(r for r in checks if self.files[r["file"]] == container)["line"], 2
        )
        self.assertTrue(
            any(
                self.files[r["file"]] == app
                and r["title"] == "desk.app:api"
                and r["line"] == 1
                for r in d["items"]
            )
        )
        self.assertTrue(
            {
                ("package", "build"),
                ("build", "image"),
                ("image", "launch"),
                ("launch", "app"),
            }
            <= {(r["source"], r["target"]) for r in d["edges"]}
        )
        for secret in [
            "private.example",
            "sensitive-value",
            "confidential-url",
            "MongoClient",
        ]:
            self.assertNotIn(secret, json.dumps(d))

    def test_proxy_reads_auth_layers_and_callback_wiring(self):
        self.write("pyproject.toml", "[project]\nname='desk'")
        self.write(
            "settings.yaml",
            """
            oidc:
              issuer: confidential-url
            proxy_services:
              base_url: hidden-service
            proxy_agents:
              base_url: hidden-agent
            callbacks:
              private_key: do-not-display
            desk:
              prompts:
                answer_system: Respond to {{ticket}}.
            auth:
              prompts:
                hidden_system: secret-content
        """,
        )
        entry = self.write(
            "src/desk/app.py",
            """
            settings = load_settings()
            tokens = TokenCreator(settings.oidc)
            registry = RegistryClient(tokens)
            auth = Authentication(registry, TokenInspector())
            client = ModelAuthManager(settings)
            agent = DeskAgent(client)
            queue = EventQueue(timeout=settings.proxy_agents.timeout)
            handler = RequestHandler(auth=auth,agent=agent,queue=queue,db=RedisClient())
            app = FastAPI()
            app.include_router(build_routes(handler))
            wrapped = CallbackNotifier(handler)
        """,
        )
        d = self.report(entry)
        edges = {(e["source"], e["target"]) for e in d["edges"]}
        self.assertTrue(
            {
                ("registry", "identity"),
                ("auth", "registry"),
                ("handler", "auth"),
                ("handler", "events"),
                ("events", "proxy"),
                ("agent", "modelAuth"),
                ("routes", "handler"),
                ("callbacks", "handler"),
            }
            <= edges
        )
        proxies = {i["title"]: i["detail"] for i in d["items"] if i["group"] == "proxy"}
        self.assertIn("timeout", proxies["proxy_agents"])
        self.assertIn("Declared only", proxies["proxy_services"])
        r = preview(
            dict(root=str(self.root), path=str(entry), source=entry.read_text())
        )
        self.assertEqual(
            [row["text"] for row in r["templates"]], ["Respond to {{ticket}}."]
        )
        for secret in [
            "confidential-url",
            "hidden-service",
            "hidden-agent",
            "do-not-display",
            "secret-content",
        ]:
            self.assertNotIn(secret, json.dumps([d, r]))

    def test_dynamic_launch_and_scope_are_not_fabricated(self):
        self.write(
            "Dockerfile.dev", 'FROM python\nCMD ["uvicorn", "missing.module:app"]\n'
        )
        file = self.write(
            "src/example.py",
            """
            def a():
                client = RegistryClient()
                return RequestHandler(client)
            def b():
                client = RedisClient()
                return RequestHandler(client)
            def c():
                return (ConfigurationBuilder()
                        .add_yaml_file("hidden-settings")
                        .add_environment_variables())
        """,
        )
        data = self.report(file)
        rows = [i for i in data["items"] if i["group"] == "launch"]
        self.assertTrue(any(i["kind"] == "check" for i in rows))
        edges = [e for e in data["edges"] if e["source"] == "handler"]
        self.assertEqual(
            {(e["line"], e["target"]) for e in edges}, {(2, "registry"), (5, "storage")}
        )
        self.assertEqual(
            [r["line"] for r in data["items"] if r["group"] == "settings"], [7, 8, 9]
        )
        self.assertNotIn("hidden-settings", json.dumps(data))

    def test_no_external_file_or_settings_access(self):
        file = self.write("app.py", "app = FastAPI()\n")
        self.write("Dockerfile", "FROM python\nCOPY ../../root.txt /app\n")
        other = self.root.parent / "outside-project.py"
        with self.assertRaises(ValueError):
            self.report(other)
        self.assertNotIn("root.txt", json.dumps(self.report(file)))
        hidden = self.write(".env", "credentials=test")
        self.assertNotIn(
            self.files.index(hidden), {i["file"] for i in self.report(file)["items"]}
        )
