BEGIN;

ALTER TABLE "DW_CONFIG".app_login_audit
    ADD COLUMN IF NOT EXISTS client_type VARCHAR(16)
        NOT NULL DEFAULT 'desconocido',
    ADD COLUMN IF NOT EXISTS user_agent TEXT;

COMMENT ON COLUMN "DW_CONFIG".app_login_audit.client_type IS
    'Clasificación informativa del cliente que inició sesión: web, movil o desconocido. No es un mecanismo de autenticación.';
COMMENT ON COLUMN "DW_CONFIG".app_login_audit.user_agent IS
    'Cabecera User-Agent recibida al iniciar sesión; contiene información reportada por el navegador o la app y puede ser falsificada.';

COMMIT;
