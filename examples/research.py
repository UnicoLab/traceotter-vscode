"""Offline RAG demo. Try {"question":"How do I return a defective item?"} or {"question":"unicorns"}.

For the first question the reference chunk IDs are warranty:1 and returns:1.
The reranker prioritizes manufacturer guidance for defective items.
"""

import re
import sqlite3
from contextlib import closing
from typing_extensions import TypedDict

from langchain_core.documents import Document
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.retrievers import BaseRetriever
from langgraph.graph import START, END, StateGraph

PAGES = {
    "returns": [
        "To return an item, open Orders and select Return item. Keep the receipt and use the prepaid label.",
        "Refunds for a returned item take up to five working days.",
    ],
    "care": [
        "Return a rented item to its original location. Use the same item number on the return slip.",
        "Protect the packaging from moisture.",
    ],
    "warranty": [
        "If a product is defective, photograph the fault before shipping. Customer care will arrange a free replacement.",
        "Register the serial number within 30 days.",
    ],
}


class Research(TypedDict, total=False):
    question: str
    chunks: list[Document]
    candidates: list[Document]
    reranked: list[Document]
    answer: str


def chunk_pages(state: Research):
    """Split local policy pages on paragraph boundaries and preserve character offsets."""
    chunks = []
    for source, paragraphs in PAGES.items():
        offset = 0
        for index, text in enumerate(paragraphs, 1):
            chunks.append(
                Document(
                    id=f"{source}:{index}",
                    page_content=text,
                    metadata={
                        "source": f"{source}.md",
                        "chunk_index": index,
                        "start_index": offset,
                        "end_index": offset + len(text),
                    },
                )
            )
            offset += len(text) + 2
    return {
        "chunks": chunks,
        "question": state.get("question") or "How do I return a defective item?",
    }


class PolicyRetriever(BaseRetriever):
    chunks: list[Document]

    def _get_relevant_documents(self, query: str, *, run_manager):
        """Rank the local index with SQLite FTS5. Smaller BM25 values rank first."""
        terms = re.findall(r"[a-z0-9]{4,}", query.lower())
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE VIRTUAL TABLE policies USING fts5(body)")
            db.executemany(
                "INSERT INTO policies(body) VALUES (?)",
                [(d.page_content,) for d in self.chunks],
            )
            if not terms:
                return []
            rows = db.execute(
                "SELECT rowid, bm25(policies) FROM policies WHERE policies MATCH ? ORDER BY 2, rowid LIMIT 5",
                (" OR ".join(f'"{term}"' for term in terms),),
            )
            hits = []
            for row, score in rows:
                doc = self.chunks[row - 1]
                hits.append(
                    Document(
                        id=doc.id,
                        page_content=doc.page_content,
                        metadata={**doc.metadata, "bm25": score},
                    )
                )
            return hits


def search(state: Research):
    """Search the SQLite index using the user's question."""
    retriever = PolicyRetriever(chunks=state["chunks"])
    return {"candidates": retriever.invoke(state["question"])}


def enough_evidence(state: Research):
    return "found" if state["candidates"] else "empty"


def rerank(state: Research):
    """Boost warranty text for defects, then prefer standard returns over rental instructions."""
    ordered = []
    for doc in state["candidates"]:
        priority = (
            2
            if "defective" in state["question"].lower()
            and doc.id.startswith("warranty")
            else int(doc.id.startswith("returns"))
        )
        score = priority - doc.metadata["bm25"]
        ordered.append(
            Document(
                id=doc.id,
                page_content=doc.page_content,
                metadata={**doc.metadata, "rerank_score": score},
            )
        )
    return {
        "reranked": sorted(
            ordered, key=lambda doc: doc.metadata["rerank_score"], reverse=True
        )[:2]
    }


prompt = ChatPromptTemplate.from_messages(
    [
        ("system", "Use only these policy excerpts. Cite their IDs.\n{context}"),
        ("human", "{question}"),
    ]
)


def answer(state: Research):
    """Exercise the LangChain prompt and model callbacks without a remote model."""
    docs = state["reranked"]
    context = "\n".join(f"[{d.id}] {d.page_content}" for d in docs)
    model = FakeListChatModel(responses=[context])
    reply = (prompt | model).invoke({"question": state["question"], "context": context})
    return {"answer": reply.content}


def ask_for_details(state: Research):
    return {"answer": "No matching policy. Please describe the issue in more detail."}


builder = StateGraph(Research)
builder.add_node(chunk_pages)
builder.add_node(search)
builder.add_node(rerank)
builder.add_node(answer)
builder.add_node(ask_for_details)
builder.add_edge(START, "chunk_pages")
builder.add_edge("chunk_pages", "search")
builder.add_conditional_edges(
    "search", enough_evidence, {"found": "rerank", "empty": "ask_for_details"}
)
builder.add_edge("rerank", "answer")
builder.add_edge("answer", END)
builder.add_edge("ask_for_details", END)
agent = builder.compile()
