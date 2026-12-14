from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from sqlalchemy.exc import SQLAlchemyError
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.concurrency import run_in_threadpool

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.security import decode_access_token
from app.repositories.security_control_repository import security_control_repository


class JWTAuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        api_prefix = get_settings().api_v1_prefix.rstrip("/")
        is_api_request = request.url.path.startswith(f"{api_prefix}/")
        public_auth_routes = {
            f"{api_prefix}/auth/login",
            f"{api_prefix}/auth/validate-registration",
            f"{api_prefix}/auth/register-password",
        }
        is_public_route = request.url.path in public_auth_routes
        # Web video elements cannot attach Authorization headers. This route
        # validates a random, short-lived grant before streaming any bytes.
        is_video_stream_grant = request.url.path.startswith(
            f"{api_prefix}/tareas/video-stream/"
        ) and request.method == "GET"

        if (
            not is_api_request
            or is_public_route
            or is_video_stream_grant
            or request.method == "OPTIONS"
        ):
            return await call_next(request)

        authorization = request.headers.get("Authorization", "")
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token:
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "Se requiere un token Bearer válido."},
                headers={"WWW-Authenticate": "Bearer"},
            )

        try:
            payload = decode_access_token(token)
        except HTTPException as exc:
            return JSONResponse(
                status_code=exc.status_code,
                content={"detail": exc.detail},
                headers=exc.headers,
            )

        tipo_documento = payload.get("TipoDocumento")
        identificacion = payload.get("Identificacion")
        if not isinstance(tipo_documento, str) or not isinstance(identificacion, str):
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "Token inválido o expirado."},
                headers={"WWW-Authenticate": "Bearer"},
            )

        if SessionLocal is None:
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={"detail": "La base de datos no está configurada."},
            )

        try:
            lock = await run_in_threadpool(
                _read_active_lock,
                tipo_documento,
                identificacion,
            )
        except SQLAlchemyError:
            # Fail closed if lock state cannot be checked. Apply migration 013
            # before deploying this API version.
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={"detail": "No se pudo validar el estado de seguridad."},
            )

        if lock is not None:
            locked_until = lock["locked_until"]
            remaining_seconds = max(
                1,
                int((locked_until - datetime.now(timezone.utc)).total_seconds()),
            )
            if lock["lock_reason"] == "task_creation_burst":
                detail = (
                    "La cuenta fue bloqueada temporalmente por actividad inusual. "
                    "Contacta al administrador."
                )
            elif lock["lock_reason"] == "manual_super_admin":
                detail = "La cuenta fue bloqueada temporalmente por un administrador."
            else:
                detail = (
                    "Cuenta bloqueada temporalmente por varios intentos fallidos."
                )
            return JSONResponse(
                status_code=423,
                content={"detail": detail},
                headers={"Retry-After": str(remaining_seconds)},
            )

        request.state.token_payload = payload
        return await call_next(request)


def _read_active_lock(
    tipo_documento: str,
    identificacion: str,
) -> Mapping[str, Any] | None:
    if SessionLocal is None:
        return None
    with SessionLocal() as db:
        return security_control_repository.get_active_lock(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
        )
