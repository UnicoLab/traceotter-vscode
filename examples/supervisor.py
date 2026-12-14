"""Offline supervisor example. Install langgraph-supervisor to run it."""

from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langgraph_supervisor import create_supervisor


class OfflineModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


specialist = create_agent(
    model=OfflineModel(responses=[AIMessage(content="All checks passed.")]),
    name="reviewer",
    system_prompt="Review the offline record.",
)
lead = OfflineModel(
    responses=[
        AIMessage(
            content="",
            tool_calls=[{"name": "transfer_to_reviewer", "args": {}, "id": "assign-1"}],
        ),
        AIMessage(content="The reviewer confirmed the record."),
    ]
)
agent = create_supervisor(
    [specialist], model=lead, prompt="Delegate checks to the reviewer."
).compile()
