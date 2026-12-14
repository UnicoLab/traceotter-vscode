"""Offline support workflow. Try {"question": "Can I return my order?"} or {"question": "Help!"}."""

from typing_extensions import TypedDict

from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langgraph.graph import END, START, StateGraph


class Ticket(TypedDict, total=False):
    question: str
    topic: str
    policy: str
    reply: str
    attempts: int
    approved: bool


prompt = ChatPromptTemplate.from_messages(
    [
        ("system", "You help customers with returns. Use only this policy: {policy}"),
        ("human", "{question}"),
    ]
)
# Two deterministic responses make the review loop easy to inspect.
model = FakeListChatModel(
    responses=[
        "You can return your order.",
        "You can return an unused order within 30 days. Keep your receipt.",
    ]
)


def classify(state: Ticket):
    """Route return requests to the policy team."""
    question = state.get("question", "Can I return my order?")
    return {
        "topic": "returns" if "return" in question.lower() else "other",
        "question": question,
    }


def lookup_policy(state: Ticket):
    """Read the local policy for this topic."""
    policies = {
        "returns": "Unused items can be returned within 30 days with a receipt."
    }
    return {"policy": policies[state["topic"]]}


async def draft_reply(state: Ticket):
    """Generate an answer grounded in the selected policy."""
    chain = prompt | model | StrOutputParser()
    reply = await chain.ainvoke(
        {"question": state["question"], "policy": state["policy"]}
    )
    return {"reply": reply, "attempts": state.get("attempts", 0) + 1}


def review(state: Ticket):
    """Check that the reply includes the return window."""
    return {"approved": "30 days" in state["reply"]}


def handoff(state: Ticket):
    """Pass other topics to a person."""
    return {"reply": "A support specialist will follow up."}


def next_step(state: Ticket):
    if state["approved"]:
        return "approved"
    return "retry" if state["attempts"] < 2 else "escalate"


builder = StateGraph(Ticket)
builder.add_node(classify)
builder.add_node(lookup_policy)
builder.add_node(draft_reply)
builder.add_node(review)
builder.add_node(handoff)
builder.add_edge(START, "classify")
builder.add_conditional_edges(
    "classify",
    lambda s: s["topic"],
    {
        "returns": "lookup_policy",
        "other": "handoff",
    },
)
builder.add_edge("lookup_policy", "draft_reply")
builder.add_edge("draft_reply", "review")
builder.add_conditional_edges(
    "review",
    next_step,
    {
        "approved": END,
        "retry": "draft_reply",
        "escalate": "handoff",
    },
)
builder.add_edge("handoff", END)
agent = builder.compile()
