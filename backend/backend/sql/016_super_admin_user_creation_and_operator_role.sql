BEGIN;

ALTER TABLE "DW_CONFIG".usuarios_app
    DROP CONSTRAINT IF EXISTS ck_usuarios_app_rol_id;
ALTER TABLE "DW_CONFIG".usuarios_app
    ADD CONSTRAINT ck_usuarios_app_rol_id
    CHECK (rol_id IS NULL OR rol_id IN (0, 1, 2, 3));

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
            'contrasena_cambiada',
            'usuario_creado'
        )
    );

COMMIT;
