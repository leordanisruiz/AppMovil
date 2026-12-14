BEGIN;

CREATE TABLE IF NOT EXISTS "DW_CONFIG".app_security_controls (
    tipo_documento VARCHAR(32) NOT NULL,
    identificacion VARCHAR(64) NOT NULL,
    failed_login_attempts INTEGER NOT NULL DEFAULT 0
        CHECK (failed_login_attempts >= 0),
    failed_login_window_started_at TIMESTAMPTZ,
    locked_until TIMESTAMPTZ,
    lock_reason VARCHAR(64),
    bloqueado_en TIMESTAMPTZ,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tipo_documento, identificacion),
    CHECK (lock_reason IS NULL OR lock_reason IN ('login_failed', 'task_creation_burst'))
);

CREATE INDEX IF NOT EXISTS idx_app_security_controls_locked_until
    ON "DW_CONFIG".app_security_controls (locked_until)
    WHERE locked_until IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tareas_operador_creator_fecha
    ON "DW_OPERACIONAL".tareas_operador (usuario_creacion, fecha_creacion DESC);

COMMIT;
