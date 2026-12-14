"""A typed, offline LangChain search. No keys or network required."""

from typing import Literal

from langchain_core.runnables import RunnableLambda
from pydantic import BaseModel, Field


class Filters(BaseModel):
    terrain: Literal["coast", "forest", "mountain"]
    hours: int = Field(ge=1, le=8, description="Maximum walking time in hours")
    dog_friendly: bool = False


class TrailRequest(BaseModel):
    query: str = Field(min_length=2, description="Try seals, lighthouse or waterfall")
    filters: Filters
    avoid: list[str] = Field(default_factory=list)


class Trail(BaseModel):
    name: str
    hours: int
    dogs: bool


class TrailReport(BaseModel):
    matches: list[Trail]
    total: int
    best_match: str | None


TRAILS = [
    ("coast", "Seals & lighthouse loop", 3, True),
    ("coast", "Old lighthouse path", 2, False),
    ("forest", "Fern gully waterfall", 2, True),
    ("mountain", "Granite waterfall ridge", 6, False),
]


def search(request: TrailRequest) -> TrailReport:
    """Filter the trail guide and sort matching walks by duration."""
    limits = request.filters
    matches = [
        Trail(name=name, hours=hours, dogs=dogs)
        for terrain, name, hours, dogs in TRAILS
        if terrain == limits.terrain
        and hours <= limits.hours
        and (not limits.dog_friendly or dogs)
        and request.query.casefold() in name.casefold()
        and not any(word.casefold() in name.casefold() for word in request.avoid)
    ]
    matches.sort(key=lambda t: t.hours)
    return TrailReport(
        matches=matches,
        total=len(matches),
        best_match=matches[0].name if matches else None,
    )


agent = RunnableLambda(search)
