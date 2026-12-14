# Despliegue continuo

El workflow [`cd.yml`](../.github/workflows/cd.yml) despliega en AWS la versión que acaba de pasar el CI, sin intervención manual, y antes de tocar nada comprueba que la infraestructura sigue siendo la que describe el código. El CI (ver [`ci.md`](ci.md)) dice que el código está bien; el CD lo lleva a la nube.

## Flujo

```mermaid
flowchart LR
    merge["Merge a main"] --> ci["CI<br/>lint, tests, integración"]
    ci -- "éxito" --> cd{{"CD"}}
    merge --> docker["Docker<br/>imágenes sha-1234567"]

    cd --> images["images<br/>espera las imágenes<br/>del commit"]
    cd --> audit["audit<br/>terraform plan<br/>-detailed-exitcode"]
    docker -.-> images

    audit -- "exit 2: deriva" --> stop["Se detiene el despliegue"]
    images --> deploy["deploy<br/>Systems Manager"]
    audit -- "exit 0" --> deploy
    deploy --> smoke["Prueba de humo<br/>por el puerto 80"]
```

| Trabajo | Qué hace | Si falla |
|---|---|---|
| `images` | Espera a que el workflow `Docker` del mismo commit haya publicado las imágenes en GHCR | No hay nada que desplegar: el trabajo falla |
| `audit` | Ejecuta `terraform plan -detailed-exitcode` y deja el resultado en el resumen de la ejecución | Con diferencias (código de salida 2) o con un error, el despliegue se detiene |
| `deploy` | Envía a la instancia, por Systems Manager, el `compose.yaml` del commit y el script [`deploy.sh`](../infra/scripts/deploy.sh), y espera su resultado. Después comprueba la salud del gateway y de los tres servicios desde fuera | El trabajo falla, y en la instancia sigue la versión anterior |

`images` y `audit` se ejecutan a la vez, y `deploy` espera a los dos.

### Cuándo se ejecuta

- Al terminar con éxito el workflow `CI` tras un push a `main`, es decir, tras cada merge. Un pull request nunca despliega.
- A mano, desde *Actions → CD → Run workflow*, sobre `main`. Sirve para volver a desplegar tras reconciliar una deriva.
- **Solo si la variable del repositorio `CD_ENABLED` vale `true`.** La infraestructura se destruye entre sesiones para no gastar crédito, y sin ella la auditoría fallaría en cada merge. Con la variable en cualquier otro valor, el workflow se salta sus trabajos.

Solo despliega si el commit que pasó el CI sigue siendo la punta de `main`. Si entretanto se fusionó otro, esa ejecución se salta y despliega el siguiente, que tiene su propio CI. Así el código que se descarga es el de `github.sha` y no un dato de la ejecución que lo activó, lo que evita ejecutar código de un fork.

Dos ejecuciones no se solapan: se ponen en cola (`concurrency`) y una nueva no cancela la que está desplegando.

## Auditoría del patrón *Reconciler*

`terraform plan -detailed-exitcode` compara el código con lo que hay en AWS (consultando la API, no solo el estado guardado) y responde con un código de salida:

| Código | Significado | Qué hace el pipeline |
|---|---|---|
| `0` | La infraestructura coincide con el código | Continúa con el despliegue |
| `1` | Error (credenciales, red, configuración) | Falla |
| `2` | Hay diferencias | Se detiene y muestra en el resumen qué cambiaría |

Se detiene en lugar de reconciliar solo, porque el rol del pipeline es de **solo lectura** sobre la infraestructura (ver [Permisos](#permisos-del-rol-de-github-actions)). Un `terraform apply` automático exigiría permisos para crear y borrar recursos, y obligaría a confiar en que un cambio hecho a mano no era intencionado. Se prefiere que una persona lo revise.

Un código `2` tiene dos causas, y el resumen de la ejecución ayuda a distinguirlas:

- **Deriva:** alguien cambió la infraestructura a mano, por ejemplo borrando una regla del grupo de seguridad. Se arregla con `terraform apply` desde la máquina del desarrollador, que devuelve AWS al estado del código.
- **Cambio sin aplicar:** el código de `infra/` cambió y aún no se ha aplicado. Se aplica igual y se vuelve a lanzar el workflow.

El plan necesita la contraseña de la base de datos (variable `db_password`). Se lee del secreto `DB_PASSWORD`, que debe ser **la misma** con la que se hizo el `apply`; si no, Terraform vería un cambio en el parámetro de Parameter Store.

## Estrategia de actualización

La versión se despliega con un *rolling update* sobre la instancia, con imágenes inmutables:

1. Las imágenes se identifican por el commit (`sha-1234567`), no por `latest`. Esa etiqueta nunca cambia, así que lo que corre es exactamente lo que pasó el CI, y volver atrás es desplegar el commit anterior.
2. [`deploy.sh`](../infra/scripts/deploy.sh) escribe la nueva etiqueta en el `.env` de la instancia, descarga las imágenes y ejecuta `docker compose up -d --wait`. Compose recrea solo los contenedores cuya imagen o configuración cambió, de uno en uno, y espera a que cada uno esté sano antes de seguir. PostgreSQL y Redis no se reinician si no cambian.
3. Si la nueva versión no llega a estar sana en tres minutos, el script restaura el `compose.yaml` y la etiqueta anteriores, arranca la versión previa y falla. El pipeline termina en rojo y el sistema sigue sirviendo la versión que funcionaba.

| Alternativa | Por qué no |
|---|---|
| Reemplazar la instancia con Terraform | Es lo más inmutable, pero tarda unos cinco minutos con el sistema caído, y obligaría a dar al pipeline permisos de escritura sobre EC2 y el disco |
| Dos instancias detrás de un balanceador | Es la única forma de no cortar el servicio en absoluto, pero duplica el coste y necesita un Application Load Balancer. Queda como mejora posible |
| `docker compose up` sin más | Es lo que se hace, pero sin la etiqueta inmutable ni la vuelta atrás automática |

**Limitación.** Con una sola instancia y una sola réplica por servicio, cada servicio deja de responder unos segundos mientras se recrea su contenedor, y el gateway contesta `502` en ese intervalo. Es una caída corta y acotada a cada servicio, no a todo el sistema, pero no es cero. Para eliminarla haría falta más de una réplica.

Como el `compose.yaml` y la etiqueta de la imagen cambian con cada versión, el `user_data` de la instancia **no se audita**: Terraform lo ignora tras el primer arranque (`ignore_changes`). De otro modo, cada release se vería como una deriva. Terraform es el dueño de la infraestructura y el pipeline lo es de la versión de la aplicación.

## Autenticación en AWS

El workflow no guarda claves de AWS. Usa **OIDC**: en cada ejecución, GitHub firma un token con la identidad del workflow (repositorio, rama), y AWS lo cambia por credenciales temporales del rol `verifactu-trace-github-actions`, que caducan a la hora.

| Pieza | Dónde | Qué hace |
|---|---|---|
| Proveedor de identidad | `aws_iam_openid_connect_provider.github` | Hace que AWS confíe en los tokens de `token.actions.githubusercontent.com` |
| Condición de confianza | Política de confianza del rol | Solo acepta tokens de la rama `main` de este repositorio. Un pull request, otra rama u otro repositorio no pueden asumir el rol. El repositorio se identifica por los números de su propietario y de su repositorio (`repo:pablomatgom@94850300/verifactu-trace@1407520912`), no por el nombre: así no sirve si alguien registra el nombre antiguo tras un cambio de nombre. El prefijo se obtiene con `gh api repos/<propietario>/<repo>/actions/oidc/customization/sub` |
| Secreto `AWS_ROLE_ARN` | Secretos del repositorio | El identificador del rol. No es una clave, pero se guarda como secreto para no escribirlo en el código |
| Secreto `DB_PASSWORD` | Secretos del repositorio | La contraseña de la base de datos, solo para que el plan coincida |

El rol se define en el módulo [`infra/modules/cicd/`](../infra/modules/cicd/main.tf).

### Permisos del rol de GitHub Actions

El rol puede leer la infraestructura y ejecutar un único comando en la instancia. No puede crear, modificar ni borrar nada.

| Permiso | Recurso | Para qué |
|---|---|---|
| `s3:GetObject`, `s3:ListBucket` | El estado de Terraform | Leer el estado |
| `s3:PutObject`, `s3:DeleteObject` | Solo `terraform.tfstate.tflock` | Tomar y soltar el bloqueo durante el plan. No puede escribir el estado |
| `ec2:Describe*` | `*` (las lecturas de EC2 no admiten recurso) | Ver la red, el disco y la instancia |
| `iam:Get*` y `iam:List*` de lectura | Roles, perfiles y proveedor del proyecto | Comprobar que no han cambiado |
| `ssm:GetParameter` y `kms:Decrypt` | Parámetros `/verifactu-trace/*`, y solo a través de Parameter Store | Leer la contraseña para comparar el plan |
| `ssm:SendCommand` | Documento `AWS-RunShellScript`, e instancias con la etiqueta `Project=verifactu-trace` | Ejecutar el despliegue, y solo en la instancia del proyecto |
| `ssm:GetCommandInvocation` | `*` | Leer el resultado del comando |

## Puesta en marcha

Se hace una vez, con la infraestructura creada desde la máquina del desarrollador:

```powershell
cd infra
terraform apply        # crea también el proveedor OIDC y el rol
terraform output github_actions_role_arn
```

En GitHub (*Settings → Secrets and variables → Actions*):

| Tipo | Nombre | Valor |
|---|---|---|
| Secreto | `AWS_ROLE_ARN` | La salida de `github_actions_role_arn` |
| Secreto | `DB_PASSWORD` | El valor de `TF_VAR_db_password` con el que se hizo el `apply` |
| Variable | `CD_ENABLED` | `true`, mientras la infraestructura esté creada |

Antes de destruir la infraestructura, `CD_ENABLED` vuelve a `false`.

## Comprobar el pipeline

1. **Despliegue normal.** Un merge a `main` termina con los tres trabajos en verde, y el resumen de `deploy` muestra la versión `sha-…`. `terraform output api_url` da la dirección.
2. **Deriva.** Se borra a mano la regla del puerto 80 del grupo de seguridad `verifactu-trace-compute`, y se lanza el workflow a mano. `audit` falla con la regla que falta, y `deploy` no se ejecuta. Tras `terraform apply` y otro lanzamiento, el despliegue continúa.
