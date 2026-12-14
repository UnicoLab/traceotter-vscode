"""Framework-independent adapters for documents, process measurements and optional integrations."""

from __future__ import annotations

import hashlib
import importlib.metadata
import math
import os
from pathlib import Path
import re
import sys
import threading
import time
import tracemalloc

try:
    import resource
except ImportError:
    resource = None

SCORE_KEYS = (
    "rerank_score",
    "relevance_score",
    "similarity_score",
    "similarity",
    "distance",
    "bm25",
    "_score",
    "score",
    "relevance",
    "cosine_similarity",
)
DOC_KEYS = (
    "reranked",
    "ranked_documents",
    "ranked",
    "matches",
    "hits",
    "results",
    "retrieved_documents",
    "source_documents",
    "documents",
    "docs",
    "chunks",
    "context",
    "passages",
    "artifact",
)


def field(obj, *keys):
    for key in keys:
        val = obj.get(key) if isinstance(obj, dict) else getattr(obj, key, None)
        if val is not None:
            return val
    return None


def number(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def describe_documents(output, kind, name, query, clean, stage=None):
    """Preserve original positions and score units, including zero and negative distances."""
    key = None
    items = output
    if isinstance(output, dict):
        key = next(
            (k for k in DOC_KEYS if isinstance(output.get(k), (list, tuple))), None
        )
        if key is not None:
            items = output[key]
    elif kind == "tool":
        items = field(output, "artifact")
    if not isinstance(items, (tuple, list)):
        return None
    if not stage:
        if key == "chunks" or re.search("chunk|split|preprocess", name, re.I):
            stage = "chunks"
        elif key in ("reranked", "ranked_documents", "ranked") or re.search(
            "re.?rank|compress", name, re.I
        ):
            stage = "rerank"
        else:
            stage = "retrieval"
    explicit = (
        kind in ("retriever", "custom")
        or key not in (None, "context", "artifact", "results")
        or stage != "retrieval"
    )
    if not items and not explicit:
        return None
    records = []
    total_chars = 0
    for index, item in enumerate(items[:100], 1):
        extra_score = None
        if isinstance(item, (tuple, list)) and len(item) == 2 and number(item[1]):
            item, extra_score = item
        if isinstance(item, str) and explicit:
            text = item
        else:
            text = field(item, "page_content", "text", "content")
        if not isinstance(text, str) or (
            not explicit and not field(item, "page_content", "metadata", "_id")
        ):
            return None
        meta = field(item, "metadata")
        meta = meta if isinstance(meta, dict) else {}
        scores = {}
        for metric in SCORE_KEYS:
            score = field(item, metric)
            if score is None:
                score = meta.get(metric)
            if number(score):
                scores[metric] = score
        if extra_score is not None:
            scores["returned_score"] = extra_score
        doc_id = (
            field(item, "id", "_id", "chunk_id") if not isinstance(item, str) else None
        )
        if doc_id is None:
            doc_id = field(meta, "chunk_id", "id", "_id", "doc_id", "document_id")
        if doc_id is not None and not isinstance(doc_id, (int, str)):
            doc_id = None
        source = field(meta, "source", "file_path", "url", "title", "document_id")
        if source is None and isinstance(item, dict):
            source = field(item, "source", "title")
        source = clean(str(source)[:300]) if isinstance(source, (str, int)) else ""
        limit = min(6000, max(0, 84000 - total_chars))
        total_chars += min(len(text), limit)
        text_sample = clean(text[:limit])
        record = dict(
            rank=index,
            id=clean(str(doc_id)[:256]) if doc_id is not None else None,
            source=source,
            content=text_sample,
            chars=len(text),
            truncated=len(text) > limit,
            metadata=clean(meta, budget=[2400]),
            scores=scores,
            digest=hashlib.sha256(
                text_sample.encode("utf8", errors="replace")
            ).hexdigest()[:16]
            if text_sample and len(text) <= limit
            else None,
        )
        records.append(record)
    return dict(
        stage=stage,
        query=query,
        items=records,
        total=len(items),
        truncated=len(records) < len(items),
    )


def query_text(value, clean):
    if isinstance(value, dict):
        value = field(value, "query", "question", "input", "search_query", "search")
    return clean(value[:1600]) if isinstance(value, str) else ""


def fault(error):
    text = (type(error).__name__ + " " + str(error))[:3000].lower()
    for category, pattern in [
        (
            "Authentication",
            r"unauthori[sz]ed|authentication|invalid.*(?:api.?key|credential)|access denied|forbidden|password.*failed|\b40[13]\b",
        ),
        (
            "Connection",
            r"connection|connecterror|operationalerror|timed? ?out|name resolution|network is unreachable|could not open database|sslerror|certificate verify",
        ),
        ("Rate limit", r"rate.?limit|\b429\b|quota exceeded"),
        ("Memory", r"memoryerror|out of memory|resource exhausted"),
        ("Recursion", r"recursion.?limit|graphrecursionerror"),
    ]:
        if re.search(pattern, text):
            return category
    return None


def versions():
    result = {}
    for package in (
        "langchain",
        "langchain-core",
        "langgraph",
        "deepagents",
        "langgraph-swarm",
        "langgraph-supervisor",
    ):
        try:
            result[package] = importlib.metadata.version(package)
        except Exception:
            continue
    return {"python": sys.version.split()[0], **result}


def memory():
    values = {}
    if resource and (sys.platform == "darwin" or sys.platform.startswith("linux")):
        values["peakRss"] = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss) * (
            1 if sys.platform == "darwin" else 1024
        )
    if tracemalloc.is_tracing():
        values["heap"], values["peakHeap"] = tracemalloc.get_traced_memory()
    return values


def sqlite_observer(emit):
    """Observe successful handle creation. Never read or emit paths, statements or parameters."""
    if not hasattr(sys, "addaudithook"):
        return
    count = 0

    def audit(event, _args):
        nonlocal count
        if event == "sqlite3.connect/handle" and count < 100:
            count += 1
            try:
                emit(dict(type="connection", driver="SQLite", status="opened"))
            except Exception:
                pass

    sys.addaudithook(audit)


class ProjectTimings:
    """Track inclusive wall time for project Python frames, including new worker threads.

    Each generator or coroutine resume starts a new interval. Never read locals.
    """

    def __init__(self, root):
        self.root = root
        self.files = {}
        self.started = {}
        self.totals = {}
        self.running = False

    def begin(self):
        if sys.getprofile() or getattr(threading, "getprofile", lambda: True)():
            return
        self.running = True
        threading.setprofile(self.observe)
        sys.setprofile(self.observe)

    def project_file(self, filename):
        if not filename.endswith(".py") or len(self.files) > 4096:
            return None
        try:
            path = Path(filename).resolve()
            rel = path.relative_to(self.root)
        except (ValueError, RuntimeError, OSError):
            return None
        if (
            any(part in (".venv", "venv", "site-packages") for part in rel.parts)
            or path.parent == Path(__file__).parent
        ):
            return None
        return str(rel)

    def observe(self, frame, event, arg):
        if not self.running or event not in ("call", "return"):
            return
        code = frame.f_code
        filename = code.co_filename
        if filename not in self.files:
            if len(self.files) > 4096:
                return
            self.files[filename] = self.project_file(filename)
        file = self.files[filename]
        if not file or code.co_name.startswith("<"):
            return
        key = (
            file,
            code.co_firstlineno - 1,
            getattr(code, "co_qualname", code.co_name),
        )
        if event == "call":
            if len(self.totals) < 512 or key in self.totals:
                self.started[id(frame)] = time.perf_counter()
        else:
            start = self.started.pop(id(frame), None)
            if start is not None:
                elapsed = (time.perf_counter() - start) * 1000
                row = self.totals.setdefault(
                    key,
                    dict(
                        file=file,
                        line=key[1],
                        name=key[2],
                        intervals=0,
                        duration=0.0,
                        maximum=0.0,
                    ),
                )
                row["intervals"] += 1
                row["duration"] += elapsed
                row["maximum"] = max(row["maximum"], elapsed)

    def finish(self):
        if self.running:
            self.running = False
            if sys.getprofile() == self.observe:
                sys.setprofile(None)
            if threading.getprofile() == self.observe:
                threading.setprofile(None)
        return sorted(
            self.totals.values(), key=lambda row: row["duration"], reverse=True
        )[:30]


class Profile:
    def __init__(self, emit, enable):
        self.emit = emit
        self.requested = enable
        self.stop = threading.Event()
        self.baseline = None
        self.own = False
        self.root = Path.cwd().resolve()
        self.timings = ProjectTimings(self.root)

    def begin(self):
        if self.requested:
            self.own = not tracemalloc.is_tracing()
            if self.own:
                tracemalloc.start(1)
            self.baseline = tracemalloc.take_snapshot()
        self.start = time.perf_counter()
        self.cpu = time.process_time()
        self.initial = memory()
        self.emit(dict(type="sample", at=0, **self.initial))
        self.worker = threading.Thread(target=self.sample_loop, daemon=True)
        self.worker.start()
        if self.requested:
            self.timings.begin()

    def sample_loop(self):
        # Bound traffic even for hour-long calls.
        while not self.stop.wait(0.25):
            elapsed = time.perf_counter() - self.start
            self.emit(dict(type="sample", at=round(elapsed * 1000, 2), **memory()))
            if elapsed > 120 and self.stop.wait(1.75):
                return

    def finish(self):
        methods = self.timings.finish()
        self.stop.set()
        self.worker.join(timeout=1)
        result = dict(
            type="profile",
            at=round((time.perf_counter() - self.start) * 1000, 2),
            cpu=round((time.process_time() - self.cpu) * 1000, 2),
            **memory(),
            allocations=[],
            methods=methods,
        )
        if self.baseline is not None and tracemalloc.is_tracing():
            snapshot = tracemalloc.take_snapshot()
            if self.own:
                tracemalloc.stop()
            for item in snapshot.compare_to(self.baseline, "lineno"):
                frame = item.traceback[0]
                path = Path(frame.filename)
                if (
                    item.size_diff <= 0
                    or path.suffix != ".py"
                    or not path.is_absolute()
                ):
                    continue
                try:
                    rel = path.resolve().relative_to(self.root)
                except (ValueError, OSError):
                    continue
                if (
                    "site-packages" in rel.parts
                    or rel.parts[0] in (".venv", "venv")
                    or path.parent == Path(__file__).parent
                ):
                    continue
                result["allocations"].append(
                    dict(
                        file=str(rel),
                        line=frame.lineno - 1,
                        bytes=item.size_diff,
                        blocks=item.count_diff,
                    )
                )
                if len(result["allocations"]) == 12:
                    break
        self.emit(result)


def environment_status(names):
    return {
        k: bool(os.environ.get(k))
        for k in names[:100]
        if isinstance(k, str) and re.fullmatch(r"[a-zA-Z_]\w{0,99}", k)
    }
