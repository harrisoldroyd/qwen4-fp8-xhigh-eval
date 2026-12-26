"""Bearer token and tenant-scoped API key authentication helpers."""

from __future__ import annotations

import hmac
from dataclasses import dataclass


@dataclass(frozen=True)
class AuthContext:
    authenticated: bool
    scope: str
    tenant_id: str | None = None
    principal: str = "anonymous"


class TokenAuthenticator:
    """Authenticates cluster admin tokens and tenant-scoped API keys."""

    def __init__(
        self,
        admin_token: str,
        tenant_tokens: dict[str, str] | None = None,
    ):
        self.admin_token = admin_token
        self._tenant_tokens: dict[str, str] = dict(tenant_tokens or {})

    def register_tenant_token(self, tenant_id: str, token: str) -> None:
        """Associate a bearer token with a single tenant scope."""

        if not tenant_id.strip() or not token.strip():
            raise ValueError("tenant_id and token must be non-empty")
        self._tenant_tokens[tenant_id.strip()] = token.strip()

    def authenticate(self, headers: dict[str, str]) -> AuthContext:
        """Inspect HTTP headers and return an ``AuthContext``."""

        normalized = {str(k).lower(): str(v) for k, v in headers.items()}
        supplied = normalized.get("authorization", "")
        scheme, _, raw_token = supplied.partition(" ")
        token = raw_token.strip()
        if scheme.lower() != "bearer" or not token:
            return AuthContext(authenticated=False, scope="none")

        if hmac.compare_digest(token, self.admin_token):
            return AuthContext(
                authenticated=True,
                scope="admin",
                tenant_id=None,
                principal="admin",
            )

        for tenant_id, expected in sorted(self._tenant_tokens.items()):
            if hmac.compare_digest(token, expected):
                return AuthContext(
                    authenticated=True,
                    scope="tenant",
                    tenant_id=tenant_id,
                    principal=f"tenant:{tenant_id}",
                )

        return AuthContext(authenticated=False, scope="none")

    def resolve_tenant(
        self, auth: AuthContext, requested_tenant: str | None
    ) -> tuple[str | None, bool]:
        """Resolve effective tenant and return ``(tenant_id, allowed)``."""

        if not auth.authenticated:
            return None, False
        if auth.scope == "admin":
            return requested_tenant, True
        if requested_tenant is None or requested_tenant == auth.tenant_id:
            return auth.tenant_id, True
        return None, False
