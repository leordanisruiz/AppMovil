from sqlalchemy import text
from sqlalchemy.orm import Session


_RECORD_LOGIN_QUERY = text(
    '''
    INSERT INTO "DW_CONFIG".app_login_audit
        (tipo_documento, identificacion, codigo_operador, ip_address,
         client_type, user_agent)
    VALUES
        (:tipo_documento, :identificacion, :codigo_operador,
         CAST(:ip_address AS inet), :client_type, :user_agent)
    '''
)


class LoginAuditRepository:
    def record_successful_login(
        self,
        db: Session,
        *,
        tipo_documento: str,
        identificacion: str,
        codigo_operador: str | None,
        ip_address: str | None = None,
        client_type: str = "desconocido",
        user_agent: str | None = None,
    ) -> None:
        db.execute(
            _RECORD_LOGIN_QUERY,
            {
                "tipo_documento": tipo_documento,
                "identificacion": identificacion,
                "codigo_operador": codigo_operador,
                "ip_address": ip_address,
                "client_type": client_type,
                "user_agent": user_agent,
            },
        )
