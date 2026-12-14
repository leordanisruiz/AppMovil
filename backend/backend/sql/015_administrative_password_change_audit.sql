BEGIN;

ALTER TABLE "DW_CONFIG".app_security_events
    DROP CONSTRAINT IF EXISTS app_security_events_accion_check;
ALTER TABLE "DW_CONFIG".app_security_events
    DROP CONSTRAINT IF EXISTS ck_app_security_events_accion;
ALTER TABLE "DW_CONFIG".app_security_events
    ADD CONSTRAINT ck_app_security_events_accion
    CHECK (
        accion IN (
            'cuenta_bloqueada',
            'cuenta_desbloqueada',
            'contrasena_cambiada'
        )
    );

COMMIT;
