from ipaddress import ip_address, ip_network

from fastapi import Request

from app.core.config import get_settings


def get_client_ip(request: Request) -> str | None:
    """Return the peer IP, trusting X-Real-IP only from configured proxies."""
    peer = _normalize_ip(request.client.host if request.client else None)
    if peer is None:
        return None

    peer_address = ip_address(peer)
    trusted_networks = []
    for value in get_settings().trusted_proxy_cidrs:
        try:
            trusted_networks.append(ip_network(value, strict=False))
        except ValueError:
            continue

    if any(peer_address in network for network in trusted_networks):
        forwarded_ip = _normalize_ip(request.headers.get("x-real-ip"))
        if forwarded_ip is not None:
            return forwarded_ip
    return peer


def _normalize_ip(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return ip_address(value.strip()).compressed
    except ValueError:
        return None
