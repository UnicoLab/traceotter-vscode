"""Offline LangChain expression. Input is {"city": "Lyon"}."""

from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate

prompt = ChatPromptTemplate.from_messages(
    [
        ("system", "Suggest one place to walk in the requested city."),
        ("human", "What should I see in {city}?"),
    ]
)
model = FakeListChatModel(responses=["Explore the paths along the Rhône."])
chain = prompt | model | StrOutputParser()
