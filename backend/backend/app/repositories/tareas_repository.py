import json
import logging
from collections.abc import Mapping
from typing import Any

from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session

from app.repositories.novedades_repository import (
    DANOS_FILTER,
    ICO_FILTER,
    INASISTENCIAS_FILTER,
    ISV_FILTER,
    REPORTER_REDACTED_DESCRIPTION,
)

logger = logging.getLogger(__name__)

_TASK_COLUMNS = """
    id,
    novedades_ids,
    novedades_referencias,
    operador_id,
    tipo_tarea,
    descripcion,
    fecha_creacion,
    usuario_creacion,
    estado,
    COALESCE(evidencias->'evidencias', '[]'::jsonb) AS evidencias
"""

_ASSIGNABLE_NOVELTIES = f"""
    SELECT DISTINCT fns."Id" AS id_novedad, fns."FechaIngreso" AS fecha_novedad,
           BTRIM(fns."Codigo"::text) AS codigo,
           COALESCE(fi."TipoNovedad", fns."Grupo") AS tipo_novedad,
           fns."Grupo" AS grupo, fns."Subgrupo" AS subgrupo,
           {REPORTER_REDACTED_DESCRIPTION} AS descripcion,
           fns."Estado" AS estado, 'ico'::text AS categoria,
           fns."Vehiculo"::text AS vehiculo, fns."Ruta"::text AS ruta
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    LEFT JOIN "DW_SUMA"."FactICO" AS fi
      ON fns."Codigo" = NULLIF(
          BTRIM(REPLACE(REPLACE(fi."IdSaeConductor"::text, '.0', ''), 'NaN', '')),
          ''
      )::integer
     AND fns."FechaIngreso" = TO_DATE(
          REPLACE(
              SUBSTRING(fi."Descripcion" FROM '[0-9]{{2}}[-/][0-9]{{2}}[-/][0-9]{{4}}'),
              '-', '/'
          ),
          'DD/MM/YYYY'
      )
     AND fi."TipoNovedad" <> 'I5025'
    WHERE {ICO_FILTER}
    UNION ALL
    SELECT fns."Id", fns."FechaIngreso", BTRIM(fns."Codigo"::text),
           fns."Novedad", fns."Grupo", fns."Subgrupo", {REPORTER_REDACTED_DESCRIPTION},
           fns."Estado", 'inasistencias'::text,
           NULL::text AS vehiculo, NULL::text AS ruta
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE {INASISTENCIAS_FILTER}
    UNION ALL
    SELECT fns."Id", fns."FechaIngreso", BTRIM(fns."Codigo"::text),
           fns."Novedad", fns."Grupo", fns."Subgrupo", {REPORTER_REDACTED_DESCRIPTION},
           fns."Estado", 'danos'::text, fns."Vehiculo"::text, fns."Ruta"::text
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE {DANOS_FILTER}
    UNION ALL
    SELECT fns."Id", fns."FechaIngreso", BTRIM(fns."Codigo"::text),
           fns."Novedad", fns."Grupo", fns."Subgrupo", {REPORTER_REDACTED_DESCRIPTION},
           fns."Estado", 'isv'::text, fns."Vehiculo"::text, fns."Ruta"::text
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE {ISV_FILTER}
"""

_ASSIGNABLE_BY_OPERATOR = text(f"""
    SELECT * FROM ({_ASSIGNABLE_NOVELTIES}) AS novelty
    WHERE novelty.codigo = CAST(:codigo_operador AS text)
    ORDER BY fecha_novedad DESC NULLS LAST, id_novedad DESC
""")

_ASSIGNABLE_BY_ID = text(f"""
    SELECT novelty.*, de."TipoDocumento" AS tipo_documento,
           de."Identificacion"::text AS identificacion,
           BTRIM(COALESCE(de."NombreEmpleado", '') || ' ' ||
                 COALESCE(de."ApellidosEmpleado", '')) AS nombre_completo
    FROM ({_ASSIGNABLE_NOVELTIES}) AS novelty
    JOIN "DW_SUMA"."DimEmpleados" AS de
      ON BTRIM(de."Codigo"::text) = novelty.codigo
     AND de."IndicadorActividad" = 'A'
    WHERE novelty.id_novedad = :novedad_id
    ORDER BY novelty.categoria, novelty.codigo
""")

_SEARCH_OPERATORS = text(
    """
    SELECT
        de."Codigo"::text AS codigo,
        de."TipoDocumento" AS tipo_documento,
        de."Identificacion"::text AS identificacion,
        BTRIM(
            COALESCE(de."NombreEmpleado", '') || ' ' ||
            COALESCE(de."ApellidosEmpleado", '')
        ) AS nombre_completo
    FROM "DW_SUMA"."DimEmpleados" AS de
    WHERE de."IndicadorActividad" = 'A'
      AND de."Codigo" IS NOT NULL
      AND (
          de."Codigo"::text ILIKE :termino
          OR de."Identificacion"::text ILIKE :termino
      )
    ORDER BY nombre_completo
    LIMIT 25
    """
)

_OPERATOR_BY_CODE = text(
    """
    SELECT
        de."Codigo"::text AS codigo,
        de."TipoDocumento" AS tipo_documento,
        de."Identificacion"::text AS identificacion,
        BTRIM(
            COALESCE(de."NombreEmpleado", '') || ' ' ||
            COALESCE(de."ApellidosEmpleado", '')
        ) AS nombre_completo
    FROM "DW_SUMA"."DimEmpleados" AS de
    WHERE de."Codigo"::text = :codigo_operador
      AND de."IndicadorActividad" = 'A'
      AND de."Codigo" IS NOT NULL
    """
)

_OPERATOR_NOVELTIES = text(
    f"""
    SELECT
        fns."Id" AS id_novedad,
        fns."FechaIngreso" AS fecha_novedad,
        fns."Codigo" AS codigo,
        fns."Novedad" AS tipo_novedad,
        fns."Grupo" AS grupo,
        fns."Subgrupo" AS subgrupo,
        {REPORTER_REDACTED_DESCRIPTION} AS descripcion,
        fns."Estado" AS estado
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE BTRIM(fns."Codigo"::text) = BTRIM(CAST(:codigo_operador AS text))
      AND (
          fns."Estado" IS NULL
          OR UPPER(BTRIM(fns."Estado")) IN ('PEOCESO', 'PROCESO')
      )
    ORDER BY fns."FechaIngreso" DESC NULLS LAST, fns."Id" DESC
    """
)

_NOVELTIES_BY_IDS = text(
    """
    SELECT fns."Id" AS id_novedad, fns."Codigo" AS codigo
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    WHERE fns."Id" IN :novedad_ids
      AND (
          fns."Estado" IS NULL
          OR UPPER(BTRIM(fns."Estado")) IN ('PEOCESO', 'PROCESO')
      )
    """
).bindparams(bindparam("novedad_ids", expanding=True))

_NOVELTY_BY_ID = text(
    f"""
    SELECT
        fns."Id" AS id_novedad,
        fns."FechaIngreso" AS fecha_novedad,
        fns."Codigo" AS codigo,
        fns."Novedad" AS tipo_novedad,
        fns."Grupo" AS grupo,
        fns."Subgrupo" AS subgrupo,
        {REPORTER_REDACTED_DESCRIPTION} AS descripcion,
        fns."Estado" AS estado,
        de."TipoDocumento" AS tipo_documento,
        de."Identificacion"::text AS identificacion,
        BTRIM(
            COALESCE(de."NombreEmpleado", '') || ' ' ||
            COALESCE(de."ApellidosEmpleado", '')
        ) AS nombre_completo
    FROM "DW_SUMA"."FactNovedadesSico" AS fns
    JOIN "DW_SUMA"."DimEmpleados" AS de
      ON BTRIM(de."Codigo"::text) = BTRIM(fns."Codigo"::text)
     AND de."IndicadorActividad" = 'A'
    WHERE fns."Id" = :novedad_id
      AND (
          fns."Estado" IS NULL
          OR UPPER(BTRIM(fns."Estado")) IN ('PEOCESO', 'PROCESO')
      )
    """
)

_TASK_TYPES = text(
    """
    SELECT id, nombre
    FROM "DW_CONFIG".tipos_tareas
    WHERE activo = TRUE
    ORDER BY nombre
    """
)

_TASK_TYPE_BY_ID = text(
    """
    SELECT nombre
    FROM "DW_CONFIG".tipos_tareas
    WHERE id = :tipo_tarea_id AND activo = TRUE
    """
)

_CREATE_TASK = text(
    f"""
    INSERT INTO "DW_OPERACIONAL".tareas_operador (
        novedades_ids,
        novedades_referencias,
        operador_id,
        tipo_tarea,
        descripcion,
        usuario_creacion,
        estado,
        evidencias
    )
    VALUES (
        CAST(:novedades_ids AS jsonb),
        CAST(:novedades_referencias AS jsonb),
        :operador_id,
        :tipo_tarea,
        :descripcion,
        :usuario_creacion,
        'PENDIENTE',
        '{{"evidencias": []}}'::jsonb
    )
    RETURNING {_TASK_COLUMNS}
    """
)

_ENQUEUE_TASK_NOTIFICATIONS = text(
    """
    INSERT INTO "DW_CONFIG".expo_push_outbox (
        task_id,
        task_event,
        token_hash,
        estado,
        intentos,
        proximo_intento
    )
    SELECT
        :task_id,
        'asignacion',
        device.token_hash,
        'pendiente',
        0,
        CURRENT_TIMESTAMP
    FROM "DW_CONFIG".expo_push_tokens AS device
    JOIN "DW_SUMA"."DimEmpleados" AS employee
      ON employee."TipoDocumento"::text = device.tipo_documento
     AND employee."Identificacion"::text = device.identificacion
     AND employee."Codigo" = CAST(:operador_id AS text)
     AND employee."IndicadorActividad" = 'A'
    WHERE device.activo = TRUE
    ON CONFLICT (task_id, token_hash, task_event)
        WHERE task_id IS NOT NULL
    DO NOTHING
    """
)

_ENQUEUE_TASK_STATUS_NOTIFICATIONS = text(
    """
    INSERT INTO "DW_CONFIG".expo_push_outbox (
        task_id,
        task_event,
        token_hash,
        estado,
        intentos,
        proximo_intento
    )
    SELECT
        :task_id,
        :task_event,
        device.token_hash,
        'pendiente',
        0,
        CURRENT_TIMESTAMP
    FROM "DW_OPERACIONAL".tareas_operador AS task
    JOIN "DW_CONFIG".expo_push_tokens AS device
      ON device.activo = TRUE
     AND (
         (
             :task_event = 'completada'
             AND device.tipo_documento = split_part(task.usuario_creacion, '-', 1)
             AND device.identificacion = split_part(task.usuario_creacion, '-', 2)
         )
         OR (
             :task_event = 'cerrada'
             AND EXISTS (
                 SELECT 1
                 FROM "DW_SUMA"."DimEmpleados" AS employee
                 WHERE employee."TipoDocumento"::text = device.tipo_documento
                   AND employee."Identificacion"::text = device.identificacion
                   AND employee."Codigo" = CAST(task.operador_id AS text)
                   AND employee."IndicadorActividad" = 'A'
             )
         )
     )
    WHERE task.id = :task_id
      AND (
          :task_event <> 'completada'
          OR EXISTS (
              SELECT 1
              FROM "DW_CONFIG".usuarios_app AS creator
              WHERE creator.tipo_documento = split_part(task.usuario_creacion, '-', 1)
                AND creator.identificacion = split_part(task.usuario_creacion, '-', 2)
                AND creator.rol_id IN (0, 1, 2)
          )
      )
    ON CONFLICT (task_id, token_hash, task_event)
        WHERE task_id IS NOT NULL
    DO NOTHING
    """
)

_LIST_BY_OPERATOR = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE operador_id = :operador_id
    ORDER BY fecha_creacion DESC, id DESC
    """
)

_COUNT_NOT_CLOSED_BY_OPERATOR = text(
    '''
    SELECT COUNT(*)::int AS total
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE operador_id = :operador_id
      AND UPPER(BTRIM(COALESCE(estado, ''))) <> 'CERRADA'
      AND UPPER(BTRIM(COALESCE(estado, ''))) <> 'CERRADO'
    '''
)

_LIST_BY_CREATOR = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE usuario_creacion = :usuario_creacion
    ORDER BY fecha_creacion DESC, id DESC
    """
)

_LIST_ALL_CREATED = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    ORDER BY fecha_creacion DESC, id DESC
    """
)

_GET_BY_ID = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE id = :tarea_id AND operador_id = :operador_id
    """
)

_GET_BY_CREATOR = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE id = :tarea_id AND usuario_creacion = :usuario_creacion
    """
)

_GET_CREATED_BY_ID = text(
    f"""
    SELECT {_TASK_COLUMNS}
    FROM "DW_OPERACIONAL".tareas_operador
    WHERE id = :tarea_id
    """
)

_APPEND_EVIDENCES = text(
    f"""
    UPDATE "DW_OPERACIONAL".tareas_operador
    SET evidencias = jsonb_set(
            COALESCE(evidencias, '{{"evidencias": []}}'::jsonb),
            '{{evidencias}}',
            COALESCE(evidencias->'evidencias', '[]'::jsonb)
                || CAST(:evidencias AS jsonb)
        ),
        estado = CASE
            WHEN estado = 'PENDIENTE' THEN 'EN_PROCESO'
            ELSE estado
        END
    WHERE id = :tarea_id
      AND operador_id = :operador_id
      AND estado NOT IN ('COMPLETADA', 'CERRADO')
      AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
              COALESCE(evidencias->'evidencias', '[]'::jsonb)
          ) AS saved(value)
          JOIN jsonb_array_elements(CAST(:evidencias AS jsonb)) AS incoming(value)
            ON incoming.value ? 'client_id'
           AND saved.value->>'client_id' = incoming.value->>'client_id'
      )
      AND (
          SELECT COUNT(*)
          FROM jsonb_array_elements(COALESCE(evidencias->'evidencias', '[]'::jsonb)) AS item(value)
          WHERE value->>'tipo' = 'image'
      ) + :image_count <= 12
      AND (
          SELECT COUNT(*)
          FROM jsonb_array_elements(COALESCE(evidencias->'evidencias', '[]'::jsonb)) AS item(value)
          WHERE value->>'tipo' = 'video'
      ) + :video_count <= 2
    RETURNING {_TASK_COLUMNS}
    """
)

_DELETE_EVIDENCE = text(
    f"""
    UPDATE "DW_OPERACIONAL".tareas_operador
    SET evidencias = jsonb_set(
            COALESCE(evidencias, '{{"evidencias": []}}'::jsonb),
            '{{evidencias}}',
            COALESCE((
                SELECT jsonb_agg(item.value ORDER BY item.ordinality)
                FROM jsonb_array_elements(
                    COALESCE(evidencias->'evidencias', '[]'::jsonb)
                ) WITH ORDINALITY AS item(value, ordinality)
                WHERE item.value->>'nombre' <> :nombre
            ), '[]'::jsonb),
            true
        ),
        estado = CASE WHEN estado = 'COMPLETADA' THEN 'EN_PROCESO' ELSE estado END
    WHERE id = :tarea_id
      AND operador_id = :operador_id
      AND estado IN ('PENDIENTE', 'EN_PROCESO', 'COMPLETADA')
      AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(evidencias->'evidencias', '[]'::jsonb)) AS item(value)
          WHERE item.value->>'nombre' = :nombre
      )
    RETURNING {_TASK_COLUMNS}
    """
)

_UPDATE_STATE = text(
    f"""
    UPDATE "DW_OPERACIONAL".tareas_operador
    SET estado = :estado
    WHERE id = :tarea_id
      AND operador_id = :operador_id
      AND estado NOT IN ('COMPLETADA', 'CERRADO')
      AND (
          :estado <> 'COMPLETADA'
          OR (
              estado = 'EN_PROCESO'
              AND (SELECT COUNT(*) FROM jsonb_array_elements(
                  COALESCE(evidencias->'evidencias', '[]'::jsonb)
              ) AS item(value) WHERE value->>'tipo' = 'image') >= 12
              AND (SELECT COUNT(*) FROM jsonb_array_elements(
                  COALESCE(evidencias->'evidencias', '[]'::jsonb)
              ) AS item(value) WHERE value->>'tipo' = 'video') >= 2
          )
      )
    RETURNING {_TASK_COLUMNS}
    """
)

_CLOSE_CREATED_TASK = text(
    f"""
    UPDATE "DW_OPERACIONAL".tareas_operador
    SET estado = 'CERRADO'
    WHERE id = :tarea_id
      AND usuario_creacion = :usuario_creacion
      AND estado <> 'CERRADO'
    RETURNING {_TASK_COLUMNS}
    """
)

_CLOSE_ANY_CREATED_TASK = text(
    f"""
    UPDATE "DW_OPERACIONAL".tareas_operador
    SET estado = 'CERRADO'
    WHERE id = :tarea_id
      AND estado <> 'CERRADO'
    RETURNING {_TASK_COLUMNS}
    """
)


class TareasRepository:
    def list_assignable_novelties(
        self, db: Session, *, codigo_operador: int
    ) -> list[Mapping[str, Any]]:
        return list(db.execute(
            _ASSIGNABLE_BY_OPERATOR, {"codigo_operador": codigo_operador},
        ).mappings().all())

    def search_assignable_novelties(
        self, db: Session, *, novedad_id: int
    ) -> list[Mapping[str, Any]]:
        return list(db.execute(
            _ASSIGNABLE_BY_ID, {"novedad_id": novedad_id},
        ).mappings().all())

    def search_operators(
        self,
        db: Session,
        *,
        search: str,
    ) -> list[Mapping[str, Any]]:
        result = db.execute(
            _SEARCH_OPERATORS,
            {"termino": f"%{search}%"},
        )
        return list(result.mappings().all())

    def get_operator_by_code(
        self,
        db: Session,
        *,
        codigo_operador: int,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _OPERATOR_BY_CODE,
            {"codigo_operador": str(codigo_operador)},
        )
        return result.mappings().one_or_none()

    def list_open_novelties(
        self,
        db: Session,
        *,
        codigo_operador: int,
    ) -> list[Mapping[str, Any]]:
        result = db.execute(
            _OPERATOR_NOVELTIES,
            {"codigo_operador": codigo_operador},
        )
        return list(result.mappings().all())

    def get_novelty(
        self,
        db: Session,
        *,
        novedad_id: int,
    ) -> Mapping[str, Any] | None:
        result = db.execute(_NOVELTY_BY_ID, {"novedad_id": novedad_id})
        return result.mappings().one_or_none()

    def get_open_novelties_by_ids(
        self,
        db: Session,
        *,
        novedad_ids: list[int],
    ) -> list[Mapping[str, Any]]:
        result = db.execute(_NOVELTIES_BY_IDS, {"novedad_ids": novedad_ids})
        return list(result.mappings().all())

    def list_task_types(self, db: Session) -> list[Mapping[str, Any]]:
        return list(db.execute(_TASK_TYPES).mappings().all())

    def get_task_type_name(
        self,
        db: Session,
        *,
        tipo_tarea_id: int,
    ) -> str | None:
        return db.execute(
            _TASK_TYPE_BY_ID,
            {"tipo_tarea_id": tipo_tarea_id},
        ).scalar_one_or_none()

    def create_task(
        self,
        db: Session,
        *,
        operador_id: int,
        novedades_ids: list[int],
        tipo_tarea: str,
        descripcion: str,
        usuario_creacion: str,
        novedades_referencias: list[dict[str, Any]] | None = None,
    ) -> tuple[Mapping[str, Any], int]:
        result = db.execute(
            _CREATE_TASK,
            {
                "operador_id": operador_id,
                "novedades_ids": json.dumps(novedades_ids),
                "novedades_referencias": json.dumps(novedades_referencias or []),
                "tipo_tarea": tipo_tarea,
                "descripcion": descripcion,
                "usuario_creacion": usuario_creacion,
            },
        )
        task = result.mappings().one()
        notification_result = db.execute(
            _ENQUEUE_TASK_NOTIFICATIONS,
            {"task_id": task["id"], "operador_id": operador_id},
        )
        notification_count = notification_result.rowcount or 0
        db.commit()
        return task, notification_count

    def list_by_operator(
        self,
        db: Session,
        *,
        operador_id: int,
    ) -> list[Mapping[str, Any]]:
        result = db.execute(_LIST_BY_OPERATOR, {"operador_id": operador_id})
        return list(result.mappings().all())

    def count_not_closed_by_operator(self, db: Session, *, operador_id: int) -> int:
        return int(db.execute(_COUNT_NOT_CLOSED_BY_OPERATOR, {"operador_id": operador_id}).scalar_one())

    def list_by_creator(
        self,
        db: Session,
        *,
        usuario_creacion: str,
    ) -> list[Mapping[str, Any]]:
        result = db.execute(
            _LIST_BY_CREATOR,
            {"usuario_creacion": usuario_creacion},
        )
        return list(result.mappings().all())

    def list_all_created(self, db: Session) -> list[Mapping[str, Any]]:
        result = db.execute(_LIST_ALL_CREATED)
        return list(result.mappings().all())

    def get_by_id(
        self,
        db: Session,
        *,
        tarea_id: int,
        operador_id: int,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _GET_BY_ID,
            {"tarea_id": tarea_id, "operador_id": operador_id},
        )
        return result.mappings().one_or_none()

    def get_by_creator(
        self,
        db: Session,
        *,
        tarea_id: int,
        usuario_creacion: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _GET_BY_CREATOR,
            {
                "tarea_id": tarea_id,
                "usuario_creacion": usuario_creacion,
            },
        )
        return result.mappings().one_or_none()

    def get_created_by_id(
        self,
        db: Session,
        *,
        tarea_id: int,
    ) -> Mapping[str, Any] | None:
        result = db.execute(_GET_CREATED_BY_ID, {"tarea_id": tarea_id})
        return result.mappings().one_or_none()

    def append_evidences(
        self,
        db: Session,
        *,
        tarea_id: int,
        operador_id: int,
        evidencias: list[dict[str, str]],
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _APPEND_EVIDENCES,
            {
                "tarea_id": tarea_id,
                "operador_id": operador_id,
                "evidencias": json.dumps(evidencias),
                "image_count": sum(item.get("tipo") == "image" for item in evidencias),
                "video_count": sum(item.get("tipo") == "video" for item in evidencias),
            },
        )
        task = result.mappings().one_or_none()
        if task is not None:
            db.commit()
        return task

    def delete_evidence(
        self,
        db: Session,
        *,
        tarea_id: int,
        operador_id: int,
        nombre: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _DELETE_EVIDENCE,
            {"tarea_id": tarea_id, "operador_id": operador_id, "nombre": nombre},
        )
        task = result.mappings().one_or_none()
        if task is not None:
            db.commit()
        return task

    def update_state(
        self,
        db: Session,
        *,
        tarea_id: int,
        operador_id: int,
        estado: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _UPDATE_STATE,
            {
                "tarea_id": tarea_id,
                "operador_id": operador_id,
                "estado": estado,
            },
        )
        task = result.mappings().one_or_none()
        if task is not None:
            if estado == "COMPLETADA":
                db.execute(
                    _ENQUEUE_TASK_STATUS_NOTIFICATIONS,
                    {
                        "task_id": task["id"],
                        "task_event": "completada",
                    },
                )
            db.commit()
        return task

    def close_created_task(
        self,
        db: Session,
        *,
        tarea_id: int,
        usuario_creacion: str,
    ) -> Mapping[str, Any] | None:
        result = db.execute(
            _CLOSE_CREATED_TASK,
            {
                "tarea_id": tarea_id,
                "usuario_creacion": usuario_creacion,
            },
        )
        task = result.mappings().one_or_none()
        if task is not None:
            notification_result = db.execute(
                _ENQUEUE_TASK_STATUS_NOTIFICATIONS,
                {
                    "task_id": task["id"],
                    "task_event": "cerrada",
                },
            )
            notification_count = notification_result.rowcount
            db.commit()
            if notification_count == 0:
                logger.warning(
                    "Task %s closed without any active device to notify.",
                    task["id"],
                )
        return task

    def close_any_created_task(
        self,
        db: Session,
        *,
        tarea_id: int,
    ) -> Mapping[str, Any] | None:
        result = db.execute(_CLOSE_ANY_CREATED_TASK, {"tarea_id": tarea_id})
        task = result.mappings().one_or_none()
        if task is not None:
            notification_result = db.execute(
                _ENQUEUE_TASK_STATUS_NOTIFICATIONS,
                {"task_id": task["id"], "task_event": "cerrada"},
            )
            notification_count = notification_result.rowcount
            db.commit()
            if notification_count == 0:
                logger.warning(
                    "Task %s closed without any active device to notify.",
                    task["id"],
                )
        return task
