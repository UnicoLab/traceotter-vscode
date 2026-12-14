"""Offline interrupt. Run with interrupt handling enabled and resume with true or false."""

from typing_extensions import TypedDict
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, END, StateGraph
from langgraph.types import interrupt


class Approval(TypedDict, total=False):
    request: str
    approved: bool
    outcome: str


def ask(state: Approval):
    decision = interrupt(
        {
            "question": "Approve the draft?",
            "draft": state.get("request", "A new product note"),
            "response": "Reply with true or false",
        }
    )
    if not isinstance(decision, bool):
        raise ValueError("Expected a JSON boolean")
    return {"approved": decision}


def accept(state: Approval):
    return {"outcome": "Draft approved locally."}


def decline(state: Approval):
    return {"outcome": "Draft held for review."}


builder = StateGraph(Approval)
builder.add_node(ask)
builder.add_node(accept)
builder.add_node(decline)
builder.add_edge(START, "ask")
builder.add_conditional_edges(
    "ask",
    lambda state: "accept" if state["approved"] else "decline",
    ["accept", "decline"],
)
builder.add_edge("accept", END)
builder.add_edge("decline", END)
agent = builder.compile(checkpointer=InMemorySaver())
