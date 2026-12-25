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

## Qué no mide

- **Los datos de prueba no se limpian.** Cada iteración de escritura deja un pedido, un albarán y una factura (y un envío a la AEAT simulada) en la base de datos. En local se borran con `make clean`; en AWS, con `terraform destroy` al terminar.
- **Una sola máquina generadora.** k6 y el sistema compiten por la CPU cuando se ejecutan en el mismo equipo, así que los números locales son orientativos. La campaña en AWS genera la carga desde fuera de la instancia.
- **Sin autenticación.** La autenticación queda fuera del MVP (ver el [README](../README.md)), así que el script no la simula.
