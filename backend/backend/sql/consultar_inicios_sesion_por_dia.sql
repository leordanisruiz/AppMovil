-- Personas distintas y total de sesiones exitosas por día (hora de Colombia).
-- Ajusta el intervalo si necesitas otro periodo.
SELECT
    (login_at AT TIME ZONE 'America/Bogota')::date AS fecha,
    COUNT(DISTINCT (tipo_documento, identificacion)) AS personas_unicas,
    COUNT(*) AS inicios_sesion
FROM "DW_CONFIG".app_login_audit
WHERE login_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
GROUP BY (login_at AT TIME ZONE 'America/Bogota')::date
ORDER BY fecha DESC;
