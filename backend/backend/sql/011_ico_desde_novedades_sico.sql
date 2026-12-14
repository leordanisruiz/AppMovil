BEGIN;

-- Migrate the push worker's existing snapshot before it starts classifying
-- SICO records with the new ICO groups, avoiding duplicate notifications for
-- already-open records when the backend is deployed.
WITH current_ico AS (
    SELECT fns."Id", BTRIM(fns."Codigo"::text) AS codigo_operador
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE BTRIM(fns."Grupo") IN (
              'Hallazgo', 'Incumplimiento', 'Incluplimiento', 'Incumplimiento.'
          )
      AND fns."Estado" IN ('PEOCESO', 'PROCESO')
)
UPDATE "DW_CONFIG".expo_push_novelty_state AS state
SET codigo_operador = current_ico.codigo_operador,
    categoria = 'ico',
    revision = state.revision + 1
FROM current_ico
WHERE state.fuente = 'sico'
  AND state.id_novedad = current_ico."Id"
  AND state.categoria IS DISTINCT FROM 'ico';

-- Discard unsent legacy events for these same rows; new assignments and new
-- SICO records will continue to be detected by the updated worker.
WITH current_ico AS (
    SELECT fns."Id"
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE BTRIM(fns."Grupo") IN (
              'Hallazgo', 'Incumplimiento', 'Incluplimiento', 'Incumplimiento.'
          )
      AND fns."Estado" IN ('PEOCESO', 'PROCESO')
)
UPDATE "DW_CONFIG".expo_push_outbox AS delivery
SET estado = 'cancelado',
    lease_until = NULL,
    claim_id = NULL
FROM "DW_CONFIG".expo_push_novelty_events AS event,
     current_ico
WHERE delivery.novelty_event_id = event.id
  AND event.fuente = 'sico'
  AND event.categoria <> 'ico'
  AND event.id_novedad = current_ico."Id"
  AND delivery.estado = 'pendiente';

COMMIT;
