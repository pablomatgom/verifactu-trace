# Evidencias del Hito 4

Pruebas del despliegue continuo, de la auditoría del patrón *Reconciler* en el pipeline y de los controles de seguridad y de región, descritos en [`docs/cd.md`](../../cd.md) y [`docs/seguridad.md`](../../seguridad.md). Hay dos tipos: la **salida de los comandos y de los logs**, guardada como texto, y las **capturas de la consola de AWS y de GitHub Actions**.

Todas son del mismo ciclo: un `terraform apply`, un despliegue automático, una deriva inducida a mano, su detección por el pipeline, su corrección y un segundo despliegue, con el sistema de [`despliegue.md`](../../despliegue.md).

| Entregable | Evidencia | Qué demuestra |
|---|---|---|
| Región de la UE | `01-region-ue.txt` | La instancia, los discos, el bucket del estado y el parámetro de contraseña están en `eu-north-1` (Estocolmo), y los discos están cifrados. El grupo de seguridad solo abre el puerto 80 |
| Mínimo privilegio | `02-rol-github-actions.txt` | Quién puede asumir el rol de GitHub Actions (solo el workflow de la rama `main` del repositorio, por OIDC) y la política completa, que es de lectura salvo ejecutar un comando en la instancia del proyecto |
| Despliegue continuo | `03-cd-despliegue.txt` | Tras un merge a `main`, el CD espera las imágenes, la auditoría da `No changes`, los contenedores se recrean con la imagen `sha-4845818` y PostgreSQL y Redis siguen en marcha. La prueba de humo responde por el puerto 80 |
| Auditoría del *Reconciler* | `04-cd-deriva.txt` | Con la regla del puerto 80 borrada a mano, `audit` falla con `1 to add` y *AWS resource not found during refresh*, y `deploy` no se ejecuta |
| Auditoría del *Reconciler* | `07a-consola-sg-con-regla.pdf` | El grupo de seguridad `verifactu-trace-compute` antes del cambio, con su única regla de entrada: HTTP, puerto 80 |
| Auditoría del *Reconciler* | `07b-consola-sg-sin-regla.pdf` | El mismo grupo tras borrar la regla a mano: 0 reglas de entrada, y AWS confirma la modificación |
| Auditoría del *Reconciler* | `08-actions-cd-deriva.pdf` | La ejecución del CD detenida por la deriva, en GitHub Actions |
| Reconciliación | `05-cd-reconciliado.txt` | Tras `terraform apply`, la auditoría vuelve a dar `No changes` y el CD despliega. Como la versión no cambia, ningún contenedor se recrea: el despliegue es idempotente |
| Reconciliación | `09-actions-cd-reconciliado.pdf` | La ejecución del CD completada, con los tres trabajos en verde |
| Secretos | `06-sin-secretos-en-logs.txt` | En los logs completos de tres ejecuciones, la contraseña, las claves temporales de AWS y el ARN del rol aparecen 0 veces en claro: GitHub los sustituye por `***` |

Las capturas `07a` y `07b` son de una repetición del cambio manual sobre una infraestructura creada de nuevo, así que el identificador del grupo de seguridad (`sg-0cdbd35465029aff6`) no es el del plan de `04` y `08` (`sg-02b6c54597d24d43f`). El cambio es el mismo: borrar la regla del puerto 80.

## Ejecuciones del CD

El historial completo del workflow, con sus fallos, está en [Actions](https://github.com/pablomatgom/verifactu-trace/actions/workflows/cd.yml). Las ejecuciones que cuentan la puesta en marcha son:

| Ejecución | Resultado | Qué pasó |
|---|---|---|
| [48591686770](https://github.com/pablomatgom/verifactu-trace/actions/runs/48591686770) | Omitida | `CD_ENABLED` aún no existía: el CD no hace nada si no está activado |
| [48598571074](https://github.com/pablomatgom/verifactu-trace/actions/runs/48598571074) | Falló en `audit` | El rol ya tenía en AWS la condición corregida y `main` todavía no: la auditoría detectó esa diferencia (`1 to change`) y detuvo el despliegue. Es una deriva real, no inducida |
| [49324812774](https://github.com/pablomatgom/verifactu-trace/actions/runs/49324812774) | Falló en `audit` | La infraestructura estaba destruida y `CD_ENABLED` seguía activada: no había proveedor OIDC al que validar el token |
| [49326014767](https://github.com/pablomatgom/verifactu-trace/actions/runs/49326014767) | Falló en `deploy` | Error de comillas en el comando de Systems Manager. La auditoría ya pasaba. Corregido en la PR #107 |
| [49327679729](https://github.com/pablomatgom/verifactu-trace/actions/runs/49327679729) | Correcta | Primer despliegue automático (`03-cd-despliegue.txt`) |
| [49329526573](https://github.com/pablomatgom/verifactu-trace/actions/runs/49329526573) | Falló en `audit` | Deriva inducida: el pipeline no despliega (`04-cd-deriva.txt`) |
| [49330291711](https://github.com/pablomatgom/verifactu-trace/actions/runs/49330291711) | Correcta | Tras reconciliar con `terraform apply` (`05-cd-reconciliado.txt`) |

## Cómo se han obtenido

- **Salida de comandos y logs.** Los ficheros `.txt` los genera un script de solo lectura: ejecuta los comandos de `aws` y `terraform` de cada fichero y filtra los logs de las ejecuciones con `gh run view --log`, quedándose con las líneas que cuentan lo ocurrido (resultado de cada trabajo, resultado del plan, imágenes, contenedores y prueba de humo). Están en UTF-8, y cada uno indica la ejecución de la que sale.
- **Capturas.** Se guardan en la consola de AWS (región `eu-north-1`) y en la página de la ejecución en GitHub Actions, como PDF (imprimir y guardar como PDF), igual que las de los Hitos 2 y 3.
- **Qué se cambia a mano.** Se borra la regla de entrada del puerto 80 del grupo de seguridad `verifactu-trace-compute`. Se elige porque su efecto se ve desde fuera: el sistema deja de responder, y vuelve a hacerlo cuando Terraform la restaura.
- **Los secretos.** Se cuentan las apariciones en el log completo de la contraseña de la base de datos, de claves con el formato `AKIA…` o `ASIA…`, y del ARN del rol. La contraseña usada es de pruebas y la infraestructura se destruye al terminar.
