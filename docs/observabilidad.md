# Observabilidad

Cómo se comprueba el estado de los servicios y qué rastro dejan. Esta página crece con el Hito 5: aquí está la comprobación de salud, y los logs estructurados se añaden con sus issues.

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
