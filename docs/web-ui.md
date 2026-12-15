# Interfaz web

Una aplicación web para usar el sistema sin la API a mano: consultar y crear documentos, comprobar la integridad de la cadena de eventos y seguir los envíos a la AEAT. Es la historia de usuario #76. Su código está en [`services/web-ui/`](../services/web-ui/).

Se abre en `http://localhost:8080/ui/` con el sistema levantado (`make up`), y en la nube en `http://<ip>/ui/`. La raíz (`/`) redirige a ella.

## Qué permite

| Vista | Dirección | Qué hace |
|---|---|---|
| Panel | `#/` | Abre con lo que requiere atención: los envíos rechazados o fallidos, con su botón de reintento. Debajo, cuántos documentos y envíos hay de cada tipo y estado (cada cifra lleva al listado filtrado), las últimas facturas y el estado de los servicios |
| Documentos | `#/documentos` | Listado con filtros (tipo, estado, cliente o NIF, serie y fechas), paginación y exportación de la página a CSV. Los filtros están en la dirección, así que una búsqueda se puede guardar o compartir |
| Detalle | `#/documentos/<id>` | Datos, importes y líneas de un documento. Según su tipo ofrece las acciones que permite la API: crear el albarán de un pedido, facturar un albarán, rectificar una factura y anular un pedido o un albarán (con confirmación). En una factura añade la cadena documental, las discrepancias entre documentos, la verificación de los eventos y el envío a la AEAT |
| Nuevo | `#/nuevo/pedido`, `albaran`, `factura`, `rectificativa` | Un formulario por cada paso de la cadena. El pedido tiene líneas dinámicas con un total estimado; el albarán y la rectificativa piden cuánto se entrega o se devuelve de cada línea; la factura se emite desde un albarán |
| Envíos | `#/envios` | Todos los envíos a la AEAT, filtrables por estado, con paginación, reintento y actualización automática opcional |
| Búsqueda | Barra superior | Lleva al documento por su número (`F-2026-000001`) o por su identificador |

Cubre los criterios de la historia: ver la cadena documental de una factura, ver si su cadena de eventos es válida y dónde se rompe, y reintentar un envío fallido o rechazado y ver su nuevo estado. Los casos de uso CU-1 a CU-16 se pueden hacer desde la página.

## Cómo funciona

```mermaid
flowchart LR
    browser["Navegador"] -- "/ui/" --> gw["api-gateway"]
    browser -- "/api/v1/..." --> gw
    gw -- "/ui/ → /" --> web["web-ui<br/>nginx con la página"]
    gw --> docs["document-service"]
    gw --> trace["traceability-service"]
    gw --> sub["submission-service"]
```

- **Un contenedor aparte, detrás del gateway.** `web-ui` es un nginx sin privilegios que solo sirve ficheros estáticos. El gateway publica la página bajo `/ui/` y la API bajo `/api/v1/`, así que el navegador habla con un único origen y **no hace falta CORS**.
- **Sin dependencias ni compilación.** HTML, CSS y JavaScript en módulos del navegador. No hay `node_modules`, ni empaquetador, ni marco: los iconos son SVG propios.
- **Solo usa la API que ya existe.** No se ha cambiado ningún servicio.
- **Diseño sobrio.** Una barra superior en lugar de menú lateral (son cuatro destinos), secciones separadas por filetes y no por tarjetas, tablas solo con líneas horizontales y cifras en monoespaciada. El color de acento (coral) se reserva a lo que falla: un envío rechazado, una cadena rota o un servicio caído. Lo que va bien no se destaca. Las fuentes son las del sistema, así que no hay nada que descargar y la CSP no cambia.
- **Una página, varias vistas.** El estado está en la dirección (`#/documentos?type=INVOICE&page=2`): se puede volver atrás, guardar un enlace y recargar sin perder la vista.

| Fichero | Qué contiene |
|---|---|
| `public/index.html` | El armazón: barra superior con la navegación y el buscador, y el sitio de la vista |
| `public/app.js` | El enrutador, el tema y la búsqueda |
| `public/api.js` | Las llamadas a la API, una función por endpoint |
| `public/dom.js` | Construcción de la página: elementos, iconos, avisos, diálogos y paginación |
| `public/lib.js` | Las funciones puras: rutas, formularios, formatos, CSV y reglas de qué se puede hacer con cada documento. Sin DOM ni red, para poder probarlas |
| `public/views/` | Una vista por fichero: `dashboard`, `documents`, `detail`, `create`, `submissions` y el panel de envío |
| `public/styles.css` | El diseño de las vistas, hecho solo con los tokens |
| `public/tokens.css` y `public/base.css` | Los colores (claro y oscuro), la escala de tipos y espacios, y las reglas base (foco, movimiento reducido, sin desbordamiento) |
| `nginx.conf` y `Dockerfile` | El servidor de los ficheros |

## Decisiones

| Decisión | Motivo |
|---|---|
| El texto se inserta siempre como texto, nunca como HTML (`textContent`) | Los datos vienen de la API, por ejemplo el nombre del cliente. Si se insertaran como HTML, un nombre con etiquetas ejecutaría código en la página (XSS) |
| Cabecera `Content-Security-Policy` con `default-src 'none'` y `script-src 'self'` | Una segunda barrera: aunque algo se colara, el navegador solo ejecuta los scripts propios y solo habla con su origen. Por eso no hay estilos ni scripts dentro del HTML |
| Solo se ofrecen las acciones que la API permite (`documentActions`) | Una factura no se anula, solo se rectifica; un pedido con albaranes vivos no se anula. La página no muestra un botón que acabaría en un `409` |
| Los errores de la API se muestran tal cual (mensaje y código) | El mensaje ya dice el motivo (por ejemplo, qué línea supera lo pedido). La página no los traduce ni los esconde |
| Los importes de un pedido nuevo se marcan como *estimados* | Los calcula el servidor; la página solo ayuda a ver el orden de magnitud |
| La exportación a CSV usa `;` y neutraliza las fórmulas | Excel en español separa por `;`. Una celda que empieza por `=`, `+`, `-` o `@` se ejecutaría como fórmula, así que se le antepone una comilla (inyección de CSV) |
| Buscar por número lista los documentos de su serie | La API no tiene un filtro por número. La letra del número (`F`, `P`, `A`, `R`) acota la serie y se leen de cien en cien, con un tope de 20 páginas. Basta para el tamaño del proyecto; con muchos documentos haría falta un filtro `number` en `document-service` |
| La página no tiene autenticación | La API tampoco la tiene todavía (el README la deja para más adelante). Cuando se añada una clave de API, el gateway es el sitio donde pedirla |
| Un servicio más en `compose.yaml` en lugar de servir la página desde el gateway | El gateway queda solo para enrutar, y la página se despliega y versiona como cualquier otra imagen (`web-ui:sha-1234567`) |

Móvil: bajo 40 rem las tablas se apilan por filas con la etiqueta de cada columna (`data-label`, que pone `labelTables` en `dom.js`), en lugar de cortarse; el menú se despliega con un botón.

Accesibilidad: hay un enlace para saltar al contenido, los controles se pueden usar con el teclado y tienen el foco visible, las etiquetas de los formularios están asociadas, los avisos usan `role="alert"` o `aria-live`, los diálogos son `<dialog>` (que atrapa el foco y se cierra con Esc) y se respeta `prefers-reduced-motion`.

## Probarlo

La lógica de la página se prueba con el ejecutor de pruebas que trae Node, sin instalar nada:

```bash
cd services/web-ui
node --test
```

El CI lo hace en el trabajo `Test (web-ui)`, y comprueba además que todos los scripts son válidos. En el trabajo `integration` se comprueba, con el sistema levantado, que `/` redirige, que `/ui/` y sus ficheros responden `200` y que un fichero que no existe da `404`.

A mano, con datos de ejemplo:

```bash
make up
# Crea un pedido, un albarán y una factura (desde la propia página, en "Nuevo") y abre http://localhost:8080/ui/
```

Para ver el reintento, se pone `AEAT_SIMULATION=reject` en el `.env` (ver `.env.example`): la factura queda `REJECTED`. Con `fail` queda `FAILED` al agotar los intentos. En los dos casos la página ofrece *Reintentar envío*.

Para ver dónde se rompe una cadena, hay que alterar un evento sin recalcular su *hash*:

```bash
docker compose exec postgres psql -U verifactu -d verifactu -c "UPDATE traceability.trace_events SET payload = '{}'::jsonb WHERE sequence = 1;"
```

Después, en el detalle de la factura, la verificación marca el evento 1 como roto.

## Primer despliegue en la nube

GHCR crea cada paquete como **privado** la primera vez que se publica, y la instancia descarga las imágenes sin autenticarse. Tras el primer push a `main` con este cambio, hay que poner el paquete `web-ui` en *Public* (*Package settings → Change visibility*), como se hizo con el resto de imágenes (ver [`ci.md`](ci.md#primera-publicación)). Mientras sea privado, el CD falla al descargarla y deja la versión anterior en marcha.

## Limitaciones

- La página no tiene pruebas del navegador (por ejemplo con Playwright): se prueba la lógica, no el dibujo. Se ha revisado a mano en Chrome, contra la API real, y a 375 px con un navegador sin cabeza.
- Los datos personales de los clientes (nombre y NIF) viajan por HTTP sin cifrar, como el resto de la API, hasta que se añada HTTPS (ver [`seguridad.md`](seguridad.md)).
- Las listas de albaranes y de facturas para elegir al crear un documento muestran los cien más recientes. Un albarán que ya tiene factura aparece igualmente, y la API lo rechaza con su motivo.
- El panel cuenta documentos y envíos con una consulta por cifra, que basta para este volumen. Con mucho tráfico convendría un endpoint de estadísticas en cada servicio.
