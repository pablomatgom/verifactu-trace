# Evidencias del Hito 5

Salidas de comandos, capturas de la consola de AWS y resultados de la campaña de carga del 27 de diciembre de 2026. La explicación y el análisis están en [`../../carga.md`](../../carga.md) y [`../../observabilidad.md`](../../observabilidad.md).

Los PDF son impresiones de la consola de AWS (la zona horaria es UTC o la local de España, y se indica en cada captura); los `.txt` son salidas de comandos, algunas como extracto. Los identificadores de recursos (instancia, volumen, VPC) son los de la sesión de la campaña, ya destruidos.

## La sesión de AWS

| Archivo | Qué demuestra |
|---|---|
| [`01-apply.txt`](01-apply.txt) | `terraform apply` (extracto): 25 recursos creados, entre ellos el grupo de logs de CloudWatch y su política de escritura, y los permisos de lectura que el rol del pipeline tiene sobre él |
| [`07-consola-ec2-instancia.pdf`](07-consola-ec2-instancia.pdf) | La instancia `t3.small` en ejecución, con 3/3 comprobaciones |
| [`08-consola-ec2-detalles.pdf`](08-consola-ec2-detalles.pdf) | Monitorización detallada, créditos de CPU en modo `unlimited`, IMDSv2 obligatorio y el rol de IAM |
| [`18-destroy.txt`](18-destroy.txt) | `terraform destroy`: 25 recursos destruidos y la comprobación de que no queda nada (instancias, volúmenes, IP, VPC, roles, parámetros y grupos de logs) |
| [`19-consola-ec2-terminada.pdf`](19-consola-ec2-terminada.pdf) | La instancia en estado «Terminada», sin IP ni VPC, a la hora del `destroy` |

## Logs en CloudWatch (issue #123)

| Archivo | Qué demuestra |
|---|---|
| [`02-logs-cloudwatch.txt`](02-logs-cloudwatch.txt) | Los cinco flujos (uno por contenedor), líneas JSON reales y la retención de 7 días |
| [`09-cloudwatch-logs-ingesta.pdf`](09-cloudwatch-logs-ingesta.pdf) | La ingesta del grupo `/verifactu-trace/containers`, con los picos de la campaña |
| [`10-cloudwatch-panel-general.pdf`](10-cloudwatch-panel-general.pdf) | Eventos de log entrantes y CPU de la instancia, sin errores de entrega |
| [`12-cloudwatch-flujos.pdf`](12-cloudwatch-flujos.pdf) | Los cinco flujos de registro y la retención de una semana |
| [`13-cloudwatch-insights-errores.pdf`](13-cloudwatch-insights-errores.pdf) | Logs Insights: los errores 5xx por servicio (`api-gateway` 3.808, `traceability-service` 3.697 y `document-service` 120) |
| [`14-cloudwatch-insights-request-id.pdf`](14-cloudwatch-insights-request-id.pdf) | Una petición seguida por su `request_id`: una fila del gateway y otra de `document-service`, con el mismo identificador |
| [`05-logs-insights.txt`](05-logs-insights.txt) | Las mismas consultas por línea de comandos, con las latencias por servicio. Insights tarda unos minutos en indexar: ver la nota de la cabecera |
| [`16-cd-auditoria-y-despliegue.txt`](16-cd-auditoria-y-despliegue.txt) | El CD lanzado a mano: la auditoría de deriva refresca el grupo de logs con el rol de solo lectura del pipeline y no encuentra diferencias; el despliegue y el *smoke test* pasan |

## La campaña de carga (issue #115)

| Archivo | Qué demuestra |
|---|---|
| [`resultados-k6/`](resultados-k6/) | El resumen de k6 de cada perfil en JSON (`smoke`, `normal`, `peak`, su repetición, `overload` y `smoke` de recuperación) y el log de la campaña, con las horas y la salud de los servicios tras cada perfil |
| [`03-docker-stats-peak.txt`](03-docker-stats-peak.txt) | `docker stats` y `top` en la instancia a mitad de una repetición de `peak`: `document-service` 84 %, PostgreSQL 55 % |
| [`04-metricas-instancia.txt`](04-metricas-instancia.txt) | CPU, créditos de CPU y red de la instancia, minuto a minuto |
| [`11-consola-ec2-monitoreo.pdf`](11-consola-ec2-monitoreo.pdf) | Los gráficos de la consola (CPU, créditos de CPU y red) con la ventana de la campaña. La CPU sale al 52 % porque el gráfico promedia cada 5 minutos |
| [`15-cloudwatch-cpu-1min.pdf`](15-cloudwatch-cpu-1min.pdf) | La CPU con período de 1 minuto: se ven los picos del 90–95 % de `peak` y `overload` |
| [`06-recuperacion.txt`](06-recuperacion.txt) | Tras `overload`: los tres `/health` en `200` y `smoke` pasando, sin reiniciar nada |
| [`17-interfaz-web-panel.pdf`](17-interfaz-web-panel.pdf) y [`17b-interfaz-web-documentos.pdf`](17b-interfaz-web-documentos.pdf) | La interfaz web en la URL pública tras la carga: 7.549 facturas y 7.549 envíos aceptados, sin huecos en la numeración |

## Notas

- Las horas de los `.txt` son UTC. En las capturas de la consola de AWS, la hora de la cabecera es la local de España (UTC+1).
- `04-metricas-instancia.txt` muestra la hora local de España (`+01:00`) en sus marcas de tiempo.
- La carga la generó k6 desde un equipo doméstico en España, no desde dentro de AWS: la latencia incluye unos 65 ms de red.
