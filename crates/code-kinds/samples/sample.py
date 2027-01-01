#!/usr/bin/env python3
"""A module's
docstring."""
from dataclasses import dataclass
import os.path as path

MAX_ITEMS = 10


@dataclass(frozen=True)
class Point(Base, metaclass=Meta):
    """A point."""

    x: float = 0.0
    names: list[str] | None = None

    @property
    def far(self) -> bool:
        return self.x > 1e3 and not self.names

    async def move(self, by: int, *rest, scale=2, **options) -> "Point":
        # Moves it.
        await sleep(0x1F)
        text = f"moved {self.x!r} by {by:>{scale}} {'a' + 'b'}"
        query = """
            select not_code(x) -- "quoted"
        """
        print(text, query, sep="\n", end=r'\d')
        return Point(x=self.x + by)


def first(items, /, default=None):
    try:
        return next(i for i in items if isinstance(i, int) and i is not None)
    except (StopIteration, ValueError) as error:
        raise KeyError(MAX_ITEMS) from error
    finally:
        pass


match path.sep:
    case "/" | "\\":
        total = sum(map(lambda n: n ** 2, [1, 2, True]))
