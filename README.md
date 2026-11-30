# vFPC para España — kit de adaptación

Este directorio adapta el plugin de EuroScope **vFPC 4** (originalmente para
VATSIM Reino Unido) al espacio aéreo español, **sin recompilar el DLL**.

El motor de validación de vFPC es genérico: lo único "británico" es el **origen
de los datos**. El plugin no lleva los aeródromos dentro; los pide por HTTP a un
servidor que se configura en `vfpc_config.json`:

```
GET <base_url>version
GET <base_url>airport?icao=LEMD          (un aerodromo)
GET <base_url>airport?icao=LEMD+LEBB    (varios, como los pide vFPC 3)
```

El servidor oficial (`https://vfpcplugin.org/`) sólo publica aeródromos del
Reino Unido; `airport?icao=LEMD` devuelve HTTP 400. Por eso aquí se monta un
**servidor de datos local** con los aeródromos españoles y se apunta el plugin a
él. No hace falta tocar una línea de C++.

## Qué incluye

| Elemento | Para qué |
| --- | --- |
| `vfpc_config.json` | Configuración del plugin (apunta al worker) |
| `server/Serve-VfpcData.ps1` | Servidor HTTP local (PowerShell, sin dependencias ni permisos de admin) |
| `data/version.json` | Respuesta de `/version` (el plugin se desactiva si no puede leerla) |
| `source/*.csv\|*.txt` | **Fuente de verdad** editable, un fichero por aeródromo |
| `airports/*.json` | JSON generado que consume el plugin |
| `tools/vfpc-es.bat` | Lanzador con menu: generar, validar y publicar |
| `tools/Publish-DataRepo.ps1` | Regenera, valida, vuelca el repo de datos aparte y hace commit + push allí |
| `worker/worker.js` | Adaptador en Freebuff Sites: convierte `airport?icao=AAA+BBB` en `airports/AAA.json` + `airports/BBB.json` |
| `tools/csv-to-airports.mjs` | Genera los JSON a partir de los CSV/TXT |
| `tools/validate-data.mjs` | Valida los JSON contra el esquema que espera el plugin |
| `tools/Fetch-AipSids.ps1` | Descarga las cartas SID del AIP de ENAIRE de un aeródromo |
| `editor/sublime/` | Sintaxis, completados y plugin de Sublime Text para editar `source/*.txt` |

### Cobertura actual

Puntos de salida importados del volcado antiguo de SIDs (`Sid.json`):
**40 aeródromos, 295 puntos y 544 restricciones**. No están verificados contra
el AIP, así que el generador les pone un aviso `WRN` genérico hasta que se
revise cada línea y se añada `note=-`.

Faltan aeródromos del AIP con cartas SID: **LESU, LEBG, LEBA, LEHC, LEGT y
LETO**. Otros aeródromos AD 2 no tienen SID publicadas (LEBZ, LESA, GEML, GCGM,
LEMO, LECU, LEVD, LERL, LELL), así que no aportan puntos de salida.

### Generar los JSON desde los .txt

Los ficheros de `source/*.txt` son la fuente de verdad; los JSON de
`airports/` se generan a partir de ellos. Todo se hace con un solo
lanzador, sin recordar comandos: **doble clic en `tools\vfpc-es.bat`**.

```
1. Generar los JSON desde los .txt      source -> airports
2. Validar los JSON                     comprueba el esquema que espera el plugin
3. Generar + validar + publicar         ademas sube los datos al repo de datos
4. Abrir la carpeta de fuentes (.txt)
```

Tambien acepta el paso como argumento, para automatizar o usar desde otra
herramienta:

```
tools\vfpc-es.bat generate
tools\vfpc-es.bat validate
tools\vfpc-es.bat publish
tools\vfpc-es.bat all
```

El `.bat` necesita **Bun** (`bun --version`); si no lo encuentra lo avisa y
parase. Equivalente manual, desde la raiz del repositorio:

```powershell
bun tools/csv-to-airports.mjs
bun tools/validate-data.mjs
```

Que hace cada paso:

- `generate`: lee `source/*.txt` (y `.csv`), escribe `airports/<ICAO>.json`
  y avisa por consola de los puntos de salida de cada aerodromo. Un error de
  formato en una linea aborta sin dejar JSON a medias.
- `validate`: valida los 40 JSON contra el esquema del plugin (`icao`, `sids`,
  `point`, `constraints`, `dir` en `EVEN`/`ODD`...). Si algo falla, no publiques.
- `publish`: regenera la copia publica (`version` y `airport/<ICAO>` sin
  extension), actualiza `vfpc_config.json` y hace commit + push en el repo de
  datos (`..\vfpc-es-data`). El worker sirve los cambios en ~1 minuto.

### Editar las fuentes en Sublime Text

`editor/sublime/` trae una sintaxis propia para los `.txt` de `source`:
punto de salida, designadores de SID, opciones, niveles, prefijos de destino,
aerovías dentro de `route`, `note=-` y los errores de formato (`min=FL240`,
opción desconocida, `dir` que no es `odd`/`even`) marcados como inválidos.

Los colores están en `vFPC.sublime-color-scheme` (par e impar distintos, `min`
naranja, `max` amarillo y cada prefijo de destino con el suyo: LE verde, GC
cian, LP rojo, LF rosa, EG violeta, LS turquesa, EH ámbar, ED/ET azul hielo, LI
menta, GM/DA ocre). Es un esquema completo que sólo se aplica a esta sintaxis,
porque `vFPC Source.sublime-settings` lo fija con `color_scheme`: no cambia el
esquema del resto del editor.

Copia los cinco ficheros a `Packages/User` de Sublime Text y reinícialo:

```powershell
Copy-Item .\editor\sublime\* "$env:APPDATA\Sublime Text\Packages\User"
```

`vfpc_source_syntax.py` aplica la sintaxis sola al abrir cualquier `.txt` de una
carpeta `source` (nombre ICAO de 4 letras o `_...`), y sólo si el fichero
estaba en texto plano. La sintaxis también está en **Ver → Sintaxis** como
`vFPC Source (España)` y acepta la extensión `.vfpc`.

## Instalación

### 1. Requisitos

- EuroScope y `VFPC.dll` **32 bits** (release oficial de vFPC 3.7.x o 4.x).
- Microsoft Visual C++ Redistributable **x86** (aunque Windows sea de 64 bits).
- PowerShell 5.1 (viene con Windows) para el servidor y el publicador.
- Opcional: [Bun](https://bun.sh) para regenerar datos (si no lo tienes, los
  JSON ya generados funcionan tal cual).
- Opcional: Git (Git for Windows o GitHub Desktop) para publicar cambios. El
  `.bat` lo busca en el `PATH`, en Git for Windows, en GitHub Desktop y en el
  git que trae Freebuff, así que no hace falta configurar nada a mano.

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
aeródromo. Tanto el worker de la nube como el servidor local aceptan varios
ICAO separados por `+` (`?icao=LEMD+LEBB`), que es como los pide vFPC 3 cuando
hay varios aeródromos activos; los que no existan se omiten y, si no queda
ninguno, se devuelve 404.

`version.json` anuncia `vfpc_version`/`min_version` **3.7.1.0** a propósito: son
los datos locales de España, no hay actualizaciones que ofrecer y así el plugin
no muestra avisos de versión. Un DLL anterior a 3.7.1 se desactiva, igual que
con los datos oficiales.

### Mensajes del log

- `Version Call: Outdated Version In Use` — el DLL es más antiguo que el
  `vfpc_version` que anuncia el servidor. Es informativo: el plugin sigue
  funcionando. Con el `version.json` actual no aparece en 3.7.x ni 4.x.
- `Version Call: Update Has Occurred - Pull From API Next Pass.` — normal en la
  **primera** comprobación de cada sesión (compara contra una fecha vacía y
  recarga los datos). Si salía en cada pasada era porque `last_updated_date`
  era posterior a `date`; ya está corregido.
- `API Call To .../airport?icao=LEMD: Attempting...` — informativo; la línea
  siguiente indica el resultado (200, error de parseo, etc.).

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

## Estructura del repositorio

Este repositorio es el proyecto completo: ya no hace falta el fork del plugin,
que no contenía nada necesario para volar.

```
version.json            version que anuncia el plugin
airports/<ICAO>.json    datos de cada aerodromo (40)
source/<ICAO>.txt       fuentes editables
source/_ARCHIVO-MADRE.txt  volcado original de SIDs
tools/                  conversor, validador, publicador y vfpc-es.bat
editor/sublime/         sintaxis, completados y esquema de Sublime Text
server/                 servidor local de pruebas (opcional)
worker/                 worker desplegado: adapta airport?icao=XXX
vfpc_config.json        el que se copia junto al DLL
```

El plugin pide `{base_url}airport?icao=XXXX` y `{base_url}version`, rutas que no
existen como ficheros. El worker de `worker/` las traduce: lee
`airports/<ICAO>.json` y `version.json` (via `raw`), envuelve el aerodromo en un
array y lo devuelve como `application/json`.

## Publicar cambios

1. Edita `source/<ICAO>.txt`.
2. Doble clic en `tools\vfpc-es.bat` → opcion **3. Generar + validar + publicar**.

Eso regenera `airports/*.json`, valida los 40 aerodromos, deja
`vfpc_config.json` apuntando al worker y hace `git add` + `commit` + `push` en
este mismo repositorio. Si quedan restos del montaje estatico anterior
(`airport/`, `version`, `.nojekyll`), los borra.

Equivalente manual, desde la raiz:

```powershell
bun tools/csv-to-airports.mjs
bun tools/validate-data.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Publish-DataRepo.ps1
```

Opciones del publicador: `-SkipGenerate`, `-NoPush`, `-DryRun`,
`-DllBaseUrl`, `-Message "..."`.

Tras el push, el worker (que lee de `raw.githubusercontent.com`) sirve los
cambios en ~1 minuto. GitHub Pages ya no interviene: el repo no tiene ficheros
sin extension que el plugin pueda pedir directamente.

### 5. Configuración junto al DLL

Copia `vfpc_config.json` junto a `VFPC.dll`. El script lo mantiene apuntando al
la URL del worker adaptador (`worker/`, desplegado en Freebuff Sites):

```json
"curl": {
  "base_url": "https://vfpc-es-data-g2tc57-preview.freebuff.site/",
  "airport_endpoint": "airport/",
  "version_endpoint": "version"
}
```

El DLL 3.7.2.0 **ignora `airport_endpoint` y `version_endpoint`**: esas cadenas no
existen en el binario. Pide siempre `{base_url}airport?icao=XXXX` y
`{base_url}version`, y una URL estática no puede responder distinto según la
query: Pages redirige `/airport?icao=LEMD` a `/airport/?icao=LEMD`, que es un 404
en HTML, y el plugin lo registra como `Data Returned But Unreadable`. Por eso
`base_url` apunta al worker de `worker/`, que traduce la query a
`/airport/LEMD` y `/version` del repo de datos y devuelve `application/json`. Los
dos endpoints se quedan en la config para builds nuevos (VFPC-next sí los lee).

Comprobaciones tras el primer despliegue:

- `https://USUARIO.github.io/vfpc-es-data/version` devuelve JSON con `vfpc_version`.
- `https://USUARIO.github.io/vfpc-es-data/airport/LEMD` devuelve el aeródromo.

Limitaciones: Pages es estático, así que no hay `?icao=` ni el formato
multiaeródromo `LEMD+LEBL` de vFPC 3.7.x (este DLL pide un aeródromo por
llamada). Tras cada push, el CDN de Pages tarda unos minutos en refrescar.

Ojo: `data/` está en `.gitignore` (`**/data/`), así que las fuentes `.txt`
no se versionan en ningún sitio. Si quieres respaldo, se pueden copiar al repo de
datos en una carpeta `source/` (el plugin no la usa, es sólo copia).

## Estado de los datos: lee esto antes de usarlo

Los datos actuales son **un esqueleto real, no una validación operativa
completa**:

- Se han extraído del AIP los **designadores SID y su punto de salida**, que es
  lo que el plugin usa para comprobar:
  - que la SID existe para ese aeródromo,
  - que el punto de salida aparece en la ruta extraída por EuroScope,
  - que la SID no está prohibida.
- **No hay restricciones de destino, nivel, par/impar ni de ruta.** El AIP no
  las publica como tabla; son reglas operativas (estructura ENR, cartas de
  salida, acuerdos y documentación de VATSIM España) que hay que introducir a
  mano.
- Para no dar un `OK!` engañoso, cada restricción lleva un aviso
  (`alerts[].warn`), de modo que un vuelo que sólo pasa las comprobaciones de
  SID queda en **`WRN`** con el texto en *Warnings*, no en verde.
- Cuando una restricción esté completa, pon `-` en la columna `note` del CSV y
  desaparecerá el aviso.

Nada de esto sustituye al AIP, a la carta de salida vigente ni al criterio del
controlador.

## El formato de datos que espera el plugin

Un objeto por aeródromo. `point` es el **prefijo del designador SID antes del
primer dígito** (`BARDI3V` → `BARDI`) y a la vez el **punto de salida** que debe
aparecer en la ruta extraída:

```json
{
  "icao": "LEMD",
  "sids": [
    {
      "point": "BARDI",
      "constraints": [
        {
          "dests": ["LE"],
          "nodests": ["GC"],
          "dir": "ODD",
          "min": 200,
          "max": 340,
          "route": ["NANDO2U ..."],
          "alerts": [{ "warn": true, "note": "Texto para Warnings" }]
        }
      ]
    }
  ]
}
```

Semántica (según el código del plugin):

- `point` — obligatorio. También se admite `aliases: ["..."]` con prefijos
  alternativos.
- `constraints` — array no vacío; se evalúan **en orden** y el primero que
  encaja decide. Filas repetidas del mismo punto en el CSV generan alternativas.
- `dests` / `nodests` — comparación **por prefijo**: `["LE"]` cubre todos los
  destinos `LE…`; `["EG"]` cubre `EG…`. Útil para "España", "Canarias", Portugal
  (`LP`), Marruecos (`GM`), Francia (`LF`).
- `min` / `max` — nivel en **centenas de pies** (`85` = FL085).
- `dir` — `"ODD"` / `"EVEN"` (impar/par). **En mayúsculas en el JSON**: el
  plugin compara con `EVEN_DIRECTION`/`ODD_DIRECTION` (`Constant.hpp`) y un valor
  en minúsculas no encaja con ninguna restricción. En los `.txt` se escribe
  `dir=odd`/`dir=even` y el generador lo pasa a mayúsculas.
- `route` — alternativas de continuación de ruta; cada cadena es una secuencia
  de puntos separados por espacios.
- `points` / `nopoints` — puntos que deben / no deben estar en la ruta.
- `restrictions` — restricciones avanzadas: `suffix`, `types`, `route`, `start`,
  `end`, `banned`, `alt` (sufijo SID, tipo de aeronave, franja horaria, EOBT…).
- `alerts` — `{ "warn": true, "note": "texto" }` genera aviso; `{ "ban": true }`
  bloquea.

El CSV de `source/` usa exactamente esas columnas, con `;` como separador
de listas:

```csv
point,sids,dir,min,max,dests,nodests,route,note
BARDI,BARDI3B;BARDI3N;BARDI3S;BARDI3V;BARDI3X;BARDI6W;BARDI7L,odd,200,340,LE,GC,NANDO2U SIE2U,
```

## Fuente en texto plano (.txt)

Además del CSV, puedes usar `source/<ICAO>.txt`: una línea por punto de
salida, con los designadores SID a continuación y las opciones como
`clave=valor`.

```text
# LEVT - fuente en texto plano
# punto  SIDs...                     opciones
BARDI  BARDI3V BARDI3B  dir=odd min=240 max=340 dests=LE,GC route="NANDO2U SIE2U;SIE3B"
BARDI  BARDI7L  dir=even note=-
CCS    CCS2S CCS2X
```

| Opción | Valor |
| --- | --- |
| `dir` | `odd` (impar) o `even` (par) |
| `min`, `max` | Nivel en centenas de pies (`240` = FL240) |
| `dests`, `nodests` | Prefijos de destino separados por comas o espacios (`LE,GC`) |
| `route` | Alternativas separadas por `;`, puntos por espacios; entre comillas si lleva espacios |
| `note` | Texto del aviso; `-` = sin aviso; vacío o ausente = aviso ES por defecto |

- `note` no es un comentario: mientras haya aviso (o falte `note=-`), el vuelo
  queda en `WRN` aunque cumpla el resto. `note=-` es lo que lo quita.
- `source/_ARCHIVO-MADRE.txt` es la plantilla de referencia con todas las
  opciones y requisitos. El generador ignora los ficheros que empiezan por `_`,
  así que puedes tenerla en la misma carpeta sin que se convierta en aeródromo.
- Varias líneas con el mismo punto generan restricciones alternativas, en el
  orden en que aparecen.
- `#` comenta la línea completa o el resto de la línea.
- Los valores con espacios (notas, rutas) van entre comillas dobles; dentro de
  las comillas, `""` representa una comilla.
- El archivo debe llamarse como el ICAO (`LEVT.txt`). No puede haber a la vez
  `LEVT.csv` y `LEVT.txt`: el generador se detiene y lo indica.
- Los designadores SID de la línea son solo documentación; el plugin compara
  únicamente `point`.

Después, igual que con el CSV:

```bash
bun tools/csv-to-airports.mjs
bun tools/validate-data.mjs
```

## Añadir restricciones

1. Edita `source/<ICAO>.csv` (o `.txt`): una fila/línea por alternativa,
   las más restrictivas arriba.
2. Regenera y valida:

   ```bash
   bun tools/csv-to-airports.mjs
   bun tools/validate-data.mjs
   ```

3. En EuroScope: reconecta (o reinicia). El servidor lee los ficheros en cada
   petición, no hay que reiniciarlo.

Si los ficheros de `source/` no se tocan, los JSON de `airports/` ya
son válidos y el plugin funciona con ellos.

## Ampliar cobertura a más aeródromos

1. Descarga las cartas SID del AIP:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Fetch-AipSids.ps1 -Icao LEMH
   ```

2. Crea `source/LEMH.csv` con la cabecera
   `point,sids,dir,min,max,dests,nodests,route,note`, o `source/LEMH.txt`
   con una línea por punto (ver "Fuente en texto plano"). `point` es el prefijo
   del designador antes del primer dígito.
3. `bun tools/csv-to-airports.mjs` y `bun tools/validate-data.mjs`.

> Los designadores SID de este kit se extrajeron automáticamente del texto de
> los PDF del AIP y después se limpiaron artefactos evidentes de maquetación
> (por ejemplo `DIPIES3Q` frente a `DIPES…`). **Revisa siempre** cada lista
> contra la carta antes de darla por buena.

## Por qué aquí no se ha recompilado el plugin

El repositorio apunta al toolset **v143** (Visual Studio 2022), pero en este
equipo sólo hay Visual Studio 18. `bin/Release/VFPC.log` lo confirma:

```
error MSB8020: The build tools for Visual Studio 2022 (Platform Toolset = 'v143') cannot be found
```

Opciones si quieres un fork propio:

- Instalar **Visual Studio 2022 Build Tools** con la carga "*Desktop development
  with C++*" (toolset v143), o
- cambiar `<PlatformToolset>v143</PlatformToolset>` en `VFPC.vcxproj` (líneas
  56 y 62) por el toolset instalado.

Además el proyecto usa vcpkg por manifiesto (`spdlog`, `fmt`, `curl`,
`rapidjson`); hace falta `vcpkg_installed` o `VCPKG_ROOT`. **Este kit no necesita
nada de eso**: funciona con el DLL oficial 4.1.2.

## Cambios de código "británicos" (opcionales, requieren recompilar)

No se han modificado en este repositorio; quedan anotados para un fork:

| Fichero | Línea aprox. | Qué es |
| --- | --- | --- |
| `src/Constant.hpp` | 16 | `PLUGIN_WELCOME_MESSAGE "Welcome to the (UK) VATSIM Flight Plan Checker"` |
| `src/JsonConfigLoader.h` | 102, 251 | Valores por defecto `base_url`, `log_directory` `uk/...` |
| `src/analyzeFP.cpp` | 3817 | Caso especial `EGLL` + SID `CHK` → `CPT` |
| `VFPC.vcxproj` | 90, 97 | `OutDir` en `%APPDATA%\EuroScope\UK\...` |
| Documentación | — | Referencias a UKCP/"SRD Search" y AIP UK |

El resto del código (validación, alcance por Runway Activity, informes) es neutro
respecto al país.

## Fuentes y trazabilidad

- AIP España (ENAIRE), AD 2 SID de cada aeródromo:
  <https://aip.enaire.es/AIP/AIP-es.html>. Datos consultados el 29/11/2026,
  AIRAC 11/26 (WEF 26-NOV-26).
- Estructura de datos: código de `VFPC-next` (`airport?icao=`, esquema de
  `sids`/`constraints`) y repositorio original vFPC.
- Licencia: vFPC es **GPL-3.0**; un fork adaptado sigue siendo GPL-3.0.

## Comprobado en este equipo

- `bun tools/csv-to-airports.mjs`: 17 JSON generados; el mismo generador acepta
  `.txt` (probado con puntos repetidos, `dir/min/max/dests/route`, notas entre
  comillas, comentarios y errores de opción/fuente duplicada).
- `bun tools/validate-data.mjs`: 40/40 válidos.
- Servidor: `/version` 200 JSON, `/airport?icao=LEMD` 200 JSON,
  `?icao=lemd` 200 (normaliza), `?icao=EGLL` 404, `/` índice con 40 aeródromos.

**No comprobado:** el comportamiento dentro de EuroScope (tag, colores, WRN por
el aviso, alcance por Runway Activity). No es posible ejecutarlo aquí; esa
prueba queda pendiente de hacerla en una sesión de Sweatbox con pista asignada.
