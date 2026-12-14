from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core.client_ip import get_client_ip
from app.core.database import get_db
from app.schemas.security import (
    AccountSecurityRequest,
    AccountSecurityStatus,
    AdministrativeAccountStatus,
    AdministrativePasswordChangeRequest,
    AdministrativePasswordChangeResponse,
    UserAccountCreateRequest,
    UserAccountCreateResponse,
    UserAccountLookupResponse,
)
from app.services.account_security_service import account_security_service

router = APIRouter()


@router.post("/accounts/consultar", response_model=AccountSecurityStatus)
def consult_account(
    payload: AccountSecurityRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AccountSecurityStatus:
    return account_security_service.consult(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
    )


@router.post("/accounts/bloquear", response_model=AccountSecurityStatus)
def lock_account(
    payload: AccountSecurityRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AccountSecurityStatus:
    return account_security_service.lock(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
        client_ip=get_client_ip(request),
    )


@router.post("/accounts/desbloquear", response_model=AccountSecurityStatus)
def unlock_account(
    payload: AccountSecurityRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AccountSecurityStatus:
    return account_security_service.unlock(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
        client_ip=get_client_ip(request),
    )


@router.post("/passwords/consultar", response_model=AdministrativeAccountStatus)
def consult_administrative_account(
    payload: AccountSecurityRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AdministrativeAccountStatus:
    return account_security_service.consult_administrative_account(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
    )


@router.post(
    "/passwords/cambiar",
    response_model=AdministrativePasswordChangeResponse,
)
def change_administrative_password(
    payload: AdministrativePasswordChangeRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> AdministrativePasswordChangeResponse:
    return account_security_service.change_administrative_password(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
        new_password=payload.nueva_contrasena,
        client_ip=get_client_ip(request),
    )


@router.post("/users/consultar", response_model=UserAccountLookupResponse)
def consult_user_account(
    payload: AccountSecurityRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> UserAccountLookupResponse:
    return account_security_service.consult_user_account(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
    )


@router.post("/users/crear", response_model=UserAccountCreateResponse)
def create_user_account(
    payload: UserAccountCreateRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> UserAccountCreateResponse:
    return account_security_service.create_user_account(
        db,
        actor_tipo_documento=_actor_claim(request, "TipoDocumento"),
        actor_identificacion=_actor_claim(request, "Identificacion"),
        target_identificacion=payload.identificacion,
        rol_id=payload.rol_id,
        confirmar_operador_sin_codigo=payload.confirmar_operador_sin_codigo,
        client_ip=get_client_ip(request),
    )


def _actor_claim(request: Request, claim: str) -> str:
    payload = getattr(request.state, "token_payload", None)
    value = payload.get(claim) if isinstance(payload, dict) else None
    if not isinstance(value, str) or not value:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token inválido o expirado.",
        )
    return value
