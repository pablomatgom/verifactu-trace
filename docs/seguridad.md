# Seguridad y cumplimiento del RGPD

Este documento recoge qué controles de seguridad tiene `verifactu-trace`, quién es responsable de cada uno según el modelo de responsabilidad compartida, dónde vive cada credencial, y por qué la infraestructura y los datos están bajo la jurisdicción del RGPD.

## Modelo de responsabilidad compartida

AWS asegura **la nube** (los centros de datos, el hardware, el hipervisor y la red global); el cliente asegura **lo que pone en ella**. Cuánto le toca a cada parte depende del servicio. `verifactu-trace` usa **EC2**, que es IaaS: AWS entrega una máquina virtual y todo lo que hay por encima es del proyecto. Por eso la columna de la derecha es larga.

| Capa | Responsable | Qué se hace en el proyecto |
|---|---|---|
| Edificios, hardware, hipervisor, red global | **AWS** | Nada. Lo único que se decide es la región |
| Red (VPC, grupos de seguridad) | Proyecto | El grupo de seguridad abre solo el puerto 80, el del gateway. Los servicios, PostgreSQL y Redis no tienen puerto publicado, y la red de datos de Compose es interna |
| Acceso administrativo | Proyecto | No hay SSH ni llaves: el terminal se abre con Session Manager, que se autoriza con IAM y no abre ningún puerto |
| Identidades y permisos (IAM) | Proyecto | Un rol para la instancia (leer una contraseña) y otro para GitHub Actions (leer la infraestructura y ejecutar un comando). Ver [Permisos mínimos](#permisos-mínimos-de-iam) |
| Sistema operativo de la instancia | Proyecto | Amazon Linux 2023, con IMDSv2 obligatorio (una petición al servicio de metadatos necesita un token, lo que impide robar credenciales mediante una petición forzada desde el servidor). **No se aplican parches automáticamente**: ver [Limitaciones](#limitaciones) |
| Contenedores e imágenes | Proyecto | Los servicios y el gateway no se ejecutan como root (UID fijo), las imágenes base están fijadas por versión, y `hadolint` y SonarCloud analizan los Dockerfiles |
| Cadena de suministro del CI | Proyecto | Las acciones de terceros (Docker, HashiCorp, AWS y hadolint) se fijan por el *hash* del commit, no por una etiqueta que se pueda mover. Las oficiales de `actions/` van por etiqueta de versión |
| Aplicación | Proyecto | Validación de las entradas y tamaño máximo de petición en el gateway. La autenticación de usuarios queda fuera del alcance (ver [Limitaciones](#limitaciones)) |
| Datos en reposo | Proyecto, con el cifrado de AWS | El disco de datos y el del sistema están cifrados (EBS), y el bucket del estado de Terraform, también, con el acceso público bloqueado |
| Datos en tránsito | Proyecto | El tráfico entre contenedores no sale de la instancia. Del cliente al gateway va en HTTP: ver [Limitaciones](#limitaciones) |

## Dónde vive cada secreto

El principio es que un secreto se guarda en un único sitio por uso, nunca en el repositorio, y que el código solo lo referencia.

| Secreto | Dónde vive | Quién lo lee |
|---|---|---|
| Contraseña de la base de datos | Variable de entorno `TF_VAR_db_password` en la máquina del desarrollador, **secreto `DB_PASSWORD` de GitHub** para el pipeline, y un parámetro `SecureString` de Parameter Store en AWS | Terraform, el pipeline (solo para que el plan coincida) y la instancia, que la lee al arrancar y la deja en un `.env` con permisos `600` |
| Credenciales de AWS del pipeline | **No existen.** El pipeline usa OIDC: GitHub firma un token por ejecución y AWS lo cambia por credenciales que caducan a la hora | Solo el workflow `cd.yml` de la rama `main` |
| Identificador del rol del pipeline | **Secreto `AWS_ROLE_ARN` de GitHub** | `cd.yml`. No es una clave, pero no se escribe en el código |
| Clave de acceso del usuario `terraform-verifactu` | `~/.aws/credentials`, solo en la máquina del desarrollador | Terraform y la AWS CLI en local. Se desactiva al terminar cada sesión de trabajo |
| Llaves SSH | **No existen**, porque no se usa SSH | Nadie |
| Credenciales del `.env` local | `.env`, excluido de Git. El repositorio solo tiene `.env.example`, con valores de ejemplo | Docker Compose en local |

Una advertencia que merece la pena conocer: el estado de Terraform **guarda en claro** los valores marcados como sensibles, incluida la contraseña de la base de datos. `sensitive = true` solo los oculta de la salida por pantalla. Por eso el estado vive en un bucket privado y cifrado, y el rol del pipeline solo puede leerlo.

### Cómo se comprueba que no hay secretos filtrados

| Dónde | Comprobación | Resultado |
|---|---|---|
| Repositorio | Búsqueda en los ficheros rastreados de claves de AWS (`AKIA…`, `ASIA…`), llaves privadas y *tokens* de GitHub | Sin coincidencias |
| Historial de Git | Búsqueda de `AKIA` y de ficheros `.env`, `.tfvars`, `.tfstate` o `.pem` añadidos en algún commit | Sin coincidencias |
| Ficheros ignorados | `.gitignore` excluye `.env`, `*.tfvars`, `*.tfstate*` y `.terraform/` | Solo `terraform.tfvars.example` y `.env.example` están en el repositorio, sin valores reales |
| Logs del pipeline | GitHub sustituye por `***` el valor de cualquier secreto que aparezca. La contraseña, además, no se imprime: `terraform plan` la muestra como `(sensitive value)` | Se revisa en cada ejecución del CD (ver [Evidencias](#evidencias)) |
| GitHub | *Secret scanning* y *push protection*, que bloquean un `push` que contenga una credencial conocida | Se activan en *Settings → Code security* |

## Permisos mínimos de IAM

El rol `verifactu-trace-github-actions` (módulo [`infra/modules/cicd`](../infra/modules/cicd/main.tf)) es de **solo lectura** sobre la infraestructura, con una única excepción: puede ejecutar un comando en la instancia del proyecto. La tabla completa de permisos y por qué cada uno es necesario está en [`cd.md`](cd.md#permisos-del-rol-de-github-actions). Lo esencial:

- **Quién puede asumirlo:** solo un workflow de `pablomatgom/verifactu-trace` que se ejecute en la rama `main`. Un pull request, otra rama o un fork reciben un token con otra identidad y AWS lo rechaza.
- **Qué no puede hacer:** crear, modificar ni borrar recursos, ni escribir el estado de Terraform (solo el fichero de bloqueo), ni ejecutar comandos en otras instancias.
- **El rol de la instancia** solo puede leer su propia contraseña y abrir sesiones de Session Manager.

Por eso la auditoría **no reconcilia sola** una deriva: hacerlo exigiría un rol con permisos de escritura. Se detiene y se pide a una persona que lo revise.

## Región y RGPD

### Dónde está todo

Toda la infraestructura está en **`eu-north-1` (Estocolmo, Suecia)**, un Estado miembro de la Unión Europea.

| Dato o recurso | Dónde está | Región |
|---|---|---|
| Facturas, albaranes, pedidos y datos de los clientes | Disco EBS cifrado, con la base de datos PostgreSQL | `eu-north-1` |
| Eventos de Redis | Volumen de Docker en el disco del sistema, cifrado | `eu-north-1` |
| Contraseña de la base de datos | Parameter Store | `eu-north-1` |
| Logs de los contenedores | CloudWatch Logs, grupo `/verifactu-trace/containers`, 7 días | `eu-north-1` |
| Estado de Terraform | Bucket de S3 cifrado | `eu-north-1` |
| Imágenes de los contenedores | GitHub Container Registry | No contienen datos personales |
| Código y logs del CI | GitHub | No contienen datos personales: el CI usa datos de prueba |
| Logs de los contenedores | Instancia (`docker logs`) | No incluyen la IP del cliente, la query string, las cabeceras ni el cuerpo de las peticiones, y el CI lo comprueba (ver [`observabilidad.md`](observabilidad.md)) |

Ningún dato personal sale de la región. IAM es un servicio global de AWS, pero solo guarda identidades y permisos, nunca datos de facturas.

### Cómo se impide salir de la UE

La región no es una opción que se pueda cambiar sin darse cuenta; tiene cuatro barreras:

1. **Variable con lista cerrada.** `aws_region` solo acepta las seis regiones de la UE (`eu-central-1`, `eu-west-1`, `eu-west-3`, `eu-north-1`, `eu-south-1` y `eu-south-2`). No se usa el prefijo `eu-`, porque Londres (`eu-west-2`) y Zúrich (`eu-central-2`) también lo llevan y no están en la UE. Probar con cualquiera de ellas hace fallar `terraform plan`.
2. **Región del estado.** El *backend* de S3 no admite variables, así que su región está escrita en [`providers.tf`](../infra/providers.tf) y el CI comprueba que es una de la UE.
3. **Auditoría en el CD.** El plan se hace con la misma variable, así que un cambio de región aparecería como una diferencia y detendría el despliegue.
4. **Política de la organización.** La cuenta de AWS tiene una SCP que rechazó crear un recurso en `eu-west-1`, mientras que en `eu-north-1` funcionó. Es una barrera más, ajena al proyecto.

### Qué exige el RGPD aquí

Las facturas llevan el nombre y el NIF del cliente, que son **datos personales** cuando el cliente es una persona física, así que el RGPD se aplica.

| Aspecto | Cómo se cumple o qué se asume |
|---|---|
| Roles | El emisor de las facturas es el **responsable** del tratamiento; `verifactu-trace` sería el **encargado**, y AWS un **subencargado**. AWS incorpora a sus condiciones de servicio un acuerdo de tratamiento de datos |
| Transferencias internacionales | No hay: los datos permanecen en la UE |
| Minimización | Solo se guarda lo que exige una factura: nombre, NIF e importes |
| Seguridad del tratamiento (art. 32) | Cifrado en reposo, control de acceso con permisos mínimos, red cerrada salvo un puerto y acceso administrativo sin puertos abiertos |
| Conservación y supresión | La normativa fiscal y mercantil obliga a conservar las facturas durante años, lo que limita el derecho de supresión. Además, la cadena de hashes es de solo añadir: borrar un registro rompería su verificación |

## Evidencias

Con la infraestructura creada, estos comandos muestran que cada recurso está en la UE. Su salida se guarda en `docs/evidencias/hito4/`:

```powershell
$env:AWS_PROFILE = "verifactu"
terraform -chdir=infra output region
aws ec2 describe-instances --region eu-north-1 --filters Name=tag:Project,Values=verifactu-trace --query "Reservations[].Instances[].[InstanceId,Placement.AvailabilityZone]" --output text
aws ec2 describe-volumes --region eu-north-1 --filters Name=tag:Project,Values=verifactu-trace --query "Volumes[].[VolumeId,AvailabilityZone,Encrypted]" --output text
aws s3api get-bucket-location --bucket verifactu-trace-tfstate-<id de cuenta>
aws ssm describe-parameters --region eu-north-1 --query "Parameters[].[Name,Type]" --output text
```

Las zonas de disponibilidad que devuelve son `eu-north-1a` o similares, y el bucket devuelve `eu-north-1` como su `LocationConstraint`.

## Limitaciones

| Limitación | Efecto | Mejora posible |
|---|---|---|
| El tráfico del cliente al gateway va en HTTP | Lo que se envía puede leerse en el camino. No hay dominio ni certificado | Dominio en Route 53 y certificado de Certificate Manager, con HTTPS en un balanceador |
| No hay autenticación de usuarios | Cualquiera que conozca la dirección puede usar la API | Clave de API (`X-API-Key`) en el gateway |
| El sistema operativo no se parchea solo | Una vulnerabilidad del sistema sigue ahí hasta reemplazar la instancia | `dnf-automatic`, o reemplazar la instancia cada cierto tiempo con `terraform apply -replace=module.compute.aws_instance.app` |
| La instancia tiene IP pública | Es lo que permite descargar las imágenes sin un NAT, y que se pueda llegar al gateway | Balanceador de carga en la subred pública y la instancia en la privada |
| El usuario local `terraform-verifactu` tiene una clave de larga duración | Si se filtrara, daría acceso a la cuenta | Usar `aws sso login` con credenciales temporales, o desactivar la clave tras cada sesión |
| No hay registro de auditoría de las llamadas a la API de AWS | No se puede saber quién cambió qué | Activar CloudTrail |
