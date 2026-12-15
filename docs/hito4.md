# Decisiones del Hito 4

Este documento recoge las decisiones del Hito 4 (despliegue continuo, reconciliación automatizada y seguridad), lo que ocurrió al ponerlas en marcha y dónde se cumple cada entregable del enunciado. El detalle técnico de cada pieza está en [`cd.md`](cd.md) (el workflow), [`seguridad.md`](seguridad.md) (controles y RGPD) y [`gateway.md`](gateway.md) (el punto de entrada). Las salidas y capturas están en [`evidencias/hito4/`](evidencias/hito4/README.md).

## El flujo completo

Un merge a `main` termina con la nueva versión en AWS sin ningún paso manual:

```mermaid
flowchart LR
    pr["Pull request"] --> checks["CI y Docker<br/>lint, tests, integración,<br/>imágenes"]
    checks --> merge["Merge a main"]
    merge --> ci["CI en main"]
    merge --> docker["Docker en main<br/>publica sha-1234567"]
    ci -- "éxito" --> audit["audit<br/>terraform plan<br/>-detailed-exitcode"]
    docker -.-> images["images<br/>espera las imágenes"]
    audit -- "sin cambios" --> deploy["deploy<br/>Systems Manager"]
    images --> deploy
    audit -- "diferencias" --> stop["Se detiene"]
    deploy --> smoke["Prueba de humo<br/>por el puerto 80"]
```

Los cuatro pasos que lo hacen posible se decidieron así.

| Decisión | Elección | Motivo |
|---|---|---|
| Disparador | `workflow_run` del CI, solo tras un push a `main` | El CD parte de un CI en verde, y un pull request nunca despliega |
| Qué se despliega | La punta de `main`, solo si es el commit que pasó el CI | Si entretanto se fusionó otro, el CD de este se salta y lo hace el del siguiente. Así el código que se descarga no depende de datos de la ejecución que lo activó |
| Cómo llega a la instancia | `aws ssm send-command` con el `compose.yaml` y el script del commit, sin SSH | Ya no hay ningún puerto de administración abierto ni llave que guardar |
| Cuándo corre | Solo con la variable `CD_ENABLED` en `true` | La infraestructura se destruye entre sesiones, y sin ella cada merge dejaría el CD en rojo |

## Un solo puerto público: el gateway

Hasta el Hito 3 cada servicio tenía su puerto abierto (8001 a 8003). Un contenedor de nginx es ahora el único punto de entrada: enruta cada ruta de la API al servicio que la tiene, y los servicios, PostgreSQL y Redis quedan sin puerto publicado. Se abre solo el puerto 80, lo que simplifica el grupo de seguridad (una regla en lugar de tres), reduce lo expuesto y es también el sitio donde se sirve la interfaz web (ver [Interfaz web](#interfaz-web)). Las rutas, la imagen y su prueba en el CI están en [`gateway.md`](gateway.md).

## Estrategia de actualización

**Decisión: *rolling update* sobre la instancia, con imágenes inmutables y vuelta atrás automática.**

| Alternativa | Qué hace | Por qué se descartó |
|---|---|---|
| **Rolling update con Compose (elegida)** | Cambia la etiqueta de la imagen y recrea solo los contenedores que cambian, esperando a que cada uno esté sano | |
| Reemplazar la instancia con Terraform | Crea una instancia nueva con la versión nueva y destruye la antigua (la inmutable por excelencia) | Tarda unos cinco minutos con el sistema caído, y exigiría dar al pipeline permisos de escritura sobre EC2 y los discos |
| Dos instancias y un balanceador | Se actualiza una mientras la otra sirve | Es la única forma de no cortar el servicio en absoluto, pero duplica el coste y necesita un balanceador. Queda como mejora |
| Desplegar la etiqueta `latest` | Siempre la última imagen | `latest` se mueve: no se sabe qué versión corre ni cuál restaurar |

Tres cosas hacen robusta la elegida:

1. **Las imágenes se identifican por el commit** (`sha-1234567`). Esa etiqueta no cambia nunca: lo que corre es exactamente lo que pasó el CI, y volver atrás es desplegar el commit anterior.
2. **Compose solo recrea lo que cambia.** En el primer despliegue, PostgreSQL y Redis siguieron en marcha (`Running`) y se recrearon los cuatro contenedores de la aplicación. Al desplegar la misma versión otra vez, no se recreó ninguno: el despliegue es idempotente ([`03`](evidencias/hito4/03-cd-despliegue.txt) y [`05`](evidencias/hito4/05-cd-reconciliado.txt)).
3. **Vuelta atrás automática.** Si la versión nueva no está sana en tres minutos, [`deploy.sh`](../infra/scripts/deploy.sh) restaura el `compose.yaml` y la etiqueta anteriores, arranca la versión previa y falla, para que el pipeline termine en rojo con el sistema todavía sirviendo.

**Limitación.** Con una instancia y una réplica por servicio, cada servicio deja de responder unos segundos mientras se recrea su contenedor, y el gateway contesta `502` en ese intervalo. La caída es corta y afecta a un servicio cada vez, pero no es cero.

## Auditoría del patrón *Reconciler* en el pipeline

Antes de desplegar, un trabajo ejecuta `terraform plan -detailed-exitcode`, que compara el código con lo que hay realmente en AWS y responde con un código de salida: `0` (nada que cambiar), `1` (error) o `2` (diferencias). Con un `2`, el despliegue se detiene y el resumen de la ejecución muestra qué cambiaría.

| Decisión | Elección | Motivo |
|---|---|---|
| Qué hacer ante la deriva | **Detener**, no reconciliar | Reconciliar de forma automática exige un rol con permisos de escritura sobre la infraestructura, y obliga a confiar en que un cambio manual no era intencionado. Se prefiere que una persona lo revise y ejecute `terraform apply` |
| `user_data` de la instancia | Terraform lo ignora tras el primer arranque (`ignore_changes`) | Lleva el `compose.yaml` y la etiqueta de la imagen, que cambian con cada versión. Si se auditara, cada release parecería una deriva |
| Contraseña en el plan | Se lee del secreto `DB_PASSWORD`, que debe ser la misma que usó `terraform apply` | Si no, Terraform vería un cambio en el parámetro de Parameter Store |

### Resultado del experimento

Se borró a mano la regla del puerto 80 del grupo de seguridad y se lanzó el CD:

| Paso | Resultado |
|---|---|
| Deriva inducida | El gateway deja de responder desde fuera (`HTTP 000`) |
| `audit` | Falla: `Plan: 1 to add` y *AWS resource not found during refresh*. `deploy` no se ejecuta ([`04`](evidencias/hito4/04-cd-deriva.txt)) |
| `terraform apply` | Recrea la regla |
| CD de nuevo | `audit` da `No changes` y `deploy` termina bien ([`05`](evidencias/hito4/05-cd-reconciliado.txt)) |

Es el mismo patrón del experimento del Hito 3 ([`evidencias/hito3/`](evidencias/hito3/README.md)), pero ahora lo ejecuta el pipeline en cada despliegue y, en lugar de corregir, detiene.

Una consecuencia que conviene conocer: una auditoría que falla no distingue entre un cambio manual y un cambio en `infra/` que aún no se ha aplicado. Los dos se resuelven igual, con `terraform apply` y volviendo a lanzar el workflow.

## IAM y secretos

**Decisión: GitHub Actions se autentica con OIDC, sin claves de AWS guardadas.**

| Alternativa | Por qué se descartó |
|---|---|
| Un usuario de IAM con clave de acceso en GitHub Secrets | Es lo que sugiere el enunciado, pero es una credencial de larga duración: si se filtra, sirve hasta que alguien la rota. Con OIDC no hay nada que filtrar ni que rotar |
| **OIDC con un rol de IAM (elegida)** | Por cada ejecución GitHub firma un token, y AWS lo cambia por credenciales que caducan a la hora. La SCP de la cuenta permitió crear el proveedor |

El rol `verifactu-trace-github-actions` es de **solo lectura** sobre la infraestructura, y puede ejecutar un único comando en la instancia del proyecto. Lo asume únicamente el workflow de la rama `main` de este repositorio. Su política completa está en [`evidencias/hito4/02-rol-github-actions.txt`](evidencias/hito4/02-rol-github-actions.txt), y la tabla de cada permiso y su motivo, en [`cd.md`](cd.md#permisos-del-rol-de-github-actions).

En GitHub solo hay dos secretos y una variable, y ninguno es una clave de AWS: `AWS_ROLE_ARN` (la dirección del rol), `DB_PASSWORD` y la variable `CD_ENABLED`. No existen llaves SSH, porque no se usa SSH. El inventario completo de dónde vive cada secreto está en [`seguridad.md`](seguridad.md#dónde-vive-cada-secreto), y la búsqueda de secretos en los logs, en [`06`](evidencias/hito4/06-sin-secretos-en-logs.txt): 0 apariciones en claro en tres logs completos.

## Región de la UE y RGPD

Toda la infraestructura y todos los datos están en `eu-north-1` (Estocolmo, Suecia). Las facturas contienen el nombre y el NIF de los clientes, que son datos personales, así que el RGPD se aplica, y ningún dato sale de la UE.

La región no se puede cambiar sin darse cuenta: `aws_region` solo acepta una lista cerrada de seis regiones de la UE, el CI comprueba además la región del *backend* de S3, y el plan del CD la audita. Los datos de cada recurso, el reparto de roles del RGPD y la limitación del derecho de supresión frente a la cadena de hashes están en [`seguridad.md`](seguridad.md#región-y-rgpd). La demostración, con la región y el cifrado de cada recurso, está en [`01-region-ue.txt`](evidencias/hito4/01-region-ue.txt).

## Interfaz web

La interfaz web no está en el enunciado del hito: es la historia de usuario #76, que quedó pendiente de que existiera el gateway. Una vez hecho, se añadió como un contenedor más, `web-ui` (nginx con ficheros estáticos), que el gateway publica bajo `/ui/`. El navegador habla con un único origen, así que no hace falta CORS, y la página usa solo la API que ya existía.

Entra en el despliegue sin cambiar el pipeline: el `compose.yaml` que envía el CD incluye ahora `web-ui`, y `docker.yml` publica su imagen junto a las demás. Sus decisiones, sus vistas y cómo se prueba están en [`web-ui.md`](web-ui.md).

## Qué salió mal

Poner en marcha el pipeline tuvo siete incidencias, todas útiles. Están en el historial de [Actions](https://github.com/pablomatgom/verifactu-trace/actions/workflows/cd.yml), y el índice de las evidencias las relaciona con cada ejecución.

| Qué pasó | Causa | Qué se hizo |
|---|---|---|
| El CD se saltó todos los trabajos | `CD_ENABLED` aún no existía | Es el comportamiento previsto: sin la variable, no hace nada |
| AWS rechazó el token (`Not authorized to perform sts:AssumeRoleWithWebIdentity`) | El repositorio usa *claims* inmutables: el `sub` del token lleva los identificadores numéricos del propietario y del repositorio, y la política de confianza esperaba el nombre | Se confía en el `sub` inmutable, que además no se puede suplantar registrando un nombre antiguo tras un cambio de nombre |
| La auditoría paró el despliegue (`1 to change`) | El rol ya estaba corregido en AWS pero no en `main` | Es una deriva real, detectada por el pipeline. Se resolvió fusionando el código |
| *Web identity token could not be validated* | La infraestructura estaba destruida y `CD_ENABLED` seguía en `true`: no había proveedor OIDC | Hay que poner `CD_ENABLED` en `false` antes de `terraform destroy` |
| Error de sintaxis en el paso `Update the instance` | Comillas simples dentro de un programa de `jq` entre comillas simples | Se escaparon. Desde entonces, cada bloque `run` del workflow se comprueba con `bash -n` |
| La variable de región aceptaba Londres y Zúrich | La validación comprobaba el prefijo `eu-`, y esas dos regiones lo llevan sin estar en la UE | Lista cerrada de seis regiones, y comprobación en el CI de la región del *backend* |
| Fallo del job `Docker` en `main` | GHCR devolvió `503` al descargar la imagen de hadolint | Fallo ajeno al código. Se volvió a lanzar el job y las imágenes se publicaron |

## Entregables del hito y dónde se cumplen

### Workflow de Despliegue Continuo (`cd.yml`)

| Requisito | Dónde se cumple |
|---|---|
| Activación automática tras el éxito del CI en la rama principal | [`cd.yml`](../.github/workflows/cd.yml): `workflow_run` del workflow `CI`, filtrado a `main`, a push y a conclusión correcta (ver [`cd.md`](cd.md#cuándo-se-ejecuta)) |
| Despliegue automatizado de las imágenes desde GHCR hacia la nube | Trabajo `deploy`: envía a la instancia, por Systems Manager, el `compose.yaml` y [`deploy.sh`](../infra/scripts/deploy.sh), y la instancia descarga las imágenes `sha-<commit>` de GHCR. Evidencia: [`03-cd-despliegue.txt`](evidencias/hito4/03-cd-despliegue.txt) |
| Estrategia que minimice la caída del servicio | *Rolling update* con imágenes inmutables y vuelta atrás automática (ver [Estrategia de actualización](#estrategia-de-actualización)) |

### Paso de auditoría del *Reconciler* en CI/CD

| Requisito | Dónde se cumple |
|---|---|
| Un trabajo previo con `terraform plan -detailed-exitcode` | Trabajo `audit` de `cd.yml`, del que depende `deploy`. Detiene el despliegue ante un código de salida distinto de 0 |
| Detección de la deriva | Experimento con la regla del puerto 80 borrada a mano: [`04-cd-deriva.txt`](evidencias/hito4/04-cd-deriva.txt), con las capturas `07` y `08` de las evidencias |
| Reconciliación | `terraform apply` y nuevo despliegue correcto: [`05-cd-reconciliado.txt`](evidencias/hito4/05-cd-reconciliado.txt), con la captura `09` |

### Configuración de seguridad y secretos

| Requisito | Dónde se cumple |
|---|---|
| Claves, llaves SSH y credenciales solo en GitHub Secrets | No hay claves de AWS (OIDC) ni llaves SSH (Session Manager). Los dos secretos (`AWS_ROLE_ARN` y `DB_PASSWORD`) viven en GitHub Secrets, y la contraseña, además, en Parameter Store. Ver [`seguridad.md`](seguridad.md#dónde-vive-cada-secreto) |
| Mínimo privilegio en la política IAM del rol de GitHub Actions | Módulo [`infra/modules/cicd`](../infra/modules/cicd/main.tf): solo lectura más un comando en la instancia del proyecto, asumible solo desde `main`. Evidencia: [`02-rol-github-actions.txt`](evidencias/hito4/02-rol-github-actions.txt) |
| Ningún secreto en logs ni en el repositorio | [`06-sin-secretos-en-logs.txt`](evidencias/hito4/06-sin-secretos-en-logs.txt) y la búsqueda en el repositorio y su historial ([`seguridad.md`](seguridad.md#cómo-se-comprueba-que-no-hay-secretos-filtrados)) |

### Gobernanza y cumplimiento normativo (RGPD)

| Requisito | Dónde se cumple |
|---|---|
| Región de la Unión Europea seleccionada explícitamente | `eu-north-1` en [`infra/variables.tf`](../infra/variables.tf), con una lista cerrada de regiones de la UE, y en el `backend` de [`providers.tf`](../infra/providers.tf) |
| Demostración de que infraestructura y datos residen bajo el RGPD | [`01-region-ue.txt`](evidencias/hito4/01-region-ue.txt): instancia, discos, bucket y parámetro en `eu-north-1`, y discos cifrados. Análisis en [`seguridad.md`](seguridad.md#región-y-rgpd) |

## Versión

El estado entregado del hito es la versión **`v0.4.0`**, un tag anotado sobre `main`. Al subirlo, `docker.yml` publica en GHCR las imágenes `ghcr.io/pablomatgom/verifactu-trace/<servicio>:0.4.0` (y `sha-<commit>`) de las cinco: `document-service`, `traceability-service`, `submission-service`, `api-gateway` y `web-ui`.

A diferencia de la `0.3.0`, que no cambiaba la aplicación, la `0.4.0` sí lo hace: añade el gateway, quita los puertos de los servicios, y suma la interfaz web. El código de los tres servicios no cambia.

Las evidencias del CD ([`evidencias/hito4/`](evidencias/hito4/README.md)) se tomaron con el commit `4845818`, anterior a la interfaz web. Desde entonces ni `cd.yml` ni el código de Terraform han cambiado; solo el `compose.yaml` que despliega el CD (añade `web-ui`), el gateway (añade la ruta `/ui/`) y el CI (comprueba esa ruta y prueba la página). El tag fija lo entregado, y el trabajo posterior en `main` no lo modifica.

## Mejoras posibles

| Mejora | Qué resuelve | Por qué no se hizo |
|---|---|---|
| **Dos instancias detrás de un balanceador** | Actualizar sin ninguna interrupción, y sobrevivir a la caída de una instancia | Duplica el coste y obliga a sacar PostgreSQL del contenedor (ver [`hito3.md`](hito3.md#mejoras-posibles)) |
| **HTTPS con dominio** (Route 53 y Certificate Manager) | Hoy el tráfico del cliente va en HTTP | Necesita un dominio y un balanceador que termine TLS |
| **Autenticación de usuarios** (`X-API-Key` en el gateway) | Hoy cualquiera con la dirección puede usar la API | Fuera del alcance del hito |
| **Reconciliar desde el pipeline**, con un segundo rol de escritura y aprobación manual (un *environment* de GitHub) | Corregir una deriva sin salir del pipeline | Un rol con permisos de escritura aumenta lo que se puede perder si se filtra. Se prefiere la revisión de una persona |
| **CloudTrail** | Saber quién cambió qué en AWS, para distinguir una deriva de un cambio legítimo | Coste y alcance |
| **Parches automáticos del sistema** | Hoy una vulnerabilidad del sistema sigue hasta reemplazar la instancia | Se resolvería con `dnf-automatic` o reemplazando la instancia cada cierto tiempo |
