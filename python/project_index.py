"""Index Python imports and package entry points without importing user code."""

from __future__ import annotations

import ast
from collections import defaultdict
import json
from pathlib import Path
import os
import re
import sys

PY_LIMIT = 600_000
SCAN_BUDGET = 48_000_000
PACKAGE = re.compile(
    r'^["\x27]?[\w.-]+["\x27]?\s*=\s*["\x27]([\w.]+):(\w+)["\x27]', re.M
)
PIPELINE = re.compile(r"^[ \t]*(?:-\s+)?agent:\s*['\"]?([\w.-]+)", re.M)
SIGNAL = re.compile(
    r"StateGraph|MessageGraph|GraphBuilder|new_graph|create_(?:agent|react_agent|swarm|supervisor|deep_agent)|Runnable(?:Sequence|Parallel|Branch|Map|Lambda)|@(?:\w+\.)?entrypoint\b"
)
AGENT_BASES = {"GraphAgent", "LangGraphAgent", "BaseGraphAgent", "ModelAgent"}


def parse_source(source):
    try:
        return ast.parse(source)
    except SyntaxError:
        if sys.version_info >= (3, 12):
            raise
        # Older preview interpreters can still locate PEP 695 declarations.
        # Remove only the parameter list in source analysis, preserving line numbers.
        compatible = re.sub(
            r"(?m)^([ \t]*(?:async[ \t]+)?(?:def|class)[ \t]+\w+)\[[^\]\n]*\](?=[ \t]*[(:])",
            r"\1",
            source,
        )
        if compatible == source:
            raise
        return ast.parse(compatible)


def within(path, root):
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, RuntimeError):
        return False


def read(path, root):
    try:
        if path.is_file() and within(path, root) and path.stat().st_size <= PY_LIMIT:
            return path.read_text("utf-8-sig")
    except (OSError, UnicodeError):
        pass
    return None


def package_entries(text):
    """Read only simple Python entry points, never settings, URLs or environment values."""
    lines = []
    active = False
    for line in text.splitlines():
        if line.strip().startswith("["):
            active = line.strip().startswith(
                ("[project.entry-points.", "[project.scripts]")
            )
        elif active:
            lines.append(line.strip())
    return PACKAGE.findall("\n".join(lines))


def package_map(paths, root):
    """Match distribution entry point modules to flat projects and src layouts."""
    packages = defaultdict(set)
    for project in paths:
        for module, _ in package_entries(read(project, root) or ""):
            parts = module.split(".")
            for base in (project.parent / "src", project.parent):
                if base.joinpath(*parts).with_suffix(".py").is_file():
                    packages[parts[0]].add(base / parts[0])
                    break
            else:
                if len(parts) == 2 and (project.parent / (parts[1] + ".py")).is_file():
                    packages[parts[0]].add(project.parent)
    return {k: next(iter(v)) for k, v in packages.items() if len(v) == 1}


def nearby_packages(file, root):
    """Limit editor-time lookups to sibling packages. Full scans are on demand."""
    parent = file.parent
    if not (parent / "pyproject.toml").is_file() or not within(parent.parent, root):
        return {}
    from itertools import islice

    return package_map(islice(parent.parent.glob("*/pyproject.toml"), 128), root)


def resolve(file, root, module, level, packages, exists):
    """Resolve relative, installed-name, nested workspace and src imports."""
    parts = module.split(".") if module else []
    if level:
        if level > len(file.parents):
            return None
        bases = [file.parents[level - 1].joinpath(*parts)]
    else:
        if not parts:
            return None
        bases = []
        for parent in file.parents:
            if not parent.is_relative_to(root):
                break
            bases.append(parent.joinpath(*parts))
            if parent.name != "src":
                bases.append(parent.joinpath("src", *parts))
        if parts[0] in packages:
            bases.append(packages[parts[0]].joinpath(*parts[1:]))
    for base in bases:
        if not base.is_relative_to(root):
            continue
        options = [base.with_suffix(".py"), base / "__init__.py"]
        if (
            not level
            and len(parts) == 1
            and parts[0] in packages
            and base == packages[parts[0]]
        ):
            options.append(base / "agent.py")
        for path in options:
            if path != file and exists(path):
                return path
    return None


def imports(tree):
    for stmt in ast.walk(tree):
        if isinstance(stmt, ast.Import):
            for item in stmt.names:
                yield item.name, 0, []
        elif isinstance(stmt, ast.ImportFrom):
            yield stmt.module or "", stmt.level, [item.name for item in stmt.names]


def targets(tree):
    """Collect declaration names and lines only, avoiding nested node implementations."""
    result = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            names = {ast.unparse(b).split("[")[0].split(".")[-1] for b in node.bases}
            if (
                names & AGENT_BASES
                or (
                    any(
                        name.endswith(("Agent", "AgentExecutor"))
                        for name in (*names, node.name)
                    )
                    and any(
                        getattr(m, "name", None)
                        in ("execute", "invoke", "ainvoke", "run", "handle", "__call__")
                        for m in node.body
                    )
                )
                or any(
                    isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                    and n.name == "build_graph"
                    for n in node.body
                )
            ):
                result.append((node.name, node.lineno - 1))
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if any(
                ast.unparse(d).split("(")[0].split(".")[-1] == "entrypoint"
                for d in node.decorator_list
            ) or any(
                isinstance(n, ast.Call)
                and SIGNAL.fullmatch(getattr(n.func, "attr", getattr(n.func, "id", "")))
                for n in ast.walk(node)
            ):
                result.append((node.name, node.lineno - 1))
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            lhs = node.targets[0] if isinstance(node, ast.Assign) else node.target
            if not isinstance(lhs, ast.Name) or node.value is None:
                continue
            value = node.value
            if (
                isinstance(value, ast.Call)
                and (
                    SIGNAL.fullmatch(
                        getattr(value.func, "attr", getattr(value.func, "id", ""))
                    )
                    or (
                        getattr(value.func, "attr", "") == "compile"
                        and (
                            getattr(value.func.value, "id", None)
                            in {target for target, _ in result}
                            or any(
                                isinstance(n, ast.Call)
                                and SIGNAL.fullmatch(getattr(n.func, "id", ""))
                                for n in ast.walk(value.func.value)
                            )
                        )
                    )
                    or getattr(value.func, "id", "").endswith("Agent")
                )
            ) or (
                isinstance(value, ast.BinOp)
                and isinstance(value.op, ast.BitOr)
                and lhs.id in {"agent", "chain", "pipeline", "workflow"}
            ):
                if (
                    isinstance(value, ast.Call)
                    and getattr(value.func, "attr", "") == "compile"
                ):
                    builder = getattr(value.func.value, "id", None)
                    result = [row for row in result if row[0] != builder]
                result.append((lhs.id, node.lineno - 1))
    return result


def index(request):
    root = Path(request["root"]).absolute()
    paths = [root / name for name in request["paths"]]
    known = {path: i for i, path in enumerate(paths)}
    current = known[Path(request["path"])]
    packages = package_map([p for p in paths if p.name == "pyproject.toml"], root)
    rows = []
    links = set()
    named = defaultdict(set)
    pipelines = []
    skipped = 0
    size = 0
    for i, path in enumerate(paths):
        row = dict(path=path.relative_to(root).as_posix(), targets=[], packages=[])
        rows.append(row)
        if path.suffix not in (".py", ".yml", ".yaml") and path.name not in (
            "pyproject.toml",
            "langgraph.json",
        ):
            continue
        if size > SCAN_BUDGET and i != current:
            skipped += 1
            continue
        text = request.get("buffers", {}).get(str(path))
        if text is None:
            text = read(path, root)
        if text is None:
            skipped += 1
            continue
        size += len(text)
        if path.suffix == ".py":
            try:
                tree = parse_source(text)
                row["targets"] = targets(tree)
            except (SyntaxError, ValueError, RecursionError):
                skipped += 1
                continue
            if row["targets"]:
                for key in [
                    path.parent.name,
                    *[symbol for symbol, _ in row["targets"]],
                ]:
                    named[key].add(i)
            external = set()
            for module, level, symbols in imports(tree):
                dest = resolve(path, root, module, level, packages, known.__contains__)
                if (dest and dest.name == "__init__.py") or not module:
                    for symbol in symbols:
                        sub = resolve(
                            path,
                            root,
                            ".".join(filter(None, [module, symbol])),
                            level,
                            packages,
                            known.__contains__,
                        )
                        if sub:
                            links.add((i, known[sub], "import"))
                if dest:
                    links.add((i, known[dest], "import"))
                elif (
                    module
                    and not level
                    and module.split(".")[0]
                    not in getattr(sys, "stdlib_module_names", sys.builtin_module_names)
                ):
                    external.add(module.split(".")[0])
            row["packages"] = sorted(external)
        elif path.name == "pyproject.toml":
            for module, symbol in package_entries(text):
                dest = resolve(path, root, module, 0, packages, known.__contains__)
                if dest:
                    links.add((i, known[dest], "entry"))
        elif path.name == "langgraph.json":
            try:
                graphs = json.loads(text).get("graphs", {})
                for value in graphs.values():
                    if not isinstance(value, str) or ":" not in value:
                        continue
                    module, _, symbol = value.rpartition(":")
                    dest = (
                        Path(os.path.normpath(path.parent / module))
                        if module.endswith(".py")
                        else resolve(
                            path, root, module, 0, packages, known.__contains__
                        )
                    )
                    if dest in known:
                        links.add((i, known[dest], "entry"))
            except (ValueError, AttributeError, OSError, RecursionError, RuntimeError):
                skipped += 1
        elif "pipelines" in path.relative_to(root).parts:
            pipelines.extend((i, name) for name in PIPELINE.findall(text))
    for src, name in pipelines:
        if len(named[name]) == 1:
            links.add((src, next(iter(named[name])), "pipeline"))
    return dict(files=rows, links=sorted(links), current=current, skipped=skipped)


if __name__ == "__main__":
    print(json.dumps(index(json.load(sys.stdin)), ensure_ascii=True))
