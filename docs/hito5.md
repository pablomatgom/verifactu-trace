# Decisiones del Hito 5

Este documento recoge las decisiones del Hito 5 (observabilidad, pruebas de carga y release final), lo que ocurrió al ponerlas en marcha y dónde se cumple cada entregable del enunciado. El detalle técnico está en [`observabilidad.md`](observabilidad.md) y [`carga.md`](carga.md), y las evidencias, en [`evidencias/hito5/`](evidencias/hito5/README.md).

## Qué se hizo, en una página

El hito pedía poder **ver** el sistema (su salud y sus logs), **medirlo** bajo carga y **entregarlo** documentado. Ocho issues lo cubren:

| Issue | Qué entrega |
|---|---|
| #111 | `GET /health` comprueba PostgreSQL y Redis, y responde `503` indicando cuál falla |
| #112 | Logs JSON en los tres servicios, con un identificador de petición que pasa de un servicio a otro |
| #113 | Logs JSON en el gateway y en la interfaz web (nginx), sin IP ni *query string* |
| #114 | Script de carga con k6, cuatro perfiles y umbrales |
| #121 | Corrección de un fallo que encontró la prueba: tras una sobrecarga, los servicios no se recuperaban |
| #123 | Logs de los contenedores en CloudWatch, visibles en la consola de AWS |
| #115 | La campaña de carga en AWS y su análisis |
| #116 | Esta documentación y la release `v1.0.0` |

## Salud con dependencias

`GET /health` dejó de ser «el proceso está vivo» y pasó a ser «el servicio puede trabajar»: ejecuta `SELECT 1` en PostgreSQL y `PING` en Redis, con un tiempo máximo corto en cada una (2 s para Redis y 3 s de `connect_timeout` para PostgreSQL). Si falla algo responde `503` y `detail` dice qué (`redis`, `database` o `database, redis`).

- **Un solo endpoint, sin separar «vivo» y «listo».** Con Compose y el despliegue por Systems Manager basta saber si el servicio está listo; separarlos no cambiaría ninguna decisión del proyecto.
- **Consecuencia:** el `HEALTHCHECK` de los Dockerfiles, `depends_on: service_healthy` y la espera del CD (con su vuelta atrás) detectan ahora también un Redis caído, sin tocar su configuración.
- **Un `503` por Redis no quiere decir que el servicio haya dejado de atender:** `document-service` guarda las facturas aunque no pueda publicar el evento. Avisa de que la parte asíncrona está rota.

## Logs estructurados

Cada línea que escribe un contenedor es un objeto JSON con `timestamp`, `level`, `service`, `message` y, durante una petición, `request_id`. Se hizo con la biblioteca estándar, sin dependencias nuevas.

- **Un identificador por petición.** El gateway genera el `X-Request-Id`, o respeta el del cliente si es válido (1 a 64 caracteres de `A-Za-z0-9._-`, que es lo que aceptan los servicios). Los servicios lo escriben en cada línea, lo devuelven y se lo pasan entre sí.
- **Sin datos personales.** No se registra la IP del cliente, la *query string*, las cabeceras ni el cuerpo: en la *query string* puede ir el nombre o el NIF de un cliente. El formato por defecto de nginx lo escribía todo, y se sustituyó. El CI comprueba que una consulta con un nombre y un NIF no llega a ningún log.
- **Los errores sin controlar** se registran una vez, con su *traceback* y su identificador, y se responden con el cuerpo de error común (`INTERNAL_ERROR`).
- **Lo que no es JSON:** nginx escribe sus propios avisos y errores en un formato de texto fijo. Un contenedor sano no escribe nada que no sea JSON, pero un error de nginx saldría en texto.

## Un limitador de concurrencia

La primera ejecución local de `overload` dejó `document-service` colgado: seguía sin responder aunque la carga hubiera terminado. Las conexiones de la base de datos y los hilos del servidor formaban una cola que tardaba minutos en vaciarse (ver [`carga.md`](carga.md#un-fallo-que-encontró-la-prueba-el-servicio-no-se-recuperaba)).

La corrección es un middleware que deja entrar como máximo 12 peticiones a la vez (las 15 conexiones del pool menos tres reservadas para `/health`). La que no encuentra sitio en 2 s recibe `503` con `Retry-After`. Cambia un servicio que se cuelga por uno que rechaza rápido, y es lo que la campaña de AWS confirmó: bajo `overload` no hubo un solo `500` y el sistema se recuperó al instante.

## Logs en la consola de AWS

El enunciado habla de «inspeccionar los logs en la consola del proveedor», así que en la instancia Docker envía los cinco contenedores a CloudWatch Logs con el *driver* `awslogs`: un grupo en `eu-north-1`, un flujo por contenedor y 7 días de retención.

- **Modo `non-blocking`.** Si CloudWatch va lento, la aplicación no espera para escribir un log: se pierden líneas, no se bloquea el servicio. Es el mismo criterio que el limitador.
- **Mínimo privilegio.** La instancia solo puede escribir en ese grupo (no crea grupos ni lee otros). El rol de solo lectura del pipeline puede leerlo, para que la auditoría del CD siga funcionando; se comprobó lanzando el CD a mano ([`16-cd-auditoria-y-despliegue.txt`](evidencias/hito5/16-cd-auditoria-y-despliegue.txt)).

## Pruebas de carga

Se eligió **k6** frente a Locust, JMeter o herramientas de una sola petición como `ab` (ver [`carga.md`](carga.md#herramienta)): da p95 y p99 y los umbrales con código de salida, y el escenario es código que se revisa. Simula el flujo real de un usuario de la interfaz web (emitir pedido, albarán y factura, o consultar), y añade una métrica propia, `event_visibility_ms`: lo que tarda una factura en ser visible en la trazabilidad, que viaja por Redis de forma asíncrona.

La campaña se hizo en una sola sesión de AWS de menos de hora y media (de las 11:30 a las 12:55 UTC), y la infraestructura se destruyó después. Las cifras, el análisis y las limitaciones están en [`carga.md`](carga.md#resultados-en-aws). Lo esencial: capacidad de unas 80 peticiones/s, limitada por la CPU (un solo proceso de `document-service` y PostgreSQL compartiendo 2 vCPU); y, bajo 400 usuarios, un 13,4 % de peticiones rechazadas con `503` y ningún dato perdido.

## La aplicación en vivo

El enunciado pide un enlace público a la aplicación en vivo. **La infraestructura está apagada**, y es una decisión: la instancia cuesta mientras exista (una estimación de unos 0,6 USD al día), y la API no tiene autenticación (queda fuera del alcance del proyecto) y va por HTTP, así que una dirección pública abierta durante semanas expondría una API sin protección con datos de prueba. En su lugar, el README ([Aplicación en vivo](../README.md#aplicación-en-vivo)) enlaza las capturas de la interfaz funcionando en AWS tras la carga, la forma de levantarla en local en un minuto (`make up`) y la de levantarla en AWS en cinco (la guía de despliegue).

## Qué salió mal

| Qué pasó | Causa | Qué se hizo |
|---|---|---|
| SonarCloud falló la PR de la salud (52,5 % de duplicación) | Los tres servicios son imágenes independientes y repiten por diseño su módulo de `health`, `db` y los tests | Se excluyeron de la medida de duplicación esos módulos (y después `logging_config.py` y `concurrency.py`), en la configuración de SonarCloud. Está en [`ci.md`](ci.md#sonarcloud-y-la-duplicación) |
| Un test de OpenAPI falló | El texto de ayuda de `/health` publicaba la palabra «PostgreSQL» en `/docs` | La ayuda pública se redactó sin detalles internos, y el detalle pasó a un comentario |
| El perfil `smoke` no ejecutó ninguna iteración | Subía de 0 a 1 usuario durante los 30 s enteros | Ahora sube en 2 s y se mantiene |
| Tras `overload`, `document-service` no se recuperaba | Cola entre las conexiones de la base de datos y los hilos del servidor | El limitador de concurrencia, `pool_timeout` de 5 s y un tiempo máximo de transacción inactiva en PostgreSQL (#121) |
| La respuesta llevaba dos cabeceras `X-Request-Id` | El gateway la añadía y el servicio la devolvía también | El gateway oculta la del servicio (`proxy_hide_header`) |
| El gateway daba `502` tras recrear solo los servicios | nginx resuelve el nombre de cada servicio al arrancar y guarda la dirección | Solo ocurre en local si no se recrea el gateway; el CD recrea las cinco imágenes a la vez (ver `16-cd-auditoria-y-despliegue.txt`) |
| CloudWatch Logs Insights dio 133 errores menos que k6 | Indexa las últimas líneas con unos minutos de retraso | Se repitieron las consultas más tarde y coinciden con k6 (3.808). Queda como limitación |
| Los comandos de `aws logs` fallaban en Git Bash | Convierte `/verifactu-trace/...` en una ruta de Windows | `MSYS_NO_PATHCONV=1` delante del comando |
| No se capturó `docker stats` durante `overload` | Se olvidó en el plan de la sesión | Se repitió `peak` en la instancia y se capturó a mitad ([`03-docker-stats-peak.txt`](evidencias/hito5/03-docker-stats-peak.txt)): dio casi lo mismo que la campaña |
| `carga.md` decía que `overload` dura 5,5 min | Error al sumar los escalones | Dura 4,5 min; se corrigió al analizar los resultados |

## Entregables del hito y dónde se cumplen

### Pila de observabilidad y telemetría

| Requisito | Dónde se cumple |
|---|---|
| Un `/health` que valide el estado y la conectividad con la base de datos o servicios dependientes | `app/api/health.py` de los tres servicios, con tests y una comprobación en el CI que para Redis y espera el `503` (ver [`observabilidad.md`](observabilidad.md#comprobación-de-salud)). Respuesta real, con las dependencias en `ok`, en el *smoke test* del CD: [`16-cd-auditoria-y-despliegue.txt`](evidencias/hito5/16-cd-auditoria-y-despliegue.txt) |
| Logs estructurados en JSON por `stdout`/`stderr` | `app/logging_config.py` de los servicios y [`main.conf`](../services/api-gateway/main.conf) de nginx. El CI comprueba que todas las líneas de los cinco contenedores son JSON. En la consola de AWS: [`02-logs-cloudwatch.txt`](evidencias/hito5/02-logs-cloudwatch.txt), [`12`](evidencias/hito5/12-cloudwatch-flujos.pdf), [`13`](evidencias/hito5/13-cloudwatch-insights-errores.pdf) y [`14`](evidencias/hito5/14-cloudwatch-insights-request-id.pdf) |

### Pruebas de carga y resiliencia

| Requisito | Dónde se cumple |
|---|---|
| Un script con usuarios concurrentes contra el endpoint público, con una herramienta de código abierto | [`loadtest/script.js`](../loadtest/script.js) (k6), lanzado con [`run.sh`](../loadtest/run.sh) o [`campaign.sh`](../loadtest/campaign.sh). Ejecutado contra la IP pública de la instancia: [`resultados-k6/campana.log`](evidencias/hito5/resultados-k6/campana.log) |
| Análisis de los resultados: RPS, latencia (p95 y p99), tasa de errores y comportamiento ante la sobrecarga | [`carga.md`](carga.md#resultados-en-aws), con los resúmenes de k6 ([`resultados-k6/`](evidencias/hito5/resultados-k6/)), la CPU y los créditos de la instancia ([`04`](evidencias/hito5/04-metricas-instancia.txt), [`11`](evidencias/hito5/11-consola-ec2-monitoreo.pdf) y [`15`](evidencias/hito5/15-cloudwatch-cpu-1min.pdf)), el reparto por contenedor ([`03`](evidencias/hito5/03-docker-stats-peak.txt)) y la recuperación ([`06`](evidencias/hito5/06-recuperacion.txt)) |

### Entrega oficial y documentación final

| Requisito | Dónde se cumple |
|---|---|
| Documentación consolidada en el `README.md`: manual de arquitectura | [Arquitectura](../README.md#arquitectura) y [Especificación de la API REST](../README.md#especificación-de-la-api-rest) |
| Guía de reproducción local | [Desarrollo local](../README.md#desarrollo-local) |
| Guía de despliegue | [Guía de despliegue](../README.md#guía-de-despliegue) e [Infraestructura en AWS](../README.md#infraestructura-en-aws) |
| Enlace público a la aplicación en vivo | [Aplicación en vivo](../README.md#aplicación-en-vivo): la infraestructura está apagada por decisión (ver arriba), y el apartado enlaza las capturas de la aplicación funcionando en AWS y cómo levantarla |
| GitHub Release `v1.0.0` vinculada al commit final | La etiqueta anotada `v1.0.0` y su [release](https://github.com/pablomatgom/verifactu-trace/releases/tag/v1.0.0), sobre el último commit de `main` de la entrega (ver [Versión](#versión)) |

## Versión

El estado entregado del hito, y del proyecto, es la versión **`v1.0.0`**, un tag anotado sobre `main`. Al subirlo, `docker.yml` publica en GHCR las imágenes `ghcr.io/pablomatgom/verifactu-trace/<servicio>:1.0.0` (y `sha-<commit>`) de las cinco: `document-service`, `traceability-service`, `submission-service`, `api-gateway` y `web-ui`.

La campaña de carga y el resto de las evidencias se tomaron con el commit `9bd7f32`. Desde entonces ha cambiado solo la documentación (la de la campaña y esta) y la cadena `version` que declara FastAPI en los tres servicios, de `0.1.0` a `1.0.0`; el comportamiento de la aplicación y de la infraestructura es el que se midió.

## Mejoras posibles

| Mejora | Qué resuelve | Por qué no se hizo |
|---|---|---|
| **Alarmas** sobre la CPU, `CPUCreditBalance` y la tasa de `503` | Enterarse de una sobrecarga sin mirar la consola | Fuera del alcance; hoy no hay ninguna |
| **Más de un núcleo para `document-service`** y una instancia mayor | La CPU es el techo: unas 80 peticiones/s | Cuesta más, y la campaña ya muestra dónde está el límite |
| **PostgreSQL fuera de la instancia** (un servicio gestionado) | Hoy compite con los servicios por la CPU (el 55 % en `peak`) | Coste. Ver [`hito3.md`](hito3.md#mejoras-posibles) |
| **No recalcular la cadena entera** en cada verificación de `traceability-service` | Es lo primero que se rechaza bajo carga | Habría que guardar hasta dónde está verificada, y cambiar el modelo |
| **Dos instancias detrás de un balanceador** | Capacidad y disponibilidad: sobrevivir a la caída de una instancia | Duplica el coste y obliga a sacar PostgreSQL del contenedor |
| **HTTPS con dominio** | Hoy el tráfico va en HTTP, y la medida no incluye el coste de TLS | Necesita un dominio y un balanceador que termine TLS |
| **Autenticación de usuarios** (`X-API-Key` en el gateway) | Hoy cualquiera con la dirección puede usar la API. Permitiría dejar una URL pública permanente | Fuera del alcance del proyecto |
| **Un generador de carga dentro de AWS** | Quitar de la latencia los 65 ms del camino de red, y el límite de un equipo doméstico | Otra instancia que desplegar y destruir en cada campaña |
