"""A real create_agent tool loop with a scripted, offline model. Input is {"messages": ["Track my order"]}."""

from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool


@tool
def order_status(order_id: str) -> str:
    """Check a local order."""
    return f"Order {order_id} has shipped."


class OfflineChatModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


model = OfflineChatModel(
    responses=[
        AIMessage(
            content="",
            tool_calls=[
                {"name": "order_status", "args": {"order_id": "A17"}, "id": "lookup-1"}
            ],
        ),
        AIMessage(content="Your order A17 has shipped."),
    ]
)
agent = create_agent(
    model=model,
    tools=[order_status],
    system_prompt="Use the order lookup tool before answering.",
)
