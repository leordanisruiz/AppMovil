import logging
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any, NoReturn

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.repositories.operador_repository import OperadorRepository
from app.repositories.security_control_repository import SecurityControlRepository
from app.repositories.usuario_app_repository import UsuarioAppRepository
from app.core.security import hash_initial_password, hash_password
from app.schemas.security import (
    AccountSecurityStatus,
    AdministrativeAccountStatus,
    AdministrativePasswordChangeResponse,
    UserAccountCreateResponse,
    UserAccountLookupResponse,
)

logger = logging.getLogger(__name__)


class AccountSecurityService:
    def __init__(
        self,
        operator_repository: OperadorRepository,
        user_repository: UsuarioAppRepository,
        security_repository: SecurityControlRepository,
    ) -> None:
        self._operator_repository = operator_repository
        self._user_repository = user_repository
        self._security_repository = security_repository

    def consult(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
    ) -> AccountSecurityStatus:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_target(db, target_identificacion)
            state = self._security_repository.get_account_security_state(
                db,
                tipo_documento=str(target["TipoDocumento"]),
                identificacion=str(target["Identificacion"]),
            )
        except HTTPException:
            raise
        except SQLAlchemyError as exc:
            self._raise_database_unavailable(exc)
        return _to_status(target_identificacion, state)

    def lock(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
        client_ip: str | None,
    ) -> AccountSecurityStatus:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_target(db, target_identificacion)
            target_type = str(target["TipoDocumento"])
            target_id = str(target["Identificacion"])
            if (target_type, target_id) == (
                actor_tipo_documento,
                actor_identificacion,
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="No puedes bloquear tu propia cuenta de Super Admin.",
                )
            current_state = self._security_repository.get_account_security_state(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
            )
            if _is_blocked(current_state):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="La cuenta ya tiene un bloqueo activo.",
                )
            state = self._security_repository.manually_lock_account(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                actor_tipo_documento=actor_tipo_documento,
                actor_identificacion=actor_identificacion,
                ip_address=client_ip,
                lock_minutes=15,
            )
        except HTTPException:
            raise
        except SQLAlchemyError as exc:
            db.rollback()
            self._raise_database_unavailable(exc)
        logger.warning("A Super Admin manually locked an account for 15 minutes.")
        return AccountSecurityStatus(
            identificacion=target_id,
            bloqueada=True,
            bloqueada_hasta=state["locked_until"],
            motivo=state["lock_reason"],
            mensaje="La cuenta quedó bloqueada por 15 minutos.",
        )

    def unlock(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
        client_ip: str | None,
    ) -> AccountSecurityStatus:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_target(db, target_identificacion)
            target_type = str(target["TipoDocumento"])
            target_id = str(target["Identificacion"])
            current_state = self._security_repository.get_account_security_state(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
            )
            if not _is_blocked(current_state):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="La cuenta no tiene un bloqueo activo.",
                )
            self._security_repository.manually_unlock_account(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                actor_tipo_documento=actor_tipo_documento,
                actor_identificacion=actor_identificacion,
                ip_address=client_ip,
            )
        except HTTPException:
            raise
        except SQLAlchemyError as exc:
            db.rollback()
            self._raise_database_unavailable(exc)
        logger.warning("A Super Admin manually unlocked an account.")
        return AccountSecurityStatus(
            identificacion=target_id,
            bloqueada=False,
            mensaje="La cuenta fue desbloqueada.",
        )

    def consult_administrative_account(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
    ) -> AdministrativeAccountStatus:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_administrative_target(db, target_identificacion)
        except HTTPException:
            raise
        except SQLAlchemyError as exc:
            self._raise_database_unavailable(exc)
        return AdministrativeAccountStatus(
            identificacion=str(target["Identificacion"]),
            nombre_completo=str(target["NombreCompleto"] or ""),
            mensaje="La cuenta administrativa existe y puede cambiar su contraseña.",
        )

    def change_administrative_password(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
        new_password: str,
        client_ip: str | None,
    ) -> AdministrativePasswordChangeResponse:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_administrative_target(db, target_identificacion)
            target_type = str(target["TipoDocumento"])
            target_id = str(target["Identificacion"])
            password_hash = hash_password(new_password)
            updated = self._user_repository.update_password_hash(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                password_hash=password_hash,
            )
            if not updated:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="No se encontró una cuenta administrativa para esa identificación.",
                )
            self._security_repository.record_administrative_password_change(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                actor_tipo_documento=actor_tipo_documento,
                actor_identificacion=actor_identificacion,
                ip_address=client_ip,
            )
        except HTTPException:
            db.rollback()
            raise
        except SQLAlchemyError as exc:
            db.rollback()
            self._raise_database_unavailable(exc)
        logger.warning("A Super Admin changed an administrative account password.")
        return AdministrativePasswordChangeResponse(
            identificacion=target_id,
            mensaje="La contraseña de la cuenta administrativa fue cambiada.",
        )

    def consult_user_account(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
    ) -> UserAccountLookupResponse:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_target(db, target_identificacion)
            self._require_active_employee(target)
            has_operator_code = _employee_has_code(target)
            app_user = self._user_repository.get_by_identity(
                db,
                tipo_documento=str(target["TipoDocumento"]),
                identificacion=str(target["Identificacion"]),
            )
        except HTTPException:
            raise
        except SQLAlchemyError as exc:
            self._raise_database_unavailable(exc)

        target_type = _person_type(target)
        if has_operator_code:
            message = (
                "No se puede crear usuario porque es un operador con código. "
                "Debe ingresar con su identificación y usar su código de operación como contraseña."
            )
        elif app_user is not None:
            message = "Esta persona ya tiene un usuario creado en la aplicación."
        elif target_type == "OPERADOR":
            message = (
                "El usuario a registrar es un Operador, el cual no tiene código. "
                "¿Desea crearle usuario?"
            )
        else:
            message = "Persona activa encontrada. Selecciona el rol que tendrá en la plataforma."

        return UserAccountLookupResponse(
            identificacion=str(target["Identificacion"]),
            nombre_completo=str(target.get("NombreCompleto") or ""),
            tipo_personal=target_type,
            tiene_codigo_operador=has_operator_code,
            ya_tiene_usuario=app_user is not None,
            puede_crear=not has_operator_code and app_user is None,
            mensaje=message,
        )

    def create_user_account(
        self,
        db: Session,
        *,
        actor_tipo_documento: str,
        actor_identificacion: str,
        target_identificacion: str,
        rol_id: int,
        confirmar_operador_sin_codigo: bool,
        client_ip: str | None,
    ) -> UserAccountCreateResponse:
        try:
            self._require_super_admin(
                db,
                tipo_documento=actor_tipo_documento,
                identificacion=actor_identificacion,
            )
            target = self._get_target(db, target_identificacion)
            self._require_active_employee(target)
            if _employee_has_code(target):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "No se puede crear usuario porque es un operador con código. "
                        "Debe ingresar con su identificación y usar su código de operación como contraseña."
                    ),
                )

            target_type = str(target["TipoDocumento"])
            target_id = str(target["Identificacion"])
            person_type = _person_type(target)
            if person_type == "OPERADOR":
                if not confirmar_operador_sin_codigo:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=(
                            "Confirma que deseas crear el usuario para este operador sin código."
                        ),
                    )
                if rol_id != 3:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                        detail="A los operadores sin código se les debe asignar el rol Operador (3).",
                    )
            elif rol_id not in (1, 2):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="El rol Operador (3) solo aplica a operadores sin código.",
                )

            existing_user = self._user_repository.get_by_identity(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
            )
            if existing_user is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Esta persona ya tiene un usuario creado en la aplicación.",
                )

            password_digits = "".join(character for character in target_id if character.isdigit())
            if len(password_digits) < 6:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=(
                        "No se puede generar la contraseña inicial: la identificación "
                        "debe tener al menos 6 dígitos."
                    ),
                )
            password_hash = hash_initial_password(password_digits[-6:])
            self._user_repository.add_account(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                password_hash=password_hash,
                rol_id=rol_id,
            )
            self._security_repository.record_account_created(
                db,
                tipo_documento=target_type,
                identificacion=target_id,
                actor_tipo_documento=actor_tipo_documento,
                actor_identificacion=actor_identificacion,
                ip_address=client_ip,
            )
        except HTTPException:
            db.rollback()
            raise
        except IntegrityError as exc:
            db.rollback()
            constraint_name = getattr(
                getattr(exc.orig, "diag", None), "constraint_name", None
            )
            if constraint_name == "uq_usuarios_app_documento_identificacion":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Esta persona ya tiene un usuario creado en la aplicación.",
                ) from None
            logger.exception(
                "Account creation integrity check failed (constraint=%s).",
                constraint_name or "unknown",
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "No se pudo crear la cuenta por un problema de integridad "
                    "en la base de datos. Revisa las migraciones de seguridad."
                ),
            ) from None
        except SQLAlchemyError as exc:
            db.rollback()
            self._raise_database_unavailable(exc)

        logger.warning("A Super Admin created an application account with role_id=%s.", rol_id)
        return UserAccountCreateResponse(
            identificacion=target_id,
            rol_id=rol_id,
            mensaje=(
                "Usuario creado. Su contraseña son los últimos 6 dígitos de su identificación."
            ),
        )

    def _require_super_admin(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
    ) -> None:
        user = self._user_repository.get_by_identity(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
        )
        employee = self._operator_repository.get_by_identity(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
        )
        if (
            user is None
            or user.rol_id != 0
            or employee is None
            or employee.get("EstadoEmpleado") != "A"
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Esta opción está reservada para Super Admin.",
            )

    def _get_target(
        self,
        db: Session,
        identificacion: str,
    ) -> Mapping[str, Any]:
        target = self._operator_repository.get_by_identification(
            db,
            identificacion=identificacion,
        )
        if target is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No se encontró un usuario con esa identificación.",
            )
        return target

    def _get_administrative_target(
        self,
        db: Session,
        identificacion: str,
    ) -> Mapping[str, Any]:
        target = self._get_target(db, identificacion)
        if target.get("EstadoEmpleado") != "A":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="El empleado no está activo en Kactus.",
            )
        if target.get("Codigo") is not None and str(target["Codigo"]).strip():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Esta opción es solo para usuarios administrativos, no para operadores.",
            )
        user = self._user_repository.get_by_identity(
            db,
            tipo_documento=str(target["TipoDocumento"]),
            identificacion=str(target["Identificacion"]),
        )
        if user is None or user.rol_id is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No existe una cuenta administrativa habilitada para esa identificación.",
            )
        return target

    @staticmethod
    def _require_active_employee(target: Mapping[str, Any]) -> None:
        if target.get("EstadoEmpleado") != "A":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="El empleado no está activo en Kactus.",
            )

    @staticmethod
    def _raise_database_unavailable(exc: SQLAlchemyError) -> NoReturn:
        logger.error(
            "Account security operation failed (%s).",
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No se pudo consultar la seguridad de la cuenta.",
        ) from None


def _is_blocked(state: Mapping[str, Any] | None) -> bool:
    return bool(
        state
        and state["locked_until"] is not None
        and state["locked_until"] > datetime.now(timezone.utc)
    )


def _employee_has_code(employee: Mapping[str, Any]) -> bool:
    code = employee.get("Codigo")
    return code is not None and bool(str(code).strip())


def _person_type(employee: Mapping[str, Any]) -> str:
    classification = str(employee.get("Clasificacion") or "").strip().upper()
    return (
        "ADMINISTRATIVO"
        if classification in {"ADMINISTRATIVO", "ADMINISTRATIVA"}
        else "OPERADOR"
    )


def _to_status(
    identificacion: str,
    state: Mapping[str, Any] | None,
) -> AccountSecurityStatus:
    if _is_blocked(state):
        assert state is not None
        return AccountSecurityStatus(
            identificacion=identificacion,
            bloqueada=True,
            bloqueada_hasta=state["locked_until"],
            motivo=state["lock_reason"],
            mensaje="La cuenta está bloqueada.",
        )
    return AccountSecurityStatus(
        identificacion=identificacion,
        bloqueada=False,
        mensaje="La cuenta no tiene un bloqueo activo.",
    )


account_security_service = AccountSecurityService(
    OperadorRepository(),
    UsuarioAppRepository(),
    SecurityControlRepository(),
)
