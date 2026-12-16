"""Explicit mobile surface. Only this prefix may bypass the browser Access gate.

Handlers are shared with WWW; mobile reads/writes use the same SQLite account,
plan and session revision rules. The old shared environment token is not valid
on this externally reachable surface: sign-in must issue an account session.
"""
from fastapi import APIRouter, Depends, HTTPException


def register_mobile_api(app, handlers, authenticate):
    def account_session(session: dict = Depends(authenticate)):
        if not session or session.get("legacy"):
            raise HTTPException(401, "Zaloguj sie na konto Training.")
        return session

    router = APIRouter(prefix="/api/mobile", tags=["mobile"])
    public = {("/auth/login", "POST"), ("/auth/register", "POST"), ("/health", "GET")}
    for (path, method), handler in handlers.items():
        router.add_api_route(path, handler, methods=[method],
                             name=f"mobile_{handler.__name__}_{method.lower()}",
                             status_code=201 if path == "/auth/register" else None,
                             dependencies=[] if (path, method) in public else [Depends(account_session)])

    # Never let an unknown API URL fall through to the SPA's HTML catch-all,
    # and never make backup/admin/security routes mobile via a generic proxy.
    def not_found(path: str = ""):
        raise HTTPException(404, "Nie znaleziono mobilnego endpointu.")

    router.add_api_route("/{path:path}", not_found, methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"], include_in_schema=False)
    app.include_router(router)
