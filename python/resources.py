"""Conservative source-only integration discovery. Never open a connection or resolve a secret."""

from __future__ import annotations

import ast
import re
from collections import defaultdict

# Only display allowlisted literal settings. Never serialize connection objects, DSNs or headers.
KINDS = [
    (
        "database",
        r"^(?:connect|create_(?:async_)?engine|SQLDatabase|MongoClient|AsyncMongoClient|Redis|AsyncRedis|ConnectionPool|Database|BigQueryClient|GraphDatabase|Neo4jGraph|SQLiteDatabase)$",
    ),
    (
        "vector store",
        r"^(?:FAISS|Chroma|ChromaDB|Pinecone(?:VectorStore|Client)?|Qdrant(?:Client|VectorStore)?|Milvus(?:Client)?|PGVector(?:Store)?|Weaviate(?:Client|VectorStore)?|ElasticsearchStore|InMemoryVectorStore|.*VectorStore)$",
    ),
    (
        "retriever",
        r"(?:Retriever|as_retriever|similarity_search(?:_with_(?:relevance_)?score)?|max_marginal_relevance_search)$",
    ),
    (
        "chunking",
        r"(?:TextSplitter|Chunker|split_documents|split_text|create_documents)$",
    ),
    ("embedding", r"(?:Embeddings|EmbeddingModel|embed_documents|embed_query)$"),
    (
        "memory",
        r"(?:Saver|Checkpointer|ConversationBufferMemory|MemoryStore|ChatMessageHistory|InMemoryStore|RedisStore)$",
    ),
    (
        "model",
        r"^(?:Chat[A-Z]\w*|AzureOpenAI|OpenAI|Anthropic|HuggingFaceEndpoint|init_chat_model|.*(?:ChatModel|LLM))$",
    ),
    ("reranker", r"(?:Rerank|Reranker|CrossEncoder|rerank)$"),
    ("loader", r"Loader$"),
]
AUTH = re.compile(
    r"^(?:api_?key|.*_api_key|password|token|access_token|auth|credentials?|secret|headers|authorization|client_secret|private_key)$",
    re.I,
)
CONNECTION_KEYS = {
    "url",
    "connection_string",
    "dsn",
    "uri",
    "connection",
    "database_url",
    "db_uri",
    "redis_url",
}
OPTIONS = {
    "model",
    "model_name",
    "deployment_name",
    "azure_deployment",
    "temperature",
    "k",
    "fetch_k",
    "top_k",
    "search_type",
    "score_threshold",
    "chunk_size",
    "chunk_overlap",
    "collection_name",
    "index_name",
    "distance_strategy",
    "dimensions",
}
METHODS = {
    "from_uri",
    "from_url",
    "from_documents",
    "from_texts",
    "from_existing_index",
    "from_connection_string",
    "from_pretrained",
    "from_tiktoken_encoder",
    "driver",
    "load_local",
    "from_llm",
    "from_vector_store",
}
URL = re.compile(
    r"(?i)\b([a-z][a-z0-9+.-]{1,28}://)([^/\s@]+@)?([^?\s'\"<>]*)(?:\?[^\s'\"<>]*)?"
)
SECRET_VALUE = re.compile(
    r"""(?ix)(\b(?:password|passwd|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|cookie|token|dsn|database_url)\b["']?\s*[:=]\s*["']?(?:bearer\s+)?)([^"'\s,;)}]+)"""
)
TOKEN = re.compile(
    r"(?i)(?:\bbearer\s+[a-z0-9._~+/-]+=*|\b(?:sk-|ghp_|github_pat_)[a-z0-9_-]{10,})"
)


def redact(text):
    if not isinstance(text, str):
        return text

    def url(m):
        scheme = m[1]
        if scheme.lower() in ("https://", "http://", "file://", "s3://", "gs://"):
            return scheme + ("[masked]@" if m[2] else "") + m[3]
        return scheme + "[masked]"

    return TOKEN.sub("[masked]", SECRET_VALUE.sub(r"\1[masked]", URL.sub(url, text)))


def safe_strings(value):
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, list):
        return [safe_strings(item) for item in value]
    if isinstance(value, dict):
        return {key: safe_strings(v) for key, v in value.items()}
    return value


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        return (base + "." if base else "") + node.attr
    return ""


def env_key(node):
    if isinstance(node, ast.Subscript) and dotted(node.value) in (
        "os.environ",
        "environ",
    ):
        key = node.slice
    elif (
        isinstance(node, ast.Call)
        and dotted(node.func)
        in ("os.getenv", "getenv", "os.environ.get", "environ.get")
        and node.args
    ):
        key = node.args[0]
    else:
        return None
    if (
        isinstance(key, ast.Constant)
        and isinstance(key.value, str)
        and re.fullmatch(r"[a-zA-Z_]\w{0,99}", key.value)
    ):
        return key.value
    return None


def inspect_source(tree, file, graphs):
    """Attach resource uses by following named bindings and helper calls within one module."""
    aliases = {}
    bindings = {}
    owners = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for item in n.names:
                aliases[item.asname or item.name] = item.name
        if isinstance(n, ast.ImportFrom):
            for item in n.names:
                aliases[item.asname or item.name] = (n.module or "") + "." + item.name
        if isinstance(n, (ast.Assign, ast.AnnAssign)) and n.value:
            for t in n.targets if isinstance(n, ast.Assign) else [n.target]:
                if isinstance(t, ast.Name):
                    bindings[t.id] = n.value
                    owners[n.value] = t.id
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bindings[n.name] = n

    def follow(expr, depth=0):
        if depth < 5 and isinstance(expr, ast.Name) and expr.id in bindings:
            return follow(bindings[expr.id], depth + 1)
        return expr

    def dependencies(expr):
        result = set()
        todo = [expr]
        while todo and len(result) < 10000:
            node = todo.pop()
            if node in result:
                continue
            result.add(node)
            if (
                isinstance(node, ast.Name)
                and isinstance(node.ctx, ast.Load)
                and node.id in bindings
            ):
                todo.append(bindings[node.id])
            todo.extend(ast.iter_child_nodes(node))
        return result

    inventory = []
    by_line = defaultdict(list)
    for call in ast.walk(tree):
        if not isinstance(call, ast.Call):
            continue
        by_line[call.lineno - 1].append(call)
        parts = dotted(call.func).split(".")
        parts = aliases.get(parts[0], parts[0]).split(".") + parts[1:]
        name = parts[-2] if len(parts) > 1 and parts[-1] in METHODS else parts[-1]
        kind = next((k for k, p in KINDS if re.search(p, name)), None)
        if not kind or name in {"ChatPromptTemplate", "ChatMessage", "ChatGeneration"}:
            continue
        if name == "connect" and len(parts) < 2:
            continue
        if name == "connect":
            name = parts[-2] + ".connect"
        row = dict(
            kind=kind,
            driver=name,
            line=call.lineno - 1,
            file=str(file),
            binding=owners.get(call, ""),
            options={},
            auth=[],
            env=[],
            nodes=[],
        )
        if name == "sqlite3.connect" and call.args:
            path = follow(call.args[0])
            row["options"]["storage"] = (
                "In memory"
                if isinstance(path, ast.Constant) and path.value == ":memory:"
                else "SQLite"
            )
        args = [(k.arg, k.value) for k in call.keywords if k.arg]
        if call.args and kind in ("database", "vector store", "memory"):
            args.append(("uri", call.args[0]))
        if call.args and kind == "model":
            args.append(("model", call.args[0]))
        for k, arg in list(args):
            expr = follow(arg)
            if k == "search_kwargs" and isinstance(expr, ast.Dict):
                args.extend(
                    (key.value, v)
                    for key, v in zip(expr.keys, expr.values)
                    if isinstance(key, ast.Constant) and isinstance(key.value, str)
                )
        for k, arg in args:
            expr = follow(arg)
            for item in ast.walk(expr):
                ref = env_key(item)
                if ref and ref not in row["env"]:
                    row["env"].append(ref)
            if AUTH.match(k):
                row["auth"].append(k)
                if (
                    isinstance(expr, ast.Constant)
                    and isinstance(expr.value, str)
                    and expr.value
                ):
                    row["literal"] = True
            if isinstance(expr, ast.Constant):
                value = expr.value
                if k in CONNECTION_KEYS and isinstance(value, str) and "://" in value:
                    scheme = value.partition("://")[0]
                    if re.fullmatch("[a-zA-Z0-9+.-]{1,28}", scheme):
                        row["options"]["protocol"] = scheme
                    if "@" in value or SECRET_VALUE.search(value):
                        row["literal"] = True
                if (
                    k in OPTIONS
                    and isinstance(value, (int, float, str))
                    and len(str(value)) <= 120
                    and not (isinstance(value, str) and "://" in value)
                ):
                    row["options"][k] = redact(value)
        inventory.append((call, row))
    if not inventory:
        return []
    for graph in graphs:
        uses = {}
        for node in graph["nodes"]:
            if node.get("file") != str(file):
                continue
            start = node["line"]
            roots = [
                n for n in bindings.values() if getattr(n, "lineno", 0) - 1 == start
            ]
            if not roots:
                roots = by_line[start]
            uses[node["id"]] = set().union(*(dependencies(n) for n in roots))
        items = []
        for call, row in sorted(inventory, key=lambda item: item[1]["line"]):
            linked = [key for key, refs in uses.items() if call in refs]
            items.append({**row, "nodes": linked})
            for node in graph["nodes"]:
                if node["id"] not in linked:
                    continue
                if row["kind"] == "model":
                    options = row["options"]
                    model = (
                        options.get("model")
                        or options.get("model_name")
                        or options.get("azure_deployment")
                    )
                    if model:
                        node["model"] = model
        graph.setdefault("resources", []).extend(items)
    return [row for _, row in inventory]
