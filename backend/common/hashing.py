"""Consistent (Rendezvous / HRW) hashing for deterministic edge selection."""

import hashlib
from typing import Any


def _score(edge_id: str, key: str) -> bytes:
    return hashlib.sha256(f"{edge_id}:{key}".encode()).digest()


def rank_edges_rendezvous(key: str, edges: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Order edges deterministically for a given cache key using Rendezvous Hashing.

    Using Highest Random Weight (HRW) instead of round-robin ensures requests for
    the same asset land on the same edge server, maximizing cache hit rate while
    only shifting ~1/N keys when an edge goes offline.
    """
    return sorted(edges, key=lambda edge: _score(str(edge["id"]), key), reverse=True)
