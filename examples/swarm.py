"""Offline LangGraph swarm. Install langgraph-swarm to run this handoff."""

from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langgraph_swarm import create_handoff_tool, create_swarm


class OfflineModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


handoff = create_handoff_tool(agent_name="billing")
reception = create_agent(
    model=OfflineModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[{"name": handoff.name, "id": "route-1", "args": {}}],
            )
        ]
    ),
    tools=[handoff],
    system_prompt="Hand over invoice requests to billing.",
    name="reception",
)
billing = create_agent(
    model=OfflineModel(
        responses=[AIMessage(content="The invoice was paid yesterday.")]
    ),
    system_prompt="Check the offline ledger.",
    name="billing",
)
agent = create_swarm([reception, billing], default_active_agent="reception").compile()
