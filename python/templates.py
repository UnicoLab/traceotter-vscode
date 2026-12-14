"""Discover prompt sources locally. No YAML loader, imports or template evaluation."""

from __future__ import annotations

import ast
import json
from pathlib import Path
import re
from textwrap import dedent

if __package__:
    from .project_index import read, within
    from .resources import redact
else:
    from project_index import read, within
    from resources import redact

ROLE = re.compile(
    r"(?:^|_)(?:instruction[s]?|system|prompt[s]?|template|human|user|assistant|message[s]?|content)(?:_|$)",
    re.I,
)
SECRET = re.compile(
    r"(?i)(?:api[_-]?key|password|credential|secret|access[_-]?token|authorization|connection_string)"
)
SIDECARS = (
    "prompts.json",
    "prompts.yaml",
    "prompts.yml",
    "prompt.json",
    "prompt.yaml",
    "prompt.yml",
    "prompt.md",
    "prompt.txt",
    "system_prompt.md",
    "system_prompt.txt",
)
EXTENSIONS = {".yaml", ".yml", ".json", ".md", ".txt", ".j2", ".jinja", ".jinja2"}


def yaml_scalars(source):
    """Recognize plain, quoted and indented block strings in simple prompt mappings."""
    stack = []
    lines = source.splitlines()
    i = 0
    while i < len(lines):
        line = i
        item = re.match(r"""^( *)(?:- )?["']?([\w.-]+)["']?:\s*(.*?)\s*$""", lines[i])
        i += 1
        if not item:
            continue
        indent, name, text = item.groups()
        while stack and len(indent) <= stack[-1][0]:
            stack.pop()
        stack.append((len(indent), name))
        if not text or text.startswith(("#", "!", "*", "&")):
            continue
        if text[0] in "|>":
            start = i
            while i < len(lines) and (
                not lines[i].strip()
                or len(lines[i]) - len(lines[i].lstrip()) > len(indent)
            ):
                i += 1
            text = dedent("\n".join(lines[start:i])).rstrip()
        elif text[0] in ("'", '"') and text[-1:] == text[0]:
            text = text[1:-1]
        yield [key for _, key in stack], text, line


def json_scalars(source):
    try:
        data = json.loads(source)
    except (ValueError, RecursionError):
        return
    cursor = 0

    def visit(value, keys, line):
        nonlocal cursor
        if len(keys) > 9:
            return
        if isinstance(value, dict):
            for key, child in value.items():
                offset = source.find(json.dumps(key, ensure_ascii=False), cursor)
                if offset != -1:
                    cursor = offset + len(key) + 2
                    line = source.count("\n", 0, offset)
                yield from visit(child, keys + [key], line)
        elif isinstance(value, list):
            for i, child in enumerate(value[:32]):
                yield from visit(child, keys + [str(i)], line)
        elif isinstance(value, str):
            yield keys, value, line

    yield from visit(data, [], 0)


def python_scalars(tree):
    for part in ast.walk(tree):
        if isinstance(part, (ast.Assign, ast.AnnAssign)):
            targets = part.targets if isinstance(part, ast.Assign) else [part.target]
            values = [
                (getattr(t, "id", getattr(t, "attr", "")), part.value) for t in targets
            ]
        elif isinstance(part, ast.keyword):
            values = [(part.arg or "", part.value)]
        elif isinstance(part, ast.Dict):
            values = [
                (k.value, v)
                for k, v in zip(part.keys, part.values)
                if isinstance(k, ast.Constant) and isinstance(k.value, str)
            ]
        else:
            continue
        for key, value in values:
            if (
                not ROLE.search(key)
                or SECRET.search(key)
                or key.lower() in ("message", "content", "user")
            ):
                continue
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                text = value.value
            elif isinstance(value, ast.JoinedStr):
                text = ast.unparse(value)
            else:
                continue
            if len(text.strip()) >= 8:
                yield [key], text, value.lineno - 1


def discover(file, root, tree, modules, buffers, graphs):
    watched = []
    rows = []
    seen = set()
    remaining = 96000

    def add(path, keys, text, line):
        nonlocal remaining
        name = " · ".join(keys)
        if not text.strip() or SECRET.search(name) or remaining < 1 or len(rows) >= 80:
            return
        if (path, name, text) in seen:
            return
        seen.add((path, name, text))
        size = min(remaining, 12000)
        clipped = text[:size] + ("…" if len(text) > size else "")
        remaining -= len(clipped)
        rows.append(
            dict(
                file=str(path),
                line=line,
                name=name[:200],
                text=redact(clipped),
                path=str(path.relative_to(root))
                if path.is_relative_to(root)
                else path.name,
            )
        )

    candidates = [file.parent / name for name in SIDECARS]
    # Some packages embed selected prompt text alongside unrelated service settings.
    # Limit lookup to the nearest package, and allow only explicit prompt sections.
    for folder in file.parents:
        if not folder.is_relative_to(root):
            break
        if any(
            (folder / name).is_file()
            for name in ("pyproject.toml", "Dockerfile", "Containerfile")
        ):
            candidates.extend(
                folder / name for name in ("settings.yaml", "settings.yml")
            )
            break
    folder = file.parent / "prompts"
    if within(folder, root) and folder.is_dir():
        try:
            from itertools import islice

            candidates.extend(
                sorted(
                    islice(
                        (
                            p
                            for p in folder.iterdir()
                            if not p.name.startswith(".") and p.suffix in EXTENSIONS
                        ),
                        24,
                    )
                )
            )
        except OSError:
            pass
    for path in candidates:
        if not within(path, root) or path.is_symlink() or not path.is_file():
            continue
        text = buffers.get(str(path))
        if text is None:
            text = read(path, root)
        if text is None or len(text) > 200000:
            continue
        if path.name in ("settings.yaml", "settings.yml"):
            before = len(rows)
            for keys, value, line in yaml_scalars(text):
                if (
                    keys == ["system_prompt"]
                    or (
                        "prompts" in keys[:-1]
                        and re.search(
                            r"(?:^|_)(?:system|user|assistant|template|prompt)(?:_|$)",
                            keys[-1],
                            re.I,
                        )
                    )
                ) and not any(
                    re.search(
                        r"auth|token|key|proxy|oidc|secret|credential|headers|password|cookie",
                        k,
                        re.I,
                    )
                    for k in keys
                ):
                    add(path, keys, value, line)
            if len(rows) > before:
                watched.append(str(path))
            continue
        watched.append(str(path))
        if path.suffix == ".json":
            scalars = json_scalars(text)
        elif path.suffix in (".yaml", ".yml"):
            scalars = yaml_scalars(text)
        else:
            add(path, [path.stem], text, 0)
            continue
        for keys, value, line in scalars:
            if any(ROLE.search(key) for key in keys) or (
                len(value) > 32
                and keys
                and keys[-1].lower()
                not in ("version", "model", "language", "description")
            ):
                add(path, keys, value, line)
            if remaining <= 0 or len(rows) >= 80:
                break
    for path, related in [(file, tree), *modules.items()]:
        for keys, value, line in python_scalars(related):
            add(path, keys, value, line)
    # Resolve local helpers conservatively. Do not assign arbitrary nearby
    # templates to every node in the graph.
    if not rows:
        return rows, watched
    functions = {}
    members = {}
    for path, related in [(file, tree), *modules.items()]:
        for child in ast.walk(related):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                functions[path, child.lineno - 1] = child
                members.setdefault((path, child.name), []).append(child)
    for graph in graphs:
        for node in graph["nodes"]:
            path = Path(node.get("file") or file)
            first = functions.get((path, node.get("line")))
            if first is None:
                continue
            pending = [(first, 0)]
            seen = set()
            lookup = set()
            names = set()
            while pending and len(seen) < 18:
                fn, depth = pending.pop()
                if fn in seen:
                    continue
                seen.add(fn)
                for item in ast.walk(fn):
                    if isinstance(item, ast.Name):
                        names.add(item.id)
                    if not isinstance(item, ast.Call):
                        continue
                    func = item.func
                    name = getattr(func, "attr", getattr(func, "id", ""))
                    if name == "get_prompt":
                        for k in item.keywords:
                            if (
                                k.arg == "prompt_type"
                                and isinstance(k.value, ast.Constant)
                                and isinstance(k.value.value, str)
                            ):
                                lookup.add(k.value.value)
                    elif depth < 2 and (
                        isinstance(func, ast.Name)
                        or getattr(getattr(func, "value", None), "id", None)
                        in ("self", "cls")
                    ):
                        local = members.get((path, name), [])
                        if len(local) == 1:
                            pending.append((local[0], depth + 1))
            matches = [
                i
                for i, row in enumerate(rows)
                if (
                    row["file"] == str(path)
                    and (
                        any(fn.lineno - 1 <= row["line"] < fn.end_lineno for fn in seen)
                        or row["name"] in names
                    )
                )
                or row["name"].split(" · ")[-1] in lookup
            ]
            if matches:
                node["templates"] = matches
    return rows, watched
