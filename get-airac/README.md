# get-airac — AIP de ENAIRE y RAD

Todo lo que tiene que ver con el AIP de ENAIRE y con el RAD de EUROCONTROL vive
aquí. Los dos scripts escriben en el resto del repositorio (`source/`), pero el
AIP y el RAD no se mezclan con las herramientas de datos.

```
extract-sids.mjs        cartas SID del AIP   ->  sids/<ICAO>.json
build-source.mjs        sids/ + AIP + RAD    ->  ../source/<ICAO>.txt
lib/aixm.mjs            lector del data set En-route (AIXM 5) del AIP
lib/rad.mjs             lector del XLSX del RAD (ZIP + XML, sin dependencias)
sids/<ICAO>.json        SID extraídas del AIP (se versiona)
cache/                  cartas, índice del AIP, RAD y AIXM descargados (ignorado)
```

## 1. Sacar las SID del AIP

```bash
bun get-airac/extract-sids.mjs                 # todos los aeródromos con cartas SID
bun get-airac/extract-sids.mjs LEMD LEBB       # sólo esos
bun get-airac/extract-sids.mjs --offline       # con lo ya descargado
bun get-airac/extract-sids.mjs --refresh       # vuelve a bajar índice y cartas
```

Descarga el índice del AIP, las cartas SID de cada sección AD 2 y las lee con
`pdftotext` (poppler o xpdf; tiene que estar en el `PATH`). Después escribe un
JSON por aeródromo:

```json
{
  "icao": "LEMD",
  "source": "ENAIRE AIP AD 2, cartas SID (https://aip.enaire.es/AIP/)",
  "charts": ["LE_AD_2_LEMD_SID_1_en.pdf"],
  "sids": [
    {
      "designator": "SIE2U",
      "exit": "SIE",
      "runways": ["14L"],
      "points": ["MD050", "MD051", "MD826", "RBO", "SIE"]
    }
  ],
  "ignored": ["LED17A", "LER71B"]
}
```

- **`exit`** es el punto de salida de la SID, o sea, el primer punto en ruta. En
  España la SID se llama como su punto de salida (`BAVER6G` sale por `BAVER`),
  así que se toma del designador y no de la maquetación de la tabla, que muchas
  cartas parten en dos columnas.
- Sólo se aceptan designadores cuyo nombre sea un punto publicado en el *data
  set* En-route del AIP. Eso descarta etiquetas de espacio aéreo y de obstáculos
  (`LED17A`, `LER71B`, `LETR60L`), que se listan en `ignored`.
- **`points`** son los puntos intermedios que se pueden leer de la tabla
  «Descripción tabular del procedimiento»; si la carta no la trae (o el texto
  sale desalineado), la SID se queda sin `points` y sólo aporta su salida, que
  es lo que necesita vFPC.

Estado actual: **44 aeródromos, 1.011 SID**. Las cartas de algunos aeródromos
(LEAL, LEVC, LEXJ, LEZG...) son sólo gráficas o están tan mal maquetadas que no
dan puntos intermedios; su punto de salida sí se extrae.

## 2. Generar `source/<ICAO>.txt`

```bash
bun get-airac/build-source.mjs                 # todos los aeródromos
bun get-airac/build-source.mjs LEMD LEPA       # sólo esos
bun get-airac/build-source.mjs --offline       # sin red
bun get-airac/build-source.mjs --refresh       # vuelve a bajar RAD y AIXM
bun get-airac/build-source.mjs --dry           # enseña el resumen, no escribe
```

Cruza tres fuentes:

| Fuente | Qué aporta |
| --- | --- |
| `sids/<ICAO>.json` | Puntos de salida y qué SID usa cada uno (columna de designadores) |
| `lib/aixm.mjs` | Aerovías que salen de cada punto y sus niveles (`min`/`max` en FL) |
| `lib/rad.mjs` | Directos publicados (3B), listas blancas FRA (2B) y límite FRA del ACC |

Qué respeta y qué corrige:

- **Se conserva** de `source/` todo lo que no se puede deducir del AIP: `dir`,
  `min`, `max`, `dests` y `nodests`. Un aeródromo que ya existía nunca pierde sus
  restricciones de destino.
- **Se reescribe** `route`: las aerovías declaradas se mantienen (con aviso si
  el AIP no las confirma); un `DCT` que en realidad es el tramo de una aerovía
  se convierte en esa aerovía; un `DCT` que el RAD no admite a esa banda de
  niveles se quita y se explica en el `note`.

El `route` se escribe siempre como **lo que sigue al punto de salida**, porque
vFPC quita ese punto del principio de la ruta y descarta los `DCT` antes de
comparar: `route="N861;RODRA"` (aerovia `N861` o directo a `RODRA`). Poner
`route="GALAT N861"` o `route="GALAT DCT RODRA"` no coincide nunca y el vuelo
sale en rojo con `RTE`.
- **Se añaden** los puntos de salida SID que faltaban, con una fila por tramo de
  aerovía saliente y los niveles de ese tramo.
- **Se crean** los aeródromos que sólo existían en el AIP. Ahora hay seis:
  `LEBA`, `LEBG`, `LEGT`, `LEHC`, `LESU` y `LETO`.

Todas las filas salen con `warn` y una nota que resume lo aplicado; nada se
marca como verificado (`note=-`) sin revisarlo a mano.

### ACC de cada aeródromo

El límite FRA (y por tanto dónde el RAD prohíbe los directos) depende del ACC.
El mapa `ACC_BY_AD` de `build-source.mjs` asigna cada aeródromo a `LECMACC`,
`LECBACC`, `LECSACC`, `LECPACC` o `GCCCACC`. Si añades un aeródromo nuevo,
revisa que esté ahí.

## 3. Caché

`cache/` no se versiona y se crea sola:

```
cache/aip/index.html            índice del AIP
cache/aip/<ICAO>/*.pdf          cartas SID descargadas
cache/.rad                      memo del RAD vigente
cache/RAD_<airac>_v<x>.xlsx     documento RAD
cache/.enroute                  memo del data set En-route
cache/LE_Amdt_*_EnRoute.xml     AIXM 5 del AIP
```

Con `--offline` los dos scripts trabajan sólo con lo que haya en `cache/` y en
`sids/`; si falta algo, avisan y siguen con el resto.

## Requisitos

- [Bun](https://bun.sh) para ejecutar los scripts.
- `pdftotext` (poppler o xpdf) sólo para `extract-sids.mjs`.
- Conexión a `aip.enaire.es` y `nm.eurocontrol.int` (salvo `--offline`).
