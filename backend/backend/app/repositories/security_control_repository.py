from collections.abc import Mapping
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session


_ACTIVE_LOCK = text(
    '''
    SELECT locked_until, lock_reason, failed_login_attempts
    FROM "DW_CONFIG".app_security_controls
    WHERE tipo_documento = :tipo_documento
      AND identificacion = :identificacion
      AND locked_until > CURRENT_TIMESTAMP
    '''
)

_ACCOUNT_SECURITY_STATE = text(
    '''
    SELECT locked_until, lock_reason, bloqueado_en
    FROM "DW_CONFIG".app_security_controls
    WHERE tipo_documento = :tipo_documento
      AND identificacion = :identificacion
    '''
)

_RECORD_FAILED_LOGIN = text(
    '''
    INSERT INTO "DW_CONFIG".app_security_controls AS controls (
        tipo_documento, identificacion, failed_login_attempts,
        failed_login_window_started_at, locked_until, lock_reason, bloqueado_en,
        actualizado_en
    ) VALUES (
        :tipo_documento, :identificacion, 1, CURRENT_TIMESTAMP,
        CASE WHEN :max_attempts <= 1
             THEN CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes)
             ELSE NULL END,
        CASE WHEN :max_attempts <= 1 THEN 'login_failed' ELSE NULL END,
        CASE WHEN :max_attempts <= 1 THEN CURRENT_TIMESTAMP ELSE NULL END,
        CURRENT_TIMESTAMP
    )
    ON CONFLICT (tipo_documento, identificacion) DO UPDATE SET
        failed_login_attempts = CASE
            WHEN controls.failed_login_window_started_at IS NULL
              OR controls.failed_login_window_started_at <
                    CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
            THEN 1
            ELSE controls.failed_login_attempts + 1
        END,
        failed_login_window_started_at = CASE
            WHEN controls.failed_login_window_started_at IS NULL
              OR controls.failed_login_window_started_at <
                    CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
            THEN CURRENT_TIMESTAMP
            ELSE controls.failed_login_window_started_at
        END,
        locked_until = CASE
            WHEN (
                CASE
                    WHEN controls.failed_login_window_started_at IS NULL
                      OR controls.failed_login_window_started_at <
                            CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
                    THEN 1
                    ELSE controls.failed_login_attempts + 1
                END
            ) >= :max_attempts
            THEN CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes)
            ELSE controls.locked_until
        END,
        lock_reason = CASE
            WHEN (
                CASE
                    WHEN controls.failed_login_window_started_at IS NULL
                      OR controls.failed_login_window_started_at <
                            CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
                    THEN 1
                    ELSE controls.failed_login_attempts + 1
                END
            ) >= :max_attempts
            THEN 'login_failed'
            ELSE controls.lock_reason
        END,
        bloqueado_en = CASE
            WHEN (
                CASE
                    WHEN controls.failed_login_window_started_at IS NULL
                      OR controls.failed_login_window_started_at <
                            CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
                    THEN 1
                    ELSE controls.failed_login_attempts + 1
                END
            ) >= :max_attempts
            THEN CURRENT_TIMESTAMP
            ELSE controls.bloqueado_en
        END,
        actualizado_en = CURRENT_TIMESTAMP
    RETURNING failed_login_attempts, locked_until, lock_reason
    '''
)

_CLEAR_FAILED_LOGINS = text(
    '''
    UPDATE "DW_CONFIG".app_security_controls
    SET failed_login_attempts = 0,
        failed_login_window_started_at = NULL,
        locked_until = CASE
            WHEN locked_until <= CURRENT_TIMESTAMP THEN NULL
            ELSE locked_until
        END,
        lock_reason = CASE
            WHEN locked_until <= CURRENT_TIMESTAMP THEN NULL
            ELSE lock_reason
        END,
        actualizado_en = CURRENT_TIMESTAMP
    WHERE tipo_documento = :tipo_documento
      AND identificacion = :identificacion
    '''
)

_ACQUIRE_TASK_CREATION_GUARD = text(
    "SELECT pg_advisory_xact_lock(hashtextextended(:creator_key, 0))"
)

_COUNT_RECENT_TASKS = text(
    '''
    SELECT COUNT(*)::int
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE usuario_creacion = :usuario_creacion
      AND fecha_creacion >= CURRENT_TIMESTAMP - make_interval(mins => :window_minutes)
    '''
)

_LOCK_FOR_TASK_BURST = text(
    '''
    INSERT INTO "DW_CONFIG".app_security_controls AS controls (
        tipo_documento, identificacion, locked_until, lock_reason, bloqueado_en,
        actualizado_en
    ) VALUES (
        :tipo_documento, :identificacion,
        CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes),
        'task_creation_burst', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
    ON CONFLICT (tipo_documento, identificacion) DO UPDATE SET
        locked_until = CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes),
        lock_reason = 'task_creation_burst',
        bloqueado_en = CURRENT_TIMESTAMP,
        actualizado_en = CURRENT_TIMESTAMP
    '''
)

_MANUAL_LOCK_ACCOUNT = text(
    '''
    INSERT INTO "DW_CONFIG".app_security_controls AS controls (
        tipo_documento, identificacion, locked_until, lock_reason, bloqueado_en,
        actualizado_en
    ) VALUES (
        :tipo_documento, :identificacion,
        CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes),
        'manual_super_admin', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
    ON CONFLICT (tipo_documento, identificacion) DO UPDATE SET
        locked_until = CURRENT_TIMESTAMP + make_interval(mins => :lock_minutes),
        lock_reason = 'manual_super_admin',
        bloqueado_en = CURRENT_TIMESTAMP,
        actualizado_en = CURRENT_TIMESTAMP
    RETURNING locked_until, lock_reason, bloqueado_en
    '''
)

_MANUAL_UNLOCK_ACCOUNT = text(
    '''
    INSERT INTO "DW_CONFIG".app_security_controls AS controls (
        tipo_documento, identificacion, failed_login_attempts,
        failed_login_window_started_at, locked_until, lock_reason,
        actualizado_en
    ) VALUES (
        :tipo_documento, :identificacion, 0, NULL, NULL, NULL,
        CURRENT_TIMESTAMP
    )
    ON CONFLICT (tipo_documento, identificacion) DO UPDATE SET
        failed_login_attempts = 0,
        failed_login_window_started_at = NULL,
        locked_until = NULL,
        lock_reason = NULL,
        actualizado_en = CURRENT_TIMESTAMP
    RETURNING locked_until, lock_reason, bloqueado_en
    '''
)

_RECORD_SECURITY_EVENT = text(
    '''
    INSERT INTO "DW_CONFIG".app_security_events (
        tipo_documento, identificacion, actor_tipo_documento,
        actor_identificacion, accion, ip_address
    ) VALUES (
        :tipo_documento, :identificacion, :actor_tipo_documento,
        :actor_identificacion, :accion, CAST(:ip_address AS inet)
    )
    '''
)


class SecurityControlRepository:
    def get_active_lock(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _ACTIVE_LOCK,
            {"tipo_documento": tipo_documento, "identificacion": identificacion},
        )
        return result.mappings().one_or_none()

    def get_account_security_state(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _ACCOUNT_SECURITY_STATE,
            {"tipo_documento": tipo_documento, "identificacion": identificacion},
        )
        return result.mappings().one_or_none()

    def manually_lock_account(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        actor_tipo_documento: str,
        actor_identificacion: str,
        ip_address: str | None,
        lock_minutes: int = 15,
    ) -> Mapping[str, Any]:
        result = db.execute(
            _MANUAL_LOCK_ACCOUNT,
            {
                "tipo_documento": tipo_documento,
                "identificacion": identificacion,
                "lock_minutes": lock_minutes,
            },
        )
        record = result.mappings().one()
        self._record_security_event(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
            actor_tipo_documento=actor_tipo_documento,
            actor_identificacion=actor_identificacion,
            accion="cuenta_bloqueada",
            ip_address=ip_address,
        )
        db.commit()
        return record

    def manually_unlock_account(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        actor_tipo_documento: str,
        actor_identificacion: str,
        ip_address: str | None,
    ) -> Mapping[str, Any]:
        result = db.execute(
            _MANUAL_UNLOCK_ACCOUNT,
            {"tipo_documento": tipo_documento, "identificacion": identificacion},
        )
        record = result.mappings().one()
        self._record_security_event(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
            actor_tipo_documento=actor_tipo_documento,
            actor_identificacion=actor_identificacion,
            accion="cuenta_desbloqueada",
            ip_address=ip_address,
        )
        db.commit()
        return record

    def record_administrative_password_change(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        actor_tipo_documento: str,
        actor_identificacion: str,
        ip_address: str | None,
    ) -> None:
        self._record_security_event(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
            actor_tipo_documento=actor_tipo_documento,
            actor_identificacion=actor_identificacion,
            accion="contrasena_cambiada",
            ip_address=ip_address,
        )
        db.commit()

    def record_account_created(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        actor_tipo_documento: str,
        actor_identificacion: str,
        ip_address: str | None,
    ) -> None:
        self._record_security_event(
            db,
            tipo_documento=tipo_documento,
            identificacion=identificacion,
            actor_tipo_documento=actor_tipo_documento,
            actor_identificacion=actor_identificacion,
            accion="usuario_creado",
            ip_address=ip_address,
        )
        db.commit()

    @staticmethod
    def _record_security_event(
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        actor_tipo_documento: str,
        actor_identificacion: str,
        accion: str,
        ip_address: str | None,
    ) -> None:
        db.execute(
            _RECORD_SECURITY_EVENT,
            {
                "tipo_documento": tipo_documento,
                "identificacion": identificacion,
                "actor_tipo_documento": actor_tipo_documento,
                "actor_identificacion": actor_identificacion,
                "accion": accion,
                "ip_address": ip_address,
            },
        )

    def record_failed_login(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        max_attempts: int,
        window_minutes: int,
        lock_minutes: int,
    ) -> Mapping[str, Any]:
        result = db.execute(
            _RECORD_FAILED_LOGIN,
            {
                "tipo_documento": tipo_documento,
                "identificacion": identificacion,
                "max_attempts": max_attempts,
                "window_minutes": window_minutes,
                "lock_minutes": lock_minutes,
            },
        )
        record = result.mappings().one()
        db.commit()
        return record

    def clear_failed_logins(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
    ) -> None:
        db.execute(
            _CLEAR_FAILED_LOGINS,
            {"tipo_documento": tipo_documento, "identificacion": identificacion},
        )
        db.commit()

    def acquire_task_creation_guard(self, db: Session, *, creator_key: str) -> None:
        db.execute(_ACQUIRE_TASK_CREATION_GUARD, {"creator_key": creator_key})

    def count_recent_tasks(
        self,
        db: Session,
        *,
        usuario_creacion: str,
        window_minutes: int,
    ) -> int:
        return int(
            db.execute(
                _COUNT_RECENT_TASKS,
                {"usuario_creacion": usuario_creacion, "window_minutes": window_minutes},
            ).scalar_one()
        )

    def lock_for_task_burst(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        lock_minutes: int,
    ) -> None:
        db.execute(
            _LOCK_FOR_TASK_BURST,
            {
                "tipo_documento": tipo_documento,
                "identificacion": identificacion,
                "lock_minutes": lock_minutes,
            },
        )
        db.commit()


security_control_repository = SecurityControlRepository()
