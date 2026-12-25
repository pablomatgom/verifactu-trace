# API gateway

El *gateway* es un contenedor de [nginx](https://nginx.org) que recibe todas las peticiones y las reenvía al servicio que corresponde. Es el único componente con un puerto publicado: los tres servicios, PostgreSQL y Redis quedan dentro de la red de Docker. Su código está en [`services/api-gateway/`](../services/api-gateway/): un `Dockerfile` y el fichero [`nginx.conf`](../services/api-gateway/nginx.conf).

## Por qué un gateway

| Sin gateway | Con gateway |
|---|---|
| Hay que abrir un puerto por servicio (8001, 8002 y 8003) | Se abre un único puerto |
| El cliente debe saber qué servicio tiene cada ruta | El cliente usa una sola dirección |
| Los servicios, con su `/docs`, quedan expuestos | Solo se alcanza lo que el gateway enruta |
| Cada servicio que se añada obliga a cambiar el grupo de seguridad | Solo se añade una ruta al `nginx.conf` |

También publica la interfaz web de consulta (ver [`web-ui.md`](web-ui.md)) y es el sitio de las medidas que afectan a todo el tráfico: límites de tamaño, cabeceras y, más adelante, HTTPS.

## Rutas

| Ruta | Destino |
|---|---|
| `/api/v1/orders`, `/api/v1/delivery-notes`, `/api/v1/invoices`, `/api/v1/documents` | `document-service` |
| `/api/v1/traceability` | `traceability-service` |
| `/api/v1/submissions` | `submission-service` |
| `/health` | Lo responde el propio gateway, sin consultar a ningún servicio |
| `/health/document-service`, `/health/traceability-service`, `/health/submission-service` | `GET /health` del servicio indicado |
| `/ui/` | `web-ui`, la página de consulta. Su prefijo se quita: `/ui/app.js` llega como `/app.js` |
| `/` | Redirige (`302`) a `/ui/` |
| Cualquier otra | `404` con el cuerpo `{"detail":"Not Found"}` |

La ruta llega al servicio tal cual, sin reescribirla: `/api/v1/orders` es la misma ruta dentro y fuera. El `/docs` y el `/openapi.json` de cada servicio no se enrutan, así que no son accesibles desde fuera.

`/api/v1/documents` y `/api/v1/traceability/documents` son rutas distintas y van a servicios distintos: el gateway compara con el principio de la ruta, completa hasta una barra.

## Qué más hace

| Qué | Cómo | Motivo |
|---|---|---|
| Identificador de petición | Respeta el `X-Request-Id` del cliente si es válido (1 a 64 caracteres de `A-Za-z0-9._-`) y, si no, genera uno. Lo pasa al servicio y lo devuelve en la respuesta | Permite seguir una petición por los registros del gateway y de los servicios. Validarlo evita que el cliente llene los logs de texto largo, y que el identificador de la respuesta sea otro que el de los logs |
| Logs | Una línea JSON por petición en `stdout`, sin IP ni query string | Ver [`observabilidad.md`](observabilidad.md) |
| Cabeceras de origen | `X-Forwarded-For`, `X-Forwarded-Proto` y `X-Real-IP` | Los servicios ven la dirección del cliente y no la del gateway |
| Tamaño del cuerpo | `client_max_body_size 1m` | Un documento ocupa pocos kilobytes; más es un abuso |
| Versión | `server_tokens off` | No revela la versión de nginx |
| Tiempos | 5 s para conectar y 30 s para leer | Un servicio colgado no retiene al cliente indefinidamente |

## La imagen

| Decisión | Elección | Motivo |
|---|---|---|
| Imagen base | `nginxinc/nginx-unprivileged:1.30-alpine` | Se ejecuta como el usuario `nginx` (UID 101) y escucha en el puerto 8080, así que no necesita ser root. La rama 1.30 es una versión estable |
| Puerto | 8080 dentro del contenedor | Un proceso sin privilegios no puede usar puertos por debajo de 1024. En la nube se publica como `80:8080`, y en local como `127.0.0.1:8080:8080` |
| Configuración | Un `default.conf` (rutas) y un `nginx.conf` principal (logs en JSON) que sustituyen a los de la imagen | Son lo único que cambia respecto a la imagen oficial. El principal es el de la imagen con el formato de log propio y `error_log` en `warn` |
| `HEALTHCHECK` | `wget --spider` a `/health` | Es lo que usa Compose para saber que está listo |
| Publicación | GHCR, con el mismo workflow `docker.yml` que los servicios | La instancia descarga `api-gateway:<tag>` igual que las demás imágenes |

## Orden de arranque

nginx resuelve el nombre de cada servicio al arrancar y no arranca si alguno no existe. Por eso `api-gateway` declara `depends_on` con `condition: service_healthy` de los tres servicios y de `web-ui`.

## Cómo se comprueba

El trabajo `integration` del CI (ver [`ci.md`](ci.md)) levanta el sistema completo y, a través del puerto 8080, comprueba que:

- el gateway y cada servicio responden en su `/health`;
- cada familia de rutas llega a su servicio: las listas responden `200` y un identificador inexistente `404`;
- una ruta desconocida y `/docs` responden `404`;
- los puertos 8001, 8002 y 8003 no responden desde el equipo.

En local:

```bash
curl http://localhost:8080/health
curl http://localhost:8080/api/v1/documents
curl http://localhost:8001/health        # falla: el servicio no tiene puerto publicado
```

## En la nube

El grupo de seguridad de Terraform abre solo el puerto 80 (`app_ports = [80]`), y el `compose.yaml` de la instancia publica `80:8080` en el gateway. Tras `terraform apply`, `terraform output api_url` da la dirección base y `terraform output health_urls` las cuatro comprobaciones de salud. Los detalles están en [`despliegue.md`](despliegue.md) y [`terraform.md`](terraform.md).

El tráfico es HTTP sin cifrar, porque no hay dominio ni certificado. Pasar a HTTPS es una mejora posible (ver [`hito3.md`](hito3.md#mejoras-posibles)).
