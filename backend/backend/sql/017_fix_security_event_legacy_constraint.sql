BEGIN;

-- Migration 014 created this legacy check under PostgreSQL's default name.
-- Remove it because it rejects `usuario_creado` even when the newer check
-- (`ck_app_security_events_accion`) allows that action.
ALTER TABLE "DW_CONFIG".app_security_events
    DROP CONSTRAINT IF EXISTS app_security_events_accion_check;

-- Rebuild the canonical constraint so this migration is safe to rerun and
-- leaves all currently supported security events enabled.
ALTER TABLE "DW_CONFIG".app_security_events
    DROP CONSTRAINT IF EXISTS ck_app_security_events_accion;
ALTER TABLE "DW_CONFIG".app_security_events
    ADD CONSTRAINT ck_app_security_events_accion
    CHECK (
        accion IN (
            'cuenta_bloqueada',
            'cuenta_desbloqueada',
            'contrasena_cambiada',
            'usuario_creado'
        )
    );

COMMIT;
