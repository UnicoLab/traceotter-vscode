"""Derive form hints from Python syntax without evaluating annotations or defaults."""

from __future__ import annotations

import ast
import json
import re

TYPES = {
    "str": "string",
    "int": "integer",
    "float": "number",
    "bool": "boolean",
    "list": "array",
    "List": "array",
    "Sequence": "array",
    "set": "array",
    "tuple": "array",
    "dict": "object",
    "Dict": "object",
    "Mapping": "object",
    "None": "null",
}
ATTRS = {
    "ge": "minimum",
    "le": "maximum",
    "gt": "exclusiveMinimum",
    "lt": "exclusiveMaximum",
    "min_length": "minLength",
    "max_length": "maxLength",
    "description": "description",
    "title": "title",
    "default": "default",
}
SENSITIVE = re.compile(
    r"(?i)(?:api.?key|password|token|secret|auth|credentials?|cookie|headers?|dsn|connection_string)"
)


def literal(node):
    if node is None or sum(1 for _ in ast.walk(node)) > 100:
        return None
    try:
        value = ast.literal_eval(node)
        text = json.dumps(value, allow_nan=False)
        return value if len(text) <= 1000 and not SENSITIVE.search(text) else None
    except (ValueError, TypeError, OverflowError, RecursionError):
        return None


def contract(scope, annotation):
    if annotation is None:
        return None
    budget = [160]

    def schema(expr, seen, depth=0):
        budget[0] -= 1
        if budget[0] < 0 or depth > 6:
            return {}
        if isinstance(expr, ast.Constant) and isinstance(expr.value, str):
            try:
                expr = ast.parse(expr.value, mode="eval").body
            except (SyntaxError, ValueError):
                return {}
        if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.BitOr):
            return {
                "anyOf": [schema(v, seen, depth + 1) for v in (expr.left, expr.right)]
            }
        args = []
        if isinstance(expr, ast.Subscript):
            args = (
                expr.slice.elts if isinstance(expr.slice, ast.Tuple) else [expr.slice]
            )
        base = expr.value if args else expr
        name = scope.name(base) or ast.unparse(base)
        if name == "MessagesState":
            return {"type": "object", "properties": {"messages": {"type": "array"}}}
        if name in ("Annotated", "Required", "NotRequired", "Final") and args:
            return schema(args[0], seen, depth + 1)
        if name in ("Union", "Optional") and args:
            variants = [schema(v, seen, depth + 1) for v in args[:8]]
            if name == "Optional":
                variants.append({"type": "null"})
            return {"anyOf": variants}
        if name == "Literal" and args:
            values = [literal(v) for v in args[:80]]
            return {"enum": values} if all(v is not None for v in values) else {}
        if name in TYPES:
            result = {"type": TYPES[name]}
            if result["type"] == "array" and args:
                result["items"] = schema(args[0], seen, depth + 1)
            if result["type"] == "object" and len(args) == 2:
                result["additionalProperties"] = schema(args[1], seen, depth + 1)
            return result
        cls = scope.symbols.get(getattr(base, "id", name), (None,))[0]
        if not isinstance(cls, ast.ClassDef) or name in seen:
            return {"title": name}
        if any(scope.name(b) in ("Enum", "StrEnum", "IntEnum") for b in cls.bases):
            options = [literal(n.value) for n in cls.body if isinstance(n, ast.Assign)]
            return {"enum": [v for v in options if v is not None], "title": name}
        props = {}
        required = set()
        seen = seen | {name}
        for parent in cls.bases:
            inherited = schema(parent, seen, depth + 1)
            props.update(inherited.get("properties", {}))
            required.update(inherited.get("required", []))
        total = not any(
            k.arg == "total" and literal(k.value) is False for k in cls.keywords
        )
        for stmt in cls.body:
            if not isinstance(stmt, ast.AnnAssign) or not isinstance(
                stmt.target, ast.Name
            ):
                continue
            field = stmt.target.id
            if field.startswith("_") or budget[0] < 1:
                continue
            ann = stmt.annotation
            wrapper = scope.name(ann.value) if isinstance(ann, ast.Subscript) else ""
            if wrapper == "ClassVar":
                continue
            prop = schema(ann, seen, depth + 1)
            prop["annotation"] = ast.unparse(ann)[:240]
            default = stmt.value
            val = literal(default)
            mandatory = default is None or (
                isinstance(default, ast.Constant) and default.value is ...
            )
            if isinstance(default, ast.Call) and scope.name(default.func) == "Field":
                mandatory = not default.args or (
                    isinstance(default.args[0], ast.Constant)
                    and default.args[0].value is ...
                )
                val = literal(default.args[0]) if default.args else None
                for item in default.keywords:
                    if item.arg in ("default", "default_factory"):
                        mandatory = False
                    if item.arg in ATTRS and (arg := literal(item.value)) is not None:
                        prop[ATTRS[item.arg]] = arg
                    if item.arg == "alias" and isinstance(literal(item.value), str):
                        field = literal(item.value)
            if val is not None:
                prop["default"] = val
            if SENSITIVE.search(field):
                prop.pop("default", None)
            props[field] = prop
            required.discard(field)
            if wrapper == "Required" or (
                mandatory and total and wrapper != "NotRequired"
            ):
                required.add(field)
        return {
            "type": "object",
            "title": name,
            "properties": props,
            "required": [k for k in props if k in required],
        }

    result = schema(annotation, set())
    result.setdefault("title", ast.unparse(annotation))
    return result


def inline_refs(full):
    """Expand small local schema references with cycle and size guards."""
    remaining = [400]

    def visit(value, seen, depth=0):
        remaining[0] -= 1
        if depth > 12 or remaining[0] < 0:
            return {}
        if isinstance(value, list):
            return [visit(v, seen, depth + 1) for v in value[:100] if remaining[0] > 0]
        if not isinstance(value, dict):
            return value
        ref = value.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/") and ref not in seen:
            target = full
            for key in ref[2:].split("/"):
                target = (
                    target.get(key.replace("~1", "/").replace("~0", "~"))
                    if isinstance(target, dict)
                    else None
                )
            if isinstance(target, dict):
                return visit(
                    {**target, **{k: v for k, v in value.items() if k != "$ref"}},
                    seen | {ref},
                    depth + 1,
                )
        return {
            key: visit(v, seen, depth + 1)
            for key, v in value.items()
            if key not in ("$defs", "definitions") and remaining[0] > 0
        }

    return visit(full, set())
