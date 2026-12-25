# Observabilidad

Cómo se comprueba el estado de los servicios y qué rastro dejan. Esta página crece con el Hito 5: la comprobación de salud y los logs estructurados de los servicios. Los de nginx se añaden con su issue.

## Comprobación de salud

`GET /health` existe en `document-service`, `traceability-service` y `submission-service`. Responde si el servicio **puede trabajar**, no solo si el proceso está vivo: comprueba que llega a PostgreSQL (`SELECT 1`) y a Redis (`PING`).

Todo en orden (`200`):

```json
{"status": "ok", "service": "document-service", "dependencies": {"database": "ok", "redis": "ok"}}
```

Una dependencia caída (`503`), con `detail` indicando cuál:

```json
{"status": "unavailable", "service": "document-service", "dependencies": {"database": "ok", "redis": "unavailable"}, "detail": "redis"}
```

Si fallan las dos, `detail` es `database, redis`. La respuesta solo nombra la dependencia: la causa real (la excepción) se escribe en el log con nivel `WARNING`, para que quien depure la tenga y quien consulta el endpoint no vea detalles internos.

### Decisiones

| Decisión | Elección | Motivo |
|---|---|---|
| Qué comprueba | PostgreSQL y Redis, los dos | Sin la base de datos no se puede responder a nada; sin Redis no se publican ni se consumen los eventos `invoice.issued` |
| Tiempo máximo | 2 s para Redis y 3 s de `connect_timeout` para PostgreSQL | Una dependencia que no contesta no puede dejar colgado el endpoint. Medido con PostgreSQL parado, responde `503` en unos 4 s; si el `HEALTHCHECK` (que espera 3 s) se agota antes, también cuenta como fallo |
| Cliente de Redis | En `traceability-service` y `submission-service`, uno propio de la comprobación | El del consumidor espera hasta 5 s a nuevos eventos, demasiado para una comprobación de salud |
| Un solo endpoint | Sin separar «vivo» y «listo» | Con Docker Compose y el despliegue por Systems Manager basta con saber si el servicio está listo. Separarlos no cambiaría ninguna decisión de este proyecto |

### Consecuencias para el despliegue

- El `HEALTHCHECK` de cada `Dockerfile` ya espera un `200`, así que marca el contenedor como no sano si falta una dependencia. No hizo falta cambiarlo.
- `depends_on: service_healthy` en Compose y la espera del despliegue continuo (que hace *rollback* si el servicio nuevo no llega a estar sano) usan este mismo endpoint, así que ahora también detectan un Redis caído.
- Un `503` por Redis **no** significa que el servicio haya dejado de atender: `document-service` guarda las facturas aunque no pueda publicar el evento. El `503` avisa de que la parte asíncrona está rota.

### Comprobación

En el CI, el trabajo `integration` detiene Redis, comprueba que los tres servicios responden `503` con `"detail":"redis"` a través del gateway y que vuelven a `200` al arrancarlo. En local:

```bash
curl http://localhost:8080/health/document-service        # 200
docker compose stop redis
curl -i http://localhost:8080/health/document-service     # 503, "detail":"redis"
docker compose start redis
```

## Logs estructurados

Cada línea que escriben `document-service`, `traceability-service` y `submission-service` por `stdout` es un objeto JSON. Eso incluye los logs de la aplicación, los de uvicorn y los de las migraciones de Alembic (estos van por `stderr`, para que `alembic upgrade head --sql` pueda redirigirse a un fichero con solo el SQL). `docker logs` y la consola del proveedor los muestran tal cual.

```json
{"timestamp": "2026-12-25T22:23:00.707+00:00", "level": "INFO", "service": "document-service", "logger": "app.logging_config", "message": "request", "request_id": "chain-9", "method": "GET", "path": "/api/v1/documents/2473b4fc-58b5-4b30-a31f-436fcce5f381", "status": 200, "duration_ms": 9.3}
```

| Campo | Contenido |
|---|---|
| `timestamp` | ISO 8601 en UTC, con milisegundos |
| `level` | `DEBUG`, `INFO`, `WARNING`, `ERROR` o `CRITICAL` |
| `service` | El servicio que escribe la línea |
| `logger` | El módulo que la emite |
| `message` | El texto |
| `request_id` | El identificador de la petición, solo si la línea se escribe mientras se atiende una |
| `method`, `path`, `status`, `duration_ms` | Solo en la línea `request`, una por petición |
| `exception` | El *traceback*, en una sola cadena (los saltos de línea van escapados), si hay una excepción |

### Identificador de petición

El gateway genera un `X-Request-Id` por petición (o respeta el del cliente) y se lo pasa al servicio. Cada servicio lo acepta si tiene entre 1 y 64 caracteres de `A-Z a-z 0-9 . _ -`; si no, genera uno. Lo devuelve en la misma cabecera y lo añade a todas las líneas de log de esa petición, también las que escribe el código de los endpoints. Cuando `traceability-service` pide un documento a `document-service`, le pasa el mismo identificador, así que una petición se puede seguir por los dos servicios con un solo valor:

```bash
docker compose logs --no-log-prefix | grep '"request_id": "chain-9"'
```

El gateway oculta el `X-Request-Id` que devuelve el servicio (`proxy_hide_header`) para que la respuesta lleve solo una cabecera.

### Decisiones

| Decisión | Elección | Motivo |
|---|---|---|
| Biblioteca | La estándar (`logging` y un `Formatter` propio de unas 25 líneas) | Sin dependencias nuevas que mantener ni imágenes más grandes |
| Configuración | `app/logging_config.py` en cada servicio, llamada al importar `app.main` y desde `migrations/env.py` | Cada servicio es independiente y no comparte código (ver [`arquitectura.md`](arquitectura.md)) |
| Registro de accesos de uvicorn | Desactivado | La línea `request` lo sustituye y añade el identificador y la duración |
| Errores sin controlar | El middleware los registra una vez, con el *traceback* y el identificador, y responde `500` con el cuerpo común de errores (`INTERNAL_ERROR`) | Si se dejaran pasar, uvicorn los registraría sin el identificador |
| Nivel | Variable `LOG_LEVEL` (por defecto `INFO`) | Subirlo o bajarlo sin cambiar la imagen |
| Qué no se registra | Query string, cabeceras y cuerpo de la petición | Pueden contener el nombre o el NIF de un cliente (RGPD). Solo se escribe la ruta |

### Limitaciones

- Los consumidores del *stream* (`traceability-service` y `submission-service`) escriben sus líneas sin `request_id`: la lectura de Redis no nace de una petición. El evento no lleva el identificador de quien lo originó.
- El identificador del gateway se pasa tal cual al servicio. Si el cliente envía uno que el servicio no acepta (más de 64 caracteres o con caracteres no permitidos), el servicio usa otro y el de la respuesta, que es el del gateway, no coincide con el de los logs.
