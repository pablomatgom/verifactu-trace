# Pruebas de carga

Cómo se mide el comportamiento del sistema con usuarios concurrentes. Esta página explica la herramienta, el script y cómo ejecutarlo, un fallo que encontró la prueba y los resultados de la campaña en AWS con su análisis. Las evidencias están en [`evidencias/hito5/`](evidencias/hito5/README.md).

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
| `overload` | 50, 100, 200 y 400 (un minuto cada escalón) | 4,5 min | Subir la carga hasta que el sistema responda mal, para ver dónde y cómo falla |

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

### La campaña completa contra AWS

Para repetir la campaña del apartado de [resultados](#resultados-en-aws), con la infraestructura creada (`terraform apply` en `infra/`) y desde Git Bash:

```bash
API=$(terraform -chdir=infra output -raw api_url)
ID=$(terraform -chdir=infra output -raw instance_id)
aws ec2 monitor-instances --instance-ids "$ID" --region eu-north-1     # métricas cada minuto

sh loadtest/campaign.sh "$API" smoke normal peak overload              # unos 20 min
sh loadtest/metrics.sh "$ID" <inicio> <fin>                            # CPU, créditos y red (horas UTC del log)
```

- [`campaign.sh`](../loadtest/campaign.sh) ejecuta los perfiles uno tras otro con 2 minutos de pausa (`PAUSE`), mide la latencia base de la red, comprueba la salud de los tres servicios tras cada perfil y guarda un log con las horas.
- [`metrics.sh`](../loadtest/metrics.sh) lee de CloudWatch la CPU, los créditos de CPU y la red de la instancia en una ventana de tiempo.
- Los logs de los contenedores están en CloudWatch (grupo `/verifactu-trace/containers`): ver [`observabilidad.md`](observabilidad.md). En Git Bash, los comandos de `aws logs` que llevan el nombre del grupo necesitan el prefijo `MSYS_NO_PATHCONV=1`, o Git Bash convierte `/verifactu-trace/...` en una ruta de Windows.
- Al terminar, `terraform destroy` borra también el grupo de logs: hay que recoger las evidencias antes.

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

## Resultados en AWS

Una campaña, el 27 de diciembre de 2026, sobre la infraestructura de Terraform desplegada para la ocasión y destruida después. Las evidencias de cada cifra están en [`evidencias/hito5/`](evidencias/hito5/README.md).

| | |
|---|---|
| Instancia | `t3.small` (2 vCPU, 2 GB), en `eu-north-1`, con PostgreSQL, Redis y los cinco contenedores del sistema. Créditos de CPU en modo `unlimited` |
| Versión | Imágenes `latest` de `main` (el commit `9bd7f32`), con el limitador de concurrencia y los logs en CloudWatch |
| Generador de carga | k6 en un contenedor en el equipo del autor, en España, sobre una conexión doméstica. No se midió su consumo de CPU |
| Orden | `smoke`, `normal`, `peak` y `overload`, con 2 min de pausa; la base de datos parte vacía y llega a unas 7.500 facturas |
| Red | Una petición a `/health` tarda 130 ms desde el equipo (65 ms de conexión): **unos 65 ms de la latencia de cada petición son el camino a Estocolmo**, no el sistema |

### Resultados por perfil

Una ejecución por perfil, más una repetición de `peak`. Las latencias son las que ve el cliente, en milisegundos, y los umbrales son los de [Umbrales](#umbrales).

| Perfil | Usuarios | Peticiones/s | Media | p95 | p99 | Máx. | Fallos | Visibilidad del evento (p95) |
|---|---|---|---|---|---|---|---|---|
| `smoke` | 1 | 2,4 | 79 | 97 | 120 | 139 | 0 % | 71 ms |
| `normal` | 10 | 21,8 | 78 | 96 | 118 | 385 | 0 % | 75 ms |
| `peak` | 50 | 82,7 | 175 | 396 | 595 | 1.414 | 0 % | 87 ms |
| `peak` (repetición) | 50 | 79,8 | 187 | 424 | 627 | 1.169 | 0 % | 88 ms |
| `overload` | 400 | 104,6 | 1.089 | 2.076 | 4.165 | 8.061 | **13,4 %** (3.808) | **11,4 s** |
| `smoke` tras `overload` | 1 | 2,3 | 81 | 101 | 117 | 119 | 0 % | 93 ms |

Veredicto frente a los umbrales: `smoke`, `normal` y `peak` los cumplen todos. En `peak` el p95 está en 396 ms de un máximo de 500 (el 79 %), así que el margen es corto. `overload` no tiene umbrales; con los de `peak` habría fallado en el porcentaje de fallos (13,4 % frente a 1 %), en el p95 (2,08 s frente a 500 ms), en el p99 (4,2 s frente a 1,5 s) y en la visibilidad del evento (11,4 s frente a 3 s).

### La capacidad: unas 80 peticiones por segundo, limitadas por la CPU

- **De `normal` a `peak`** las peticiones por segundo se multiplican por 3,8 (de 21,8 a 82,7) y el p95 por 4 (de 96 a 396 ms). La latencia mínima no se mueve (65 ms, el camino de red): lo que crece es la espera en cola.
- **La CPU explica el techo.** Con unas 22 peticiones/s la instancia está al 20 % de CPU y con unas 83 al 93–95 %: cerca de un 1 % de CPU por cada petición por segundo. Extrapolado, la instancia se satura a unas 90 peticiones/s, y `overload` solo consigue 105 (un 26 % más que `peak`) a costa de errores.
- **Quién usa la CPU.** A mitad de una repetición de `peak`, `docker stats` da: `document-service` 84 %, PostgreSQL 55 %, `traceability-service` 19 %, `submission-service` 8 %, Redis 5 %, gateway 3 %. `document-service` corre con **un solo proceso de uvicorn**, que no puede usar más de un núcleo; PostgreSQL comparte con él los dos vCPU. La carga media era de 4,8 en una máquina de 2 vCPU.
- **Las dos ejecuciones de `peak` coinciden** (83 y 80 peticiones/s, p95 de 396 y 424 ms): la variación entre ellas es de un 4 % en peticiones/s y de un 7 % en el p95, que es el orden de error que conviene suponer a todas las cifras.

### Créditos de CPU

Una `t3.small` gana 24 créditos por hora (0,4 por minuto) y gasta 1 por cada minuto de un vCPU al 100 %. Con la CPU al 93 % de 2 vCPU gasta unos 1,9 por minuto, casi cinco veces lo que gana.

- El saldo era de 1–2 créditos (en modo `unlimited` la instancia no tiene créditos de lanzamiento) y se agotó hacia las 11:50 UTC, en pleno `peak`.
- Desde entonces la instancia **tomó créditos prestados** (de recargo): el saldo de recargo pasó de 0 a 1,1 y a 6,3 créditos hacia el final de `overload`. No se limitó la CPU, y no se había cobrado nada al terminar la ventana (`CPUSurplusCreditsCharged` a 0). Con los 6,3 créditos, el cobro máximo es del orden de medio céntimo (unos 0,05 USD por vCPU-hora de recargo).
- **Las cifras dependen de `unlimited`.** En modo `standard`, al agotarse los créditos AWS limita la CPU a la base de la instancia (un 20 % por vCPU), y el rendimiento de `peak` y `overload` habría sido mucho peor. Para una carga sostenida habría que dimensionar con una instancia sin créditos o vigilar `CPUCreditBalance`.

### `overload`: cómo falla y cómo se recupera

400 usuarios son ocho veces los de `peak`, y la instancia ya iba al límite con 50. Lo observado:

- **Falla rechazando, no cayéndose.** De los 3.808 errores, 3.806 son `503` de los limitadores de concurrencia y 2 son `502` del gateway; no hay un solo `500`. La latencia máxima fue de 8 s, lejos de los 30 s del tiempo máximo del gateway, y los servicios siguieron respondiendo al terminar sin intervenir. El p95 de 2,08 s es la firma del mecanismo: una petición que no encuentra sitio espera 2 s y se rechaza.
- **Quién rechaza.** Según CloudWatch Logs Insights, `traceability-service` devolvió 3.697 `503` y `document-service` 120; `submission-service`, ninguno. Cada verificación de una cadena recalcula todos los hashes, y es la parte que más CPU pide por petición: es el primer cuello de botella real del sistema.
- **Las escrituras se protegieron mejor que las lecturas.** De unas 3.170 emisiones, fallaron 24 pedidos, 19 albaranes y 15 facturas (menos de un 1 %), mientras que las consultas fallaron en 1.263 de unas 13.250 (un 9,5 %). No es una prioridad diseñada: es consecuencia de dónde está el cuello de botella.
- **La parte asíncrona se atrasa pero se recupera.** El tiempo hasta que una factura es visible en la trazabilidad pasó de unos 75–90 ms (p95 en `normal` y `peak`) a 11,4 s (p95) y 46 s (máximo) en `overload`. Al terminar la prueba el panel de la interfaz mostraba **7.549 facturas y 7.549 envíos a la AEAT aceptados**, ninguno en curso, rechazado ni fallido: la cola de Redis se vació sola y ninguna factura se perdió.
- **La numeración no tiene huecos.** La última factura es `F-2026-007549`, con 7.549 emitidas, incluso con los `503` y los flujos cortados. Los 19 pedidos y 15 albaranes de más que de facturas son los flujos que un `503` cortó a medias, y coinciden con los fallos que contó k6.
- **Se recupera al instante.** Al terminar `overload` los tres `/health` responden `200` en 132–134 ms, lo mismo que antes de empezar, y `smoke` vuelve a pasar sin reiniciar nada. Esto es lo que no ocurría antes de corregir el [fallo del pool de conexiones](#un-fallo-que-encontró-la-prueba-el-servicio-no-se-recuperaba).

### Comparación con las medidas locales

| | Local (portátil, sin red) | AWS (`t3.small`, con red) |
|---|---|---|
| `normal`: peticiones/s | 26,7 | 21,8 |
| `normal`: p95 | 19 ms | 96 ms |
| `overload`: peticiones/s | 145,6 | 104,6 |
| `overload`: fallos | 8,6 % | 13,4 % |
| `overload`: p95 | 2,0 s | 2,08 s |

La diferencia de 77 ms en `normal` es, casi entera, el camino de red (65 ms). En `overload`, el portátil tiene más CPU que una `t3.small` y aguanta un 40 % más de peticiones con menos rechazos; el p95 es el mismo porque lo fija el limitador (2 s de espera).

### Qué se haría para aguantar más

No se ha hecho: son las líneas de trabajo que salen del análisis, de más a menos barata.

1. **Vigilar lo que importa.** Alarmas sobre `CPUCreditBalance`, la CPU y la tasa de `503`; hoy no hay ninguna.
2. **Más de un núcleo para `document-service`.** Más procesos de uvicorn o réplicas, que necesitan más de 2 vCPU: una instancia mayor.
3. **Quitar PostgreSQL de la instancia.** Hoy compite por la CPU con los servicios (el 55 % en `peak`). Un servicio gestionado lo separaría, con coste.
4. **No recalcular la cadena entera en cada verificación** en `traceability-service`, por ejemplo guardando hasta dónde está verificada.
5. **Replicar la instancia detrás de un balanceador.** Es el único cambio que da disponibilidad además de capacidad, y el de más coste y complejidad.

## Qué no mide

- **Los datos de prueba no se limpian.** Cada iteración de escritura deja un pedido, un albarán y una factura (y un envío a la AEAT simulada) en la base de datos. En local se borran con `make clean`; en AWS, con `terraform destroy` al terminar.
- **Una sola máquina generadora.** k6 y el sistema compiten por la CPU cuando se ejecutan en el mismo equipo, así que los números locales son orientativos. La campaña en AWS genera la carga desde fuera de la instancia.
- **Sin autenticación.** La autenticación queda fuera del MVP (ver el [README](../README.md)), así que el script no la simula.
- **Un solo generador, en una conexión doméstica.** No se midió el consumo de CPU ni de red de k6, así que no se puede descartar que a 400 usuarios limitara el generador y no la instancia. A favor de que no fue así, la CPU de la instancia estaba al 93–95 %.
- **Una ejecución por perfil.** La repetición de `peak` da una variación del 4 % en peticiones/s y del 7 % en el p95; no hay réplicas del resto.
- **La base de datos crece durante la campaña**, de vacía a unas 7.500 facturas, así que los perfiles posteriores ven tablas más grandes que los primeros. No se midió cuánto afecta.
- **Los envíos a la AEAT son simulados** y responden al instante. Una AEAT real, más lenta y con límites, cambiaría el comportamiento de `submission-service`.
- **Sin cifrado en tránsito.** El tráfico va por HTTP, así que no incluye el coste de TLS.
- **CloudWatch Logs Insights tarda unos minutos en indexar** las últimas líneas: una primera consulta, hecha justo al acabar, daba 133 errores menos en el gateway. Las cifras de los logs se tomaron más tarde y coinciden con las de k6.
- **Una sola instancia, una sola zona.** Los resultados no dicen nada de la disponibilidad ante una caída.
