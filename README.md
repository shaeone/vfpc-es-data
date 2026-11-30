# vFPC para España — datos de aeródromos

Adaptación del plugin de EuroScope **vFPC 4** (originalmente para VATSIM Reino
Unido) al espacio aéreo español, **sin recompilar el DLL**.

El motor de validación de vFPC es genérico: lo único "británico" es el **origen
de los datos**. El plugin no lleva los aeródromos dentro; los pide por HTTP a un
servidor configurado en `vfpc_config.json`:

```
GET <base_url>version
GET <base_url>airport?icao=LEMD          (un aeródromo)
GET <base_url>airport?icao=LEMD+LEBB     (varios, como los pide vFPC 3)
GET <base_url>airport/LEMD               (forma de airport_endpoint)
```

El servidor oficial (`https://vfpcplugin.org/`) sólo publica aeródromos del
Reino Unido, así que aquí se publica un **servidor de datos propio** con los
aeródromos españoles. No hay que tocar una línea de C++.

## Contenido

| Elemento | Para qué |
| --- | --- |
| `vfpc_config.json` | Configuración del plugin (apunta al worker) |
| `version.json` | Respuesta de `/version` (el plugin se desactiva si no puede leerla) |
| `version` | Copia estática de `version.json`, para `version_endpoint` |
| `source/<ICAO>.txt` | **Fuente de verdad** editable, un fichero por aeródromo |
| `airports/<ICAO>.json` | JSON generado que consume el plugin |
| `airport/<ICAO>` | Copia estática del JSON, sin extensión, para `airport_endpoint` |
| `get-airac/` | Extracción del AIP de ENAIRE (SID) y del RAD, y generación de `source/` |
| `tools/` | Conversor TXT→JSON, validador, publicador y el menú `vfpc-es.bat` |
| `worker/` | Worker desplegado: convierte `airport?icao=AAA+BBB` en `airports/AAA.json` + `airports/BBB.json` |
| `server/` | Servidor HTTP local de pruebas (PowerShell) |
| `map/` | Visor de mapa de las restricciones, un HTML que se abre sin servidor |
| `editor/sublime/` | Sintaxis, completados y esquema de Sublime Text para editar `source/*.txt` |

## Cobertura

**46 aeródromos, 357 puntos de salida y 922 restricciones**, todos los que
publican cartas SID en el AIP de ENAIRE (44 secciones AD 2; `LEPA`/`LESJ` son el
mismo aeródromo).

Las SID salen del AIP (`get-airac/sids/*.json`): **1.011 procedimientos** con su
punto de salida y los designadores que lo usan. Las aerovías y sus niveles
salen del *data set* En-route del AIP en AIXM; los directos, de las listas
blancas del RAD (Annex 2B) y de los DCT publicados (Annex 3B).

El RAD se aplica tal cual: cada restricción lleva la banda de niveles en la que
el directo o la aerovía está publicado (`min`/`max`), y `note=-` para que el
plugin dé `OK` cuando el vuelo cae dentro de esa banda. Cada fila agrupa rutas
con el mismo nivel de confianza, así que una aerovía o un directo sin confirmar
no contagia su aviso a los que sí lo están.

Queda aviso (`WRN`) en lo que no consta ni en el AIP ni en el RAD: las aerovías
que solo aparecen en cartas SID o en la red del país vecino (`G5`/`UG5`, `B112`,
`N985`, `R42`, `Q142`, `Q206`, `UZ9`, `B18`...) y, si apareciera, cualquier
directo que el RAD no publique. Un directo confirmado por 3B o por las listas
de 2B va sin aviso; solo lleva `note` si el RAD publica un *remark* operativo en
esa fila.

Los `note` de los directos reproducen los `Remarks` del RAD que aportan algo al
vuelo: el permiso para entrar o salir de FRA al cruzar el límite superior del
DCT, los cruces de áreas (`Cross GCD79B/C/N/E/T`), sustituciones de rutas
(`VASTO DCT BAROK replaces SULAM DCT BAROK`), etc. El texto de conectividad FRA
que ocupa párrafos enteros en el RAD se descarta para que la nota quepa en el
plugin.

Las aerovías que el AIP solo publica **de entrada** al punto de salida se
eliminan: no son continuaciones válidas de una SID. La única excepción son las
continuaciones de frontera de `earth_awy.dat` (X-Plane): `UG5`/`G5` de `KORAL` a
`SONSO`, `N726` de `NARBO` a `PESUL` y `N851` de `ISTER` a `LUNOR`.

## Estructura del repositorio

```
version.json              versión que anuncia el plugin
version                   copia estática de version.json (sin extensión)
airports/<ICAO>.json      datos de cada aeródromo (46) — generado, no editar
airport/<ICAO>            copia estática de airports/<ICAO>.json (sin extensión)
source/<ICAO>.txt         fuente editable, una línea por restricción
source/_ARCHIVO-MADRE.txt plantilla de formato (se ignora al generar)
get-airac/                AIP de ENAIRE y RAD (ver get-airac/README.md)
  extract-sids.mjs        cartas SID del AIP -> get-airac/sids/<ICAO>.json
  build-source.mjs        AIP + RAD -> source/<ICAO>.txt
  lib/                    lectores del RAD (XLSX) y del AIXM del AIP
  sids/<ICAO>.json        SID extraídas (se versiona)
  cache/                  cartas, RAD y AIXM descargados (ignorado por git)
tools/
  build-airports.mjs      source/*.txt -> airports/*.json
  validate-airports.mjs   valida los JSON contra el esquema del plugin
  build-map.mjs           airports/*.json + AIXM -> map/vfpc-es-map.html
  build-basemap.mjs       costa y fronteras de Natural Earth -> tools/basemap.json
  map-template.html       plantilla del visor (el generador le inyecta los datos)
  basemap.json            base vectorial recortada que se incrusta en el HTML
  publish.ps1             regenera, valida y publica (commit + push)
  vfpc-es.bat             menú para todo lo anterior
map/
  vfpc-es-map.html        visor ya generado: doble clic y listo
editor/sublime/           sintaxis, completados y esquema de Sublime Text
server/                   servidor local de pruebas (opcional)
worker/                   worker desplegado
vfpc_config.json          el que se copia junto al DLL
```

El plugin pide `{base_url}airport?icao=XXXX`, `{base_url}airport/XXXX` y
`{base_url}version`. El worker de `worker/` las traduce: lee
`airports/<ICAO>.json` y `version.json`; la query devuelve un array y
`airport/<ICAO>` devuelve el objeto, igual que la copia estática de Pages.

## Visor de mapa

`map/vfpc-es-map.html` es un visor de solo lectura: se abre con doble clic (no
necesita servidor ni build) y dibuja los puntos de salida SID de los 46
aeródromos con las aerovías y los directos que salen de cada uno. Los JSON del
plugin no llevan coordenadas, así que el generador las toma del *data set*
En-route del AIP en AIXM. La base es vectorial (costa y fronteras de Natural
Earth), con fondo oscuro tipo radar y sin carreteras ni imágenes de satélite.

- Triángulo **relleno** = punto de salida: **azul** FL impar, **naranja** FL par,
**gris** sin paridad.
- Triángulo **hueco** = fijo de la aerovía, con un popup que lista los tramos que
pasan por él.
- Línea **verde-azul**: aerovía de continuación; discontinua **amarilla**:
directo permitido.
- Clic en cualquier punto o en una línea: restricciones del punto de salida o
tramos y niveles de la aerovía/directo.
- Cada aerovía se dibuja **solo desde el último punto de la SID hasta el
siguiente punto**, en el sentido que se aleja del aeródromo: un único tramo por
aerovía y punto de salida; no se dibujan los tramos anteriores ni el sentido
contrario. `L2` en `ESPOR` va a `NEPAL`, no a `ADX`.
- En el centro de cada tramo de aerovía hay una etiqueta compacta con recuadro,
el nombre de la aerovía y su banda de FL (`min`–`max` del tramo del AIP). Solo
aparecen a partir de **zoom 8**. Los directos no llevan etiqueta.
- Si el siguiente punto de la aerovía está fuera del espacio aéreo español, se
añade igualmente. El AIP cita `LAY` (Laayoune) y `DKH` (Dakhla) en sus tramos
sin bloque de punto; el generador recupera su posición del `posList` del
`RouteSegment` y los dibuja como fijos exteriores.
- En los puntos de frontera donde el AIP termina la aerovía, se añade el
  siguiente punto exterior aunque el AIP no publique el tramo: `KORAL → SONSO`
  (`UG5`/`G5`), `NARBO → PESUL` (`N726`) e `ISTER → LUNOR` (`N851`), con
  posiciones y niveles de `earth_awy.dat` (X-Plane).
- Los directos que salen del FIR también se dibujan si su destino aparece en
  el RAD y se conoce su posición: `AMLOK`, `GLM`, `BEXAL`, `NEVTU`, `NIDEB`,
  `BAROK`, `AKUDA`, `GUNTI`, `KOMUT`, `LUTAK`, `SONSO`, `MAK`, `MOSUN`,
  `FIFAH`, `EXMOR`, `VAVIX`, `BISKA` y `BTZ` (AIP de España, Portugal, Francia,
  Reino Unido y Marruecos; VOR de `earth_nav.dat`).
- Lo que no se puede dibujar se avisa en el panel: puntos sin posición, fijos
sin posición y aerovías que no están en el En-route de España.
- Filtros: aeródromo, paridad, rango de FL, prefijo de destino y punto.

En GitHub Pages el visor está en `/map/`: `map/index.html` redirige a
`map/vfpc-es-map.html`.

Se regenera (hace falta el AIXM en `get-airac/cache/`, o conexión para
descargarlo). La base vectorial ya está en `tools/basemap.json`; solo se
regenera con `bun tools/build-basemap.mjs` si se quiere cambiar el recorte o el
detalle:

```
bun tools/build-map.mjs [--offline]
```

## Generar los datos

Todo con un solo lanzador: **doble clic en `tools\vfpc-es.bat`**.

```
1. Generar los JSON desde los .txt      source -> airports
2. Validar los JSON                     comprueba el esquema que espera el plugin
3. Generar + validar + publicar         además sube los datos al repo
4. Abrir la carpeta de fuentes (.txt)
5. Arrancar el servidor local de pruebas
```

También acepta el paso como argumento:

```
tools\vfpc-es.bat generate
tools\vfpc-es.bat validate
tools\vfpc-es.bat publish
tools\vfpc-es.bat all
```

El `.bat` necesita **Bun** (`bun --version`); si no lo encuentra lo avisa y
para. Equivalente manual, desde la raíz:

```powershell
bun tools/build-airports.mjs
bun tools/validate-airports.mjs
```

- `generate`: lee `source/*.txt` (y `.csv`), escribe `airports/<ICAO>.json` y
  avisa por consola de los puntos de salida de cada aeródromo. Un error de
  formato en una línea aborta sin dejar JSON a medias.
- `validate`: valida los 46 JSON contra el esquema del plugin (`icao`, `sids`,
  `point`, `constraints`, `dir` en `EVEN`/`ODD`...). Si algo falla, no publiques.
- `publish`: regenera, valida, actualiza `vfpc_config.json` y hace commit + push.

### Regenerar `source/` desde el AIP y el RAD

Sólo hace falta cuando cambia el ciclo AIRAC o quieres añadir un aeródromo:

```powershell
bun get-airac/extract-sids.mjs      # cartas SID del AIP -> get-airac/sids/
bun get-airac/build-source.mjs      # SID + aerovías + RAD -> source/
bun tools/build-airports.mjs        # source -> airports
bun tools/validate-airports.mjs
```

`extract-sids.mjs` necesita `pdftotext` (poppler o xpdf) en el `PATH`. Ambos
scripts descargan lo que falte a `get-airac/cache/` y aceptan `--offline` para
trabajar con lo ya descargado y `--refresh` para volver a bajarlo. Detalles y
formato de `get-airac/sids/*.json` en [get-airac/README.md](get-airac/README.md).

## Formato de `source/<ICAO>.txt`

Una línea por restricción; varias líneas del mismo punto son alternativas y se
evalúan en orden:

```
BAVER  BAVER6G BAVER6B  dir=odd min=145 max=245 dests=LEAL,LELC route="M603;GERVU" note="..."
```

| Campo | Significado |
| --- | --- |
| 1.ª palabra | Punto de salida de la SID (el primer punto en ruta) |
| palabras sin `=` | Designadores SID que usan ese punto (sólo documentación) |
| `dir=odd\|even` | Nivel de crucero par o impar |
| `min=` / `max=` | Banda de niveles, en FL (centenas de pies) |
| `dests=` / `nodests=` | Prefijos de destino permitidos / prohibidos |
| `route="..."` | Alternativas separadas por `;`, escritas como **lo que sigue al punto**: `M603` (aerovia) o `GERVU` (directo) |
| `note="..."` | Aviso que muestra el plugin; `-` = sin aviso, sin `note` = aviso ES por defecto |

`route` sólo lleva lo que sale del punto (aerovías y directos permitidos); la
llegada la valida el plugin con los datos del aeródromo de destino. `#` inicia
un comentario, de línea completa o al final.

> **No repitas el punto en `route` ni escribas `DCT`.** vFPC quita del principio
> de la ruta el punto de salida de la SID y descarta los `DCT` antes de
> comparar. Por eso se escribe `route="M603;GERVU"`, no
> `route="BAVER M603;BAVER DCT GERVU"` (esto último no coincide nunca y el vuelo
> sale en rojo con `RTE`). Para exigir una secuencia completa, escribe los
> tokens seguidos: `route="M603 LEMD"`.

### Añadir o corregir un aeródromo

1. Si el aeródromo publica cartas SID en el AIP, ejecuta `extract-sids.mjs` y
   `build-source.mjs` para ese ICAO: crea `source/<ICAO>.txt` con una fila por
   punto de salida y tramo de aerovía.
2. Si no las publica (o quieres afinar a mano), copia
   `source/_ARCHIVO-MADRE.txt`, renómbralo a `<ICAO>.txt` y escribe las líneas.
3. `bun tools/build-airports.mjs` y `bun tools/validate-airports.mjs`.

## Instalación del plugin

### 1. Requisitos

- EuroScope y `VFPC.dll` **32 bits** (release oficial de vFPC 3.7.x o 4.x).
- Microsoft Visual C++ Redistributable **x86** (aunque Windows sea de 64 bits).
- PowerShell 5.1 (viene con Windows) para el servidor y el publicador.
- Opcional: [Bun](https://bun.sh) para regenerar datos (si no lo tienes, los
  JSON ya generados funcionan tal cual) y `pdftotext` para releer el AIP.
- Opcional: Git para publicar cambios.

El primer `push` puede pedir iniciar sesión en GitHub (Git Credential Manager);
a partir de ahí la credencial queda guardada y el `.bat` sube sin preguntar.

### 2. Colocar el plugin y su configuración

Copia `VFPC.dll` y `vfpc_config.json` **en la misma carpeta**. El plugin busca
`vfpc_config.json` junto al DLL. Ruta recomendada:

```
%APPDATA%\EuroScope\ES\Data\Plugin\VFPC\
```

### 3. Datos: cloud por defecto, servidor local opcional

`vfpc_config.json` ya apunta al worker desplegado, así que **no hay que arrancar
nada**: el plugin descarga `version` y `airport?icao=...` por HTTPS.

Para probar sin red (o antes de publicar) hay un servidor local equivalente:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\server\Serve-VfpcData.ps1
```

Debe mostrar `vFPC-ES: escuchando en http://127.0.0.1:8765/`. En ese caso pon
`curl.base_url` a `http://127.0.0.1:8765/` y arranca el servidor **antes** de
EuroScope: si el plugin no puede leer `/version` al conectar, se desactiva y hay
que reiniciar EuroScope. Si el puerto 8765 está ocupado, usa otro (`-Port 8766`).

### Compatibilidad con vFPC 3 y vFPC 4

El servidor sirve el mismo formato a las dos generaciones del plugin:

- **vFPC 3.7.x** pide `airport?icao=LEMD+LEBL` (todos los aeródromos activos
  separados por `+`) y espera un **array** en la raíz del JSON.
- **vFPC 4.x** pide un aeródromo por llamada y acepta array u objeto.

Por eso `/airport` devuelve siempre un array, también cuando sólo se pide un
aeródromo; `/airport/<ICAO>` devuelve el objeto de `airport/<ICAO>`. Los ICAO
que no existan se omiten y, si no queda ninguno, se devuelve 404.

`version.json` anuncia `vfpc_version`/`min_version` **3.7.1.0** a propósito: son
los datos locales de España, no hay actualizaciones que ofrecer y así el plugin
no muestra avisos de versión. Un DLL anterior a 3.7.1 se desactiva, igual que
con los datos oficiales.

### Mensajes del log

- `Version Call: Outdated Version In Use` — el DLL es más antiguo que el
  `vfpc_version` que anuncia el servidor. Es informativo: el plugin sigue
  funcionando.
- `Version Call: Update Has Occurred - Pull From API Next Pass.` — normal en la
  **primera** comprobación de cada sesión.
- `API Call To .../airport?icao=LEMD: Attempting...` — informativo; la línea
  siguiente indica el resultado.

### 4. Configurar EuroScope

1. **Other Set → Plug-ins → Load** y selecciona `VFPC.dll`.
2. En la lista de salidas, botón **S** → **Add Item** → Tag Item Type
   **VFPC/VFPC**; cabecera `FPL`, ancho 4.
3. Botón izquierdo del ratón: **VFPC / Options**.
4. **Runway Activity**: marca el flag **DEP** del aeródromo (no basta con
   seleccionar pistas de salida sueltas).
5. Asigna **pista de salida** a cada FPL: vFPC no valida hasta que hay pista
   asignada (mientras tanto muestra `PDG`).

Puedes marcar varios aeródromos a la vez; los vuelos de aeródromos no marcados
salen como `OFF`.

## Editar las fuentes en Sublime Text

`editor/sublime/` trae una sintaxis propia para los `.txt` de `source`: punto de
salida, designadores de SID, opciones, niveles, prefijos de destino, aerovías
dentro de `route`, `note=-` y los errores de formato (`min=FL240`, opción
desconocida, `dir` que no es `odd`/`even`) marcados como inválidos.

Copia los cinco ficheros a `Packages/User` de Sublime Text y reinícialo:

```powershell
Copy-Item .\editor\sublime\* "$env:APPDATA\Sublime Text\Packages\User"
```

`vfpc_source_syntax.py` aplica la sintaxis sola al abrir cualquier `.txt` de una
carpeta `source` (nombre ICAO de 4 letras o `_...`), y sólo si el fichero estaba
en texto plano. También está en **Ver → Sintaxis** como `vFPC Source (España)`
y acepta la extensión `.vfpc`.

## Publicar cambios

1. Edita `source/<ICAO>.txt` (o regenera con `get-airac/build-source.mjs`).
2. Doble clic en `tools\vfpc-es.bat` → opción **3. Generar + validar + publicar**.

Eso regenera `airports/*.json`, las copias estáticas `airport/<ICAO>` y
`version`, valida los 46 aeródromos, deja `vfpc_config.json` apuntando al worker
y hace `git add` + `commit` + `push` en este repositorio. El worker sirve los
cambios en ~1 minuto.

Equivalente manual:

```powershell
bun tools/build-airports.mjs
bun tools/validate-airports.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\publish.ps1
```

## Fuentes

- **SID**: AIP de ENAIRE, AD 2, cartas «Salida normalizada por instrumentos
  (SID)» — <https://aip.enaire.es/AIP/>.
- **Aerovías y niveles**: *data set* En-route del AIP en AIXM 5
  (tramos con límite inferior y superior en FL).
- **Directos y límites FRA**: RAD del Network Manager de EUROCONTROL
  (`Annex 2B`, `Annex 3A DEP`, `Annex 3B DCT`, `Annex 3B FRA LIM`) —
  <https://www.nm.eurocontrol.int/RAD/>.

Los datos del AIP y del RAD que se descargan no se versionan: quedan en
`get-airac/cache/`. Lo que sí se versiona es lo extraído (`get-airac/sids/`),
para poder reconstruir `source/` sin conexión.
