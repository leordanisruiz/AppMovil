from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core.client_ip import get_client_ip
from app.core.client_metadata import classify_client_type
from app.core.database import get_db
from app.schemas.auth import (
    LoginRequest,
    LoginResponse,
    PasswordRegistrationRequest,
    PasswordRegistrationResponse,
    RegistrationIdentity,
    RegistrationValidationResponse,
)
from app.services.auth_service import auth_service

router = APIRouter()


@router.post(
    "/login",
    summary="Iniciar sesión",
    response_model=LoginResponse,
    responses={
        401: {"description": "Credenciales incorrectas."},
        423: {"description": "La cuenta está bloqueada temporalmente."},
        403: {"description": "El empleado no está activo en Kactus."},
        503: {"description": "Kactus o la configuración JWT no están disponibles."},
    },
)
def login(
    credentials: LoginRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> LoginResponse:
    return auth_service.login(
        db,
        identificacion=credentials.identificacion,
        password=credentials.password,
        client_ip=get_client_ip(request),
        client_type=classify_client_type(request.headers.get("user-agent")),
        user_agent=_get_user_agent(request),
    )


def _get_user_agent(request: Request) -> str | None:
    user_agent = request.headers.get("user-agent", "").strip()
    return user_agent[:1024] or None


@router.post(
    "/validate-registration",
    summary="Validar identidad para registro administrativo",
    status_code=status.HTTP_410_GONE,
    response_model=RegistrationValidationResponse,
    responses={
        410: {"description": "El registro público está deshabilitado."},
    },
)
def validate_registration(
    identity: RegistrationIdentity,
    db: Annotated[Session, Depends(get_db)],
) -> RegistrationValidationResponse:
    del db, identity
    raise _registration_disabled()


@router.post(
    "/register-password",
    summary="Registrar contraseña administrativa",
    status_code=status.HTTP_410_GONE,
    response_model=PasswordRegistrationResponse,
    responses={
        410: {"description": "El registro público está deshabilitado."},
    },
)
def register_password(
    credentials: PasswordRegistrationRequest,
    db: Annotated[Session, Depends(get_db)],
) -> PasswordRegistrationResponse:
    del db, credentials
    raise _registration_disabled()


def _registration_disabled() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_410_GONE,
        detail=(
            "La opción de registro ya no está disponible. "
            "Solicita la creación de tu usuario al área administrativa."
        ),
    )
