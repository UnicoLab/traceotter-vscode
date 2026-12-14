"""Offline Deep Agents delegation example. Install deepagents in your project to run it."""

from deepagents import create_deep_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage


class OfflineModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


specialist = {
    "name": "policy-expert",
    "description": "Check the warranty policy.",
    "system_prompt": "Reply using the offline warranty handbook.",
    "model": OfflineModel(
        responses=[AIMessage(content="The warranty lasts two years.")]
    ),
}
lead = OfflineModel(
    responses=[
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "task",
                    "id": "delegate-1",
                    "args": {
                        "description": "How long does coverage last?",
                        "subagent_type": "policy-expert",
                    },
                }
            ],
        ),
        AIMessage(content="The policy expert confirmed two years of coverage."),
    ]
)
agent = create_deep_agent(
    model=lead,
    subagents=[specialist],
    system_prompt="Delegate policy questions.",
    name="concierge",
)
