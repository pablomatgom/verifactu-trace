# Pruebas de carga

Cómo se mide el comportamiento del sistema con usuarios concurrentes. Esta página explica la herramienta, el script y cómo ejecutarlo. Los resultados de la campaña en AWS y su análisis se añaden en la issue de la campaña.

## Herramienta

Se usa [**k6**](https://k6.io/) (Grafana, licencia AGPL-3.0), que se ejecuta en un contenedor (`grafana/k6:2.4.0`), así que no hay que instalar nada más que Docker.

| Alternativa | Por qué no |
|---|---|
| Locust | Es Python, como los servicios, y sería razonable. k6 da ya hechos los percentiles (p95 y p99) y los umbrales con código de salida, y el escenario es código que se revisa en el repositorio, sin añadir nada más al CI que un contenedor |
| JMeter | Se configura con una interfaz gráfica y ficheros XML poco legibles en un repositorio |
| `ab` o `wrk` | Lanzan una sola petición repetida: no pueden simular el flujo de un usuario (crear un pedido, un albarán y una factura) |

k6 describe el escenario en JavaScript, que se revisa y versiona como cualquier código, calcula los percentiles (p95 y p99) y los umbrales de éxito por sí mismo, y devuelve un código de salida distinto de cero si no se cumplen, así que sirve también en el CI.

## El script

[`loadtest/script.js`](../loadtest/script.js) simula usuarios de la interfaz web. En cada iteración, un usuario hace **una** de estas cosas:

| Qué | Cuándo | Peticiones |
|---|---|---|
| **Emitir** | El 20 % de las iteraciones (`WRITE_RATIO`) | `POST /orders`, `POST /delivery-notes`, `POST /invoices` y, hasta que el evento llega a la trazabilidad, `GET /traceability/.../verification` |
| **Consultar** | El resto | Una de estas: listar facturas (40 %), leer una factura (20 %), verificar su cadena (15 %), ver su cadena de documentos (15 %) o listar envíos (10 %) |

Después espera 0,5 s (`THINK_TIME`), como una persona entre dos acciones.

Antes de empezar, `setup()` emite una factura que los usuarios que consultan leen todos, y comprueba que llega a la trazabilidad.

Cada endpoint tiene su propia etiqueta (`GET /documents/{id}` y no la URL con el identificador), para que el informe tenga una fila por endpoint y no miles.

### Métrica propia

`event_visibility_ms` mide cuánto tarda una factura en ser visible en la trazabilidad. Las facturas llegan por Redis a `traceability-service` de forma asíncrona, así que esa cola es la parte del sistema que puede quedarse atrás con carga sin que ninguna petición HTTP falle. El `404` mientras se espera no cuenta como petición fallida.

### Perfiles

| Perfil | Usuarios | Duración | Para qué |
|---|---|---|---|
| `smoke` | 1 | 30 s | Comprobar que el script y el sistema funcionan. Es el que ejecuta el CI |
| `normal` | 10 | 3 min | La carga que el sistema debe llevar sin esfuerzo |
| `peak` | 50 | 3 min | Un pico de demanda, varias veces la carga normal |
| `overload` | 50, 100, 200 y 400 (un minuto cada escalón) | 5,5 min | Subir la carga hasta que el sistema responda mal, para ver dónde y cómo falla |

### Umbrales

Los perfiles `smoke`, `normal` y `peak` exigen:

| Métrica | Umbral |
|---|---|
| Peticiones fallidas (`http_req_failed`) | menos del 1 % |
| Latencia p95 (`http_req_duration`) | menos de 500 ms |
| Latencia p99 | menos de 1500 ms |
| `event_visibility_ms` p95 | menos de 3 s |

El perfil `overload` no tiene umbrales: su objetivo es ver qué pasa cuando no se cumplen, así que un umbral roto no diría nada nuevo.

## Cómo ejecutarlo

Con el sistema levantado (`make up`):

```bash
make loadtest PROFILE=normal
# o, sin make
sh loadtest/run.sh normal
```

Contra otro despliegue, con su dirección:

```bash
sh loadtest/run.sh peak http://<ip-publica>
```

Se imprime el resumen (con RPS en `http_reqs`, y latencia con p90, p95 y p99 por endpoint y en total) y se guarda también en `loadtest/results/` como JSON (esa carpeta no se versiona: lo que merece conservarse se copia a las evidencias).

Variables opcionales: `WRITE_RATIO` (por defecto `0.2`) y `THINK_TIME` (por defecto `0.5`), por ejemplo `WRITE_RATIO=1 sh loadtest/run.sh normal` para cargar solo la escritura.

| Detalle | Decisión |
|---|---|
| Red | `host.docker.internal`, que desde el contenedor llega al puerto 8080 publicado en el equipo (Docker Desktop y Linux). El CI usa `K6_NETWORK=host` |
| Versión | `grafana/k6:2.4.0`, fijada, para que los resultados sean comparables |
| p99 | k6 solo imprime p90 y p95 por defecto: `summaryTrendStats` añade p99 |

### En el CI

El trabajo `integration` ejecuta el perfil `smoke` contra el sistema levantado con Compose. No mide rendimiento (la máquina del CI es pequeña y compartida), pero comprueba que el script sigue funcionando con la API tal como está: si un endpoint cambia y el script queda obsoleto, el CI lo detecta.

## Un fallo que encontró la prueba: el servicio no se recuperaba

El primer `overload` local dejó a `document-service` colgado: seguía `unhealthy` y todas las peticiones daban timeout, sin que ninguna carga lo mantuviera, hasta que se reinició el contenedor. Se reprodujo con un ataque más corto (300 usuarios leyendo durante 40 s) y se encontró la causa.

**Causa.** Es la explicación que encaja con lo observado y que la corrección confirma (no se inspeccionaron los hilos del proceso). Cada petición que usa la base de datos retiene una conexión del pool (15 como máximo: 5 y 10 de margen) hasta que termina de construir su respuesta, y para terminar necesita un hilo de los 40 que tiene el servidor. Con más peticiones que conexiones, los 40 hilos se llenan de peticiones que esperan una conexión, y las peticiones que ya la tienen esperan un hilo libre. Nadie avanza hasta que las que esperan se rinden a los 30 s, y lo hacen por lotes de 40 mientras detrás hay cientos en cola. Las 15 conexiones aparecían en PostgreSQL como `idle in transaction`, siempre las mismas. No era una fuga, sino una cola que tardaba minutos u horas en vaciarse.

**Corrección** (en los tres servicios, que usan el mismo patrón):

| Cambio | Para qué |
|---|---|
| `ConcurrencyLimitMiddleware` (`app/concurrency.py`): como mucho 12 peticiones a la vez. Una que no encuentra sitio en 2 s recibe `503` con `Retry-After: 1` y el código `SERVICE_BUSY` | Nunca hay más peticiones dentro que conexiones, así que ninguna espera una conexión que retiene otra. Lo que no cabe se rechaza rápido, en lugar de esperar un timeout. `/health` queda fuera del límite |
| `pool_timeout` de 5 s (antes 30 s) | Si aun así alguna petición se quedara sin conexión, falla antes |
| `idle_in_transaction_session_timeout` de 60 s en PostgreSQL | Red de seguridad: si una petición dejara una conexión abierta, PostgreSQL la cierra y el pool la recupera |

Los 12 salen de las 15 conexiones menos tres que se dejan libres para el *health check* y el trabajo en segundo plano (`MAX_CONCURRENT_REQUESTS`, y `QUEUE_WAIT_SECONDS` para la espera).

**Efecto** (medidas locales, orientativas):

| | Antes | Después |
|---|---|---|
| 300 usuarios leyendo 40 s | 11 peticiones/s, 89 % de fallos, servicio colgado | 247 peticiones/s, 0 % de fallos |
| Perfil `overload` | 58 peticiones/s, latencia máxima 30 s | 145 peticiones/s, latencia máxima 5 s |
| Al terminar la carga | `unhealthy` hasta reiniciar el contenedor | `health` responde `200` en milisegundos y no queda ninguna conexión en `idle in transaction` |

Tras la corrección, bajo `overload` **`document-service` no rechazó ninguna petición**. Quien más rechazó fue `traceability-service` (alrededor del 9 % del total de peticiones, con `503`), porque cada verificación recalcula la cadena de hashes. Es el primer cuello de botella del sistema.

## Qué no mide

- **Los datos de prueba no se limpian.** Cada iteración de escritura deja un pedido, un albarán y una factura (y un envío a la AEAT simulada) en la base de datos. En local se borran con `make clean`; en AWS, con `terraform destroy` al terminar.
- **Una sola máquina generadora.** k6 y el sistema compiten por la CPU cuando se ejecutan en el mismo equipo, así que los números locales son orientativos. La campaña en AWS genera la carga desde fuera de la instancia.
- **Sin autenticación.** La autenticación queda fuera del MVP (ver el [README](../README.md)), así que el script no la simula.
