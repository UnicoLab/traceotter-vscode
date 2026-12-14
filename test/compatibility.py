"""Run against public APIs, isolated from the extension developer's virtual environment."""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
# Keep current core separate. An optional integration must never cap the main release test.
LANES = {
    "legacy": ["langgraph==0.6.11", "langchain-core==0.3.79"],
    "latest": ["langgraph>1.3", "langchain", "langchain-core>1.9"],
    "teams": [
        "langgraph>1.3",
        "langchain",
        "langchain-core>1.9",
        "deepagents",
        "langgraph-swarm",
        "langgraph-supervisor",
    ],
    "future": ["langgraph>1.3", "langchain>1.9", "langchain-core>1.9"],
}


def run(name, payload, symbol="agent", resume=False):
    request = dict(
        path=str(ROOT / "examples" / (name + ".py")),
        action="run",
        symbol=symbol,
        input=payload,
        config={},
    )
    args = [sys.executable, "-B", str(ROOT / "python" / "runtime.py")]
    data = json.dumps(request)
    if resume:
        args.append("--interactive")
        data += '\n{"resume": true}\n'
    result = subprocess.run(
        args,
        cwd=ROOT,
        input=data,
        capture_output=True,
        text=True,
        timeout=40,
        env={
            **os.environ,
            "LANGSMITH_TRACING": "false",
            "LANGCHAIN_TRACING_V2": "false",
        },
    )
    events = [json.loads(line) for line in result.stdout.splitlines()]
    assert result.returncode == 0, (events[-1:], result.stderr[-600:])
    assert events[0]["type"] == "graph" and events[0]["graph"]["nodes"]
    assert events[-1]["type"] == "result" and not events[-1]["paused"]
    assert not [e["error"] for e in events if e.get("error")]
    print(
        f"  {name} · {sum(e['type'] == 'start' for e in events)} traced calls",
        flush=True,
    )
    return events


def exercise(lane):
    packages = {}
    for name in (
        "langchain",
        "langgraph",
        "langchain-core",
        "deepagents",
        "langgraph-swarm",
        "langgraph-supervisor",
    ):
        try:
            packages[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            pass
    print(lane, packages, flush=True)
    assert run("support", {})[-1]["output"]["attempts"] == 2
    assert "Rhône" in run("chain", {"city": "Lyon"}, "chain")[-1]["output"]
    trails = run(
        "trails", {"query": "lighthouse", "filters": {"terrain": "coast", "hours": 4}}
    )
    assert trails[-1]["output"]["total"] == 2
    assert (
        trails[0]["graph"]["inputs"]["properties"]["filters"]["properties"]["hours"][
            "minimum"
        ]
        == 1
    )
    events = run("research", {})
    assert [r["documents"]["total"] for r in events if r.get("documents")] == [6, 4, 2]
    assert run("approval", {}, resume=True)[-1]["output"]["approved"] is True
    payload = {"messages": [{"role": "user", "content": "Please help."}]}
    if lane != "legacy":
        assert any(e.get("name") == "order_status" for e in run("tool_agent", payload))
    if lane == "teams":
        for name, tool in [
            ("swarm", "transfer_to_billing"),
            ("supervisor", "transfer_to_reviewer"),
            ("deep_agent", "task"),
        ]:
            events = run(name, payload)
            assert any(e.get("kind") == "tool" and e["name"] == tool for e in events)
            if name == "swarm":
                assert events[-1]["output"]["active_agent"] == "billing"
            if name == "deep_agent":
                assert any(e.get("agent") == "policy-expert" for e in events)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--lane", choices=list(LANES) + ["all"], default="all")
    p.add_argument(
        "--installed",
        action="store_true",
        help="Exercise the current Python, without installing packages",
    )
    args = p.parse_args()
    if args.installed:
        if args.lane == "all":
            p.error("Select a single --lane for the installed environment")
        exercise(args.lane)
    else:
        for lane in (
            ["latest", "legacy", "teams"] if args.lane == "all" else [args.lane]
        ):
            requirements = [item for req in LANES[lane] for item in ("--with", req)]
            subprocess.run(
                [
                    "uv",
                    "run",
                    "--isolated",
                    "--no-project",
                    "--refresh",
                    "--python",
                    "3.12",
                    *requirements,
                    "python",
                    __file__,
                    "--installed",
                    "--lane",
                    lane,
                ],
                check=True,
                cwd=ROOT,
            )
