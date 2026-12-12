"""Keep provider-reported identifiers separate from persistent model selection IDs."""
import re


def with_upstream_model(usage, reported):
    if not isinstance(reported, str) or not re.fullmatch(r"[\w][\w.:/-]{0,149}", reported):
        return usage
    if reported.endswith("-chat") or reported in ("auto-free", "hermes-agent") or "::" in reported:
        return usage
    if isinstance(usage, dict) and usage.get("upstream_model"):
        return usage
    return {**(usage if isinstance(usage, dict) else {}), "upstream_model": reported}
