"""The client address the api trusts: the per-IP rate limits and the access log use the same one.

``TRUSTED_PROXY_HOPS`` is how many proxies in front of the api each append one entry to
``X-Forwarded-For``. ``0`` (nginx, Docker Compose): the socket peer, which Uvicorn's
``--proxy-headers`` took from nginx; nginx overwrites the header, and only nginx can reach the
api port. ``2`` (Firebase Hosting, then Cloud Run's front end; ADR-013).

Why the shape of the header decides (LP-01 / S-05, 25 Dec 2026):

* Cloud Run's front end always appends exactly one entry, the address that connected to it. So
  the right-most entry is never the caller's choice: through Hosting it is Hosting's egress
  address; on a direct call to the ``run.app`` URL it is the caller's own address.
* Firebase Hosting replaces whatever ``X-Forwarded-For`` the browser sent with the one address it
  saw (checked live on 25 Dec 2026: a value sent through Hosting never reached the api). So a
  request that came through Hosting has **exactly** ``hops`` entries, the left-most being the
  client.
* Any other count means the request did not come through the whole chain: one entry is a direct
  call with no header of its own, three or more a direct call that wrote its own entries. The
  left entries are then the caller's own invention, and the only trustworthy address is the
  right-most, which Cloud Run wrote.
* What the shape cannot tell apart is a direct caller who writes exactly ``hops - 1`` entries
  (``"<forged>, <caller>"`` looks like ``"<client>, <Hosting>"``). That caller still picks its
  key, including another client's address (residual risk, ADR-013). Every header can be forged,
  so the only thing that closes it is a network control in front of Cloud Run (an external load
  balancer with Cloud Armor, so the ``run.app`` URL can be closed): an owner decision.
* Why the right-most address is not counted as well: through Hosting it is Hosting's egress
  address, shared by many or all users (Google does not publish how many there are, so assume
  one). A counter on it is a bucket every user shares: about ten addresses, each under its own
  limit, could fill it and lock everyone out of link previews and the right sign-in error. The
  access log still records it as ``edge_ip``, so a direct call can be seen, never counted.

An entry that is not a plain IP address (a port, a name, markup) is never used.
"""

import ipaddress
from collections.abc import Iterable


def forwarded_entries(values: Iterable[str]) -> list[str]:
    """Every ``X-Forwarded-For`` entry, left to right, across repeated header lines."""
    return [part.strip() for value in values for part in value.split(",")]


def _plain_ip(value: str) -> str | None:
    """``value`` as a canonical IP address (one spelling per client), or None if it is not one.

    An IPv6 address with a scope id (``fe80::1%<anything>``) is refused: ``ipaddress`` accepts any
    text after the ``%``, so a caller could put free text of any length into the counter key and
    the log (a key past about 2.7 KB made Postgres refuse the index row: a 500). An IPv4-mapped
    IPv6 address is keyed as its IPv4 address, so one client has one key.
    """
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address):
        if address.scope_id is not None:
            return None
        if address.ipv4_mapped is not None:
            return address.ipv4_mapped.compressed
    return address.compressed


def edge_ip(entries: list[str], hops: int) -> str | None:
    """The address the nearest trusted proxy saw (the right-most entry), when hops > 0.

    On Cloud Run its front end wrote it, so no caller can choose it.
    """
    if hops == 0 or not entries:
        return None
    return _plain_ip(entries[-1])


def trusted_client_ip(entries: list[str], peer: str | None, hops: int) -> str | None:
    """The client address to key per-IP limits on and to log (see the module docstring).

    ``hops == 0``: the socket peer. ``n`` entries for ``n`` hops: the left-most, which the
    outermost trusted proxy wrote. Any other count: the right-most, which the nearest one wrote.
    An unusable entry falls back to the right-most, then to the socket peer.
    """
    if hops == 0 or not entries:
        return peer
    chosen = entries[-hops] if len(entries) == hops else entries[-1]
    return _plain_ip(chosen) or edge_ip(entries, hops) or peer
