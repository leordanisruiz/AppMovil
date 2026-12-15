def classify_client_type(user_agent: str | None) -> str:
    """Classify the requesting client for audit only; this is not authentication."""
    value = (user_agent or "").strip().lower()
    if not value:
        return "desconocido"
    if "portaloperadores/" in value:
        return "movil"
    if "mozilla/" in value or any(
        token in value
        for token in ("chrome/", "chromium/", "edg/", "firefox/", "safari/")
    ):
        return "web"
    return "desconocido"
