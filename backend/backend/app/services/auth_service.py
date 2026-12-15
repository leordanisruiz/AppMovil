import logging
import math
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any, NoReturn

from fastapi import HTTPException, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import create_access_token, verify_password
from app.repositories.login_audit_repository import LoginAuditRepository
from app.repositories.operador_repository import OperadorRepository
from app.repositories.security_control_repository import SecurityControlRepository
from app.repositories.usuario_app_repository import UsuarioAppRepository
from app.schemas.auth import EmployeeProfile, LoginResponse

logger = logging.getLogger(__name__)


class AuthService:
    def __init__(
        self,
        operador_repository: OperadorRepository,
        usuario_app_repository: UsuarioAppRepository | None = None,
        login_audit_repository: LoginAuditRepository | None = None,
        security_control_repository: SecurityControlRepository | None = None,
    ) -> None:
        self._operador_repository = operador_repository
        self._usuario_app_repository = usuario_app_repository or UsuarioAppRepository()
        self._login_audit_repository = login_audit_repository or LoginAuditRepository()
        self._security_control_repository = (
            security_control_repository or SecurityControlRepository()
        )

    def login(
        self,
        db: Session,
        *,
        identificacion: str,
        password: str,
        client_ip: str | None = None,
        client_type: str = "desconocido",
        user_agent: str | None = None,
    ) -> LoginResponse:
        role_id: int | None = None
        failed_attempts: int | None = None
        max_failed_attempts = get_settings().login_max_failed_attempts
        try:
            employee_record = self._operador_repository.get_by_identification(
                db,
                identificacion=identificacion,
            )
            if employee_record is not None:
                tipo_documento = str(employee_record["TipoDocumento"])
                lock = self._security_control_repository.get_active_lock(
                    db,
                    tipo_documento=tipo_documento,
                    identificacion=identificacion,
                )
                if lock is not None:
                    _raise_account_locked(lock)

                if employee_has_operator_code(employee_record):
                    authenticated = str(employee_record["Codigo"]).strip() == password
                    if authenticated:
                        user = self._usuario_app_repository.get_by_identity(
                            db,
                            tipo_documento=tipo_documento,
                            identificacion=identificacion,
                        )
                        if user is not None and user.rol_id == 3:
                            role_id = 3
                else:
                    administrative_result = self._authenticate_administrative_user(
                        db,
                        employee_record=employee_record,
                        identificacion=identificacion,
                        password=password,
                    )
                    authenticated = administrative_result is not None
                    if administrative_result is not None:
                        employee_record, role_id = administrative_result

                if not authenticated:
                    failed_attempt = self._security_control_repository.record_failed_login(
                        db,
                        tipo_documento=tipo_documento,
                        identificacion=identificacion,
                        max_attempts=max_failed_attempts,
                        window_minutes=get_settings().login_failure_window_minutes,
                        lock_minutes=get_settings().login_lock_minutes,
                    )
                    if (
                        failed_attempt["locked_until"] is not None
                        and failed_attempt["locked_until"] > datetime.now(timezone.utc)
                    ):
                        _raise_account_locked(failed_attempt)
                    failed_attempts = int(failed_attempt["failed_login_attempts"])
                    employee_record = None
        except SQLAlchemyError as exc:
            self._raise_database_unavailable(exc)

        if employee_record is None:
            logger.warning("Login rejected: credentials did not match an employee.")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=(
                    f"La identificación o la contraseña no coinciden. "
                    f"Intentos fallidos: {failed_attempts} de {max_failed_attempts}. "
                    "Verifica los datos e inténtalo nuevamente."
                    if failed_attempts is not None
                    else "La identificación o la contraseña no coinciden. "
                    "Verifica los datos e inténtalo nuevamente."
                ),
                headers={"WWW-Authenticate": "Bearer"},
            )

        employee = _build_employee_profile(employee_record, role_id=role_id)
        if employee.EstadoEmpleado != "A":
            logger.warning("Login rejected: employee is inactive in Kactus.")
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="El empleado no está activo en Kactus.",
            )

        settings = get_settings()
        access_token = create_access_token(
            subject=employee.Identificacion,
            document_type=employee.TipoDocumento,
            identification=employee.Identificacion,
        )
        try:
            self._security_control_repository.clear_failed_logins(
                db,
                tipo_documento=employee.TipoDocumento,
                identificacion=employee.Identificacion,
            )
        except SQLAlchemyError as exc:
            self._raise_database_unavailable(exc)
        self._record_successful_login(
            db,
            employee,
            client_ip=client_ip,
            client_type=client_type,
            user_agent=user_agent,
        )
        logger.info("Login succeeded.")
        return LoginResponse(
            access_token=access_token,
            expires_in=settings.access_token_expire_minutes * 60,
            empleado=employee,
        )

    def _authenticate_administrative_user(
        self,
        db: Session,
        *,
        employee_record: Mapping[str, Any],
        identificacion: str,
        password: str,
    ) -> tuple[Mapping[str, Any], int | None] | None:
        usuario = self._usuario_app_repository.get_by_identity(
            db,
            tipo_documento=str(employee_record["TipoDocumento"]),
            identificacion=identificacion,
        )

        if usuario is None or not verify_password(password, usuario.password_hash):
            return None
        return employee_record, usuario.rol_id

    def _record_successful_login(
        self,
        db: Session,
        employee: EmployeeProfile,
        *,
        client_ip: str | None,
        client_type: str,
        user_agent: str | None,
    ) -> None:
        try:
            self._login_audit_repository.record_successful_login(
                db,
                tipo_documento=employee.TipoDocumento,
                identificacion=employee.Identificacion,
                codigo_operador=employee.Codigo,
                ip_address=client_ip,
                client_type=client_type,
                user_agent=user_agent,
            )
            db.commit()
        except SQLAlchemyError as exc:
            # Authentication remains available if the audit table is not yet
            # deployed or a temporary database issue blocks this write.
            db.rollback()
            logger.error(
                "Successful login audit write failed (%s).",
                type(exc).__name__,
            )

    @staticmethod
    def _raise_database_unavailable(exc: SQLAlchemyError) -> NoReturn:
        logger.error(
            "Authentication database operation failed (%s).",
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No se pudo consultar la base de datos en este momento.",
        ) from None


def _build_employee_profile(
    employee_record: Mapping[str, Any],
    *,
    role_id: int | None = None,
) -> EmployeeProfile:
    return EmployeeProfile(
        Codigo=(
            str(employee_record["Codigo"])
            if employee_record["Codigo"] is not None
            else None
        ),
        TipoDocumento=str(employee_record["TipoDocumento"]),
        Identificacion=str(employee_record["Identificacion"]),
        NombreCompleto=employee_record["NombreCompleto"],
        FechaIngreso=employee_record["FechaIngreso"],
        Cargo=employee_record["Cargo"],
        EstadoEmpleado=str(employee_record["EstadoEmpleado"]),
        RolId=role_id,
    )


def _raise_account_locked(lock: Mapping[str, Any]) -> NoReturn:
    locked_until = lock["locked_until"]
    remaining_seconds = max(
        1,
        math.ceil((locked_until - datetime.now(timezone.utc)).total_seconds()),
    )
    remaining_minutes = max(1, math.ceil(remaining_seconds / 60))
    if lock["lock_reason"] == "task_creation_burst":
        detail = (
            "La cuenta fue bloqueada temporalmente por actividad inusual. "
            "Contacta al administrador."
        )
    elif lock["lock_reason"] == "manual_super_admin":
        detail = (
            "La cuenta fue bloqueada temporalmente por un administrador. "
            "Contacta al área administrativa."
        )
    else:
        failed_attempts = lock.get("failed_login_attempts")
        attempts_message = (
            f" Intentos fallidos: {failed_attempts} de "
            f"{get_settings().login_max_failed_attempts}."
            if failed_attempts is not None
            else ""
        )
        detail = (
            f"La cuenta fue bloqueada.{attempts_message} "
            f"Espera aproximadamente {remaining_minutes} minutos para que se "
            "desbloquee y vuelve a intentarlo."
        )
    raise HTTPException(
        status_code=423,
        detail=detail,
        headers={"Retry-After": str(remaining_seconds)},
    )


def employee_has_operator_code(employee_record: Mapping[str, Any]) -> bool:
    codigo = employee_record["Codigo"]
    return codigo is not None and bool(str(codigo).strip())


auth_service = AuthService(OperadorRepository())
