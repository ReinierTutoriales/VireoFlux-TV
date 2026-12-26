# FluxShield en VireoPlayTV

Guía de mantenimiento y diagnóstico para Android TV ARMv7. Si reaparecen anuncios, empieza por anotar **versión del APK, generación activa en FluxShield → Rule version, estado del interruptor principal, modo de avance rápido y el texto de FluxShield → Actividad desde el inicio**. Dos equipos con el mismo APK pueden tener reglas distintas.

## Prioridad del bloqueo

Desde 0.1.24, al cambiar solo «Acelerar anuncios residuales», las opciones enviadas al motor deben ser idénticas, incluso tras reiniciar. Con FluxShield activo comprobar estas tres garantías en solicitudes y respuestas compatibles:

1. Mantener los bloqueos de red, incluido `initplayback` con los parámetros publicitarios de TV.
2. Mantener la marca `isInlinePlaybackNoAd` en `player`, `get_watch` y `reel/reel_item_watch`. Es siempre la primera forma; las de respaldo solo entran si el servidor la rechaza.
3. Eliminar la programación publicitaria de `player`, `reel/*`, `get_watch` y `navigation/resolve_url`, sin alterar licencias. El DRM limita la intervención sobre los formatos y la reproducción.

La aceleración solo actúa después, sobre anuncios visibles. Si reaparece publicidad, comprobar primero el ajuste guardado y la generación activa en el mismo equipo. En 0.1.23 el interruptor enviaba `ads.fast-forward` y permitía anuncios. El [contraste ADB](VALIDATION.md#residual-ad-playback) aisló ese cambio en dos vídeos, sin determinar cuánto aporta cada capa por separado.

Antes de publicar, ejecutar `npm run check`, `python3 tooling/test-native-java-logic.py` y `cargo test --locked --manifest-path engine/content-filter/Cargo.toml`. Verificar la actualización sobre una instalación con el ajuste activado. Una prueba del token antiguo en el motor comprueba compatibilidad, nunca autoriza volver a emitirlo desde el menú.

## Método: de la fuente a la TV

Así se recuperó el bloqueo en 0.1.24 y así se amplía. Cada paso deja algo comprobable, y no se pasa al siguiente sin él.

| Paso | Qué se hace | Dónde queda |
|---|---|---|
| 1. Fuente | Once listas de uAssets, EasyList y EasyPrivacy avisan de rutas y campos nuevos. Las capturas del cliente de TV y las pruebas ADB confirman cuáles existen ahí. | [Vigilancia de reglas](../tooling/fluxshield-upstream.mjs) y [evidencia](evidence) |
| 2. Decisión | Cada entrada se adopta, se declara cubierta o se rechaza con su motivo. No se copian listas ni guiones: se escribe una regla propia para la ruta de TV. | [Inventario](../engine/content-filter/upstream/youtube-rules.lock.json) |
| 3. Capa | Se elige la primera capa que lo resuelve (tabla siguiente). Si basta una regla de la gramática instalada, no se toca el código. | [Lista](../engine/content-filter/lists/default-rules.txt) o motor |
| 4. Prueba | Un caso con anuncio que falle antes y pase después, y uno legítimo que quede intacto byte a byte. | [Pruebas del motor](../engine/content-filter/src/lib.rs) |
| 5. Contraste | El motor y la lista anteriores se comparan con los nuevos sobre las mismas entradas. Solo puede cambiar lo que se quería cambiar. | [VALIDATION.md](VALIDATION.md) |
| 6. Coste | Se cuentan instrucciones y tamaño del módulo antes y después. Una librería se queda si aporta algo que las reglas usan. | [VALIDATION.md](VALIDATION.md) |
| 7. Entrega | Las reglas van por el canal firmado. El código va en un APK. | [Comprobaciones y entrega](#comprobaciones-y-entrega) |

Las capas actúan en este orden. Cada una cubre lo que se escapa de la anterior:

| Capa | Qué consigue | Alcance actual |
|---|---|---|
| 1. Red | La petición publicitaria no sale. | `initplayback` con `oad`, `player/ad_break`, `get_midroll_info` y dominios publicitarios. Tras ver un anuncio en pantalla, también el [inicio combinado](#cierre-del-inicio-combinado). |
| 2. Marca de la solicitud | El servidor recibe que la reproducción va sin anuncios. | `player`, `get_watch` y `reel/reel_item_watch`. Si el servidor rechaza la marca, [cambia de forma](#cambio-de-forma-al-pedir-el-vídeo). |
| 3. Poda de la respuesta | Los anuncios programados desaparecen antes de que la página los lea. | `player`, `get_watch`, `reel/*` y `navigation/resolve_url`. Las tarjetas, en Inicio, búsqueda, siguiente, guía y Shorts, también cuando ocupan solas un `richItemRenderer`, `richSectionRenderer` o `shelfRenderer`. |
| 4. Espera SABR | El vídeo no se queda parado por un anuncio que ya no está. | Respuestas de flujo de hasta 4096 bytes. Si no declaran su tamaño, solo las 32 primeras de cada reproducción (desde 0.1.27). |
| 5. Cosmética | Se ocultan restos visuales de la página. | Ajuste opcional. |
| 6. Fin del anuncio | Un anuncio que llega a la pantalla se lleva a su final: con su propia fuente de vídeo, o cosido dentro del vídeo si el reproductor lo declara. | Con `ad-showing` y FluxShield activo, sin ajuste aparte (desde 0.1.27). Ver [Anuncios que llegan a la pantalla](#anuncios-que-llegan-a-la-pantalla). |
| 7. Aceleración residual | Un anuncio unido al flujo pasa silenciado y acelerado. | Solo con `ad-showing`. Apagada por defecto. |

La prueba `packaged_rules_cover_every_reviewed_endpoint_and_key` cruza el inventario con la lista empaquetada: si una fuente añade una ruta o alguien retira una regla, falla y obliga a decidir.

**Telemetría: qué se corta y qué se deja.**

| Destino | Decisión |
|---|---|
| `log_event`, `api/stats/ads`, `ptracking`, `pagead`, `userpaneltv-pa` | Bloqueado. |
| `adtrafficquality.google`, `2mdn.net`, `adservice.google.*`, `google.*/pagead/`, `fcmatch`, `csi.gstatic.com` | Bloqueado desde la generación 1798122434. |
| `client_204`, `csi_204`, `gen_204`, `youtube.com/error_204`, `play.google.com/log`, `google-analytics.com`, `googletagmanager.com` | Bloqueado desde la generación 1798254701. `generate_204` comprueba la conexión y sigue permitido. Desde la generación 1798299516 también se cortan sin parámetros en la dirección, por ejemplo al enviarlos por POST. |
| `log_event` y `player/ad_break` en `youtubei.googleapis.com` | Bloqueado desde la generación 1798299516. Es la misma API en su dominio propio, que está exento del resto de reglas. |
| Identificador publicitario de Android | La página recibe un identificador a cero y el seguimiento limitado ([parche 0026](../engine/cobalt/patches/0026-no-engine-telemetry.patch)). Quitar el permiso solo bastaba desde Android 13: en versiones anteriores se entregaba el real. Requiere APK. |
| Informes de fallos de Cobalt a `clients2.google.com/cr/report` | No pasan por FluxShield: los envía un proceso nativo. El [parche 0016](../engine/cobalt/patches/0016-local-crash-reports.patch) los deja en el aparato. Requiere APK. |
| Informes de error de red del navegador (`gvt2.com` y similares) | Cobalt ya deniega su envío: no tiene gestor de permisos y Chromium los rechaza. Sin cambios. |
| Informes del navegador que piden los servidores (Reporting API y Network Error Logging) | Ya se denegaba su envío. El [parche 0027](../engine/cobalt/patches/0027-no-reporting-api.patch) los deja fuera del motor. Requiere APK. |
| Huella de compilación de la TV, versión de Google Play, tipo de Android TV y ámbito de certificación | Van en cabeceras `Sec-CH-UA-Co-*`. Cobalt las añadía a todas las conexiones seguras de la página. El [parche 0029](../engine/cobalt/patches/0029-client-hints-scope.patch) las limita a `youtube.com`, `googleapis.com`, `googlevideo.com` y `google.com`. No se retiran ahí: el código no dice qué decide YouTube con ellas. Requiere APK. |
| Librerías de Google Play (mensajes de texto, ubicación y su base común) | El [parche 0028](../engine/cobalt/patches/0028-no-google-play-services.patch) deja de enlazarlas. Requiere APK. |
| Métricas internas de Cobalt, y registros de fallos y bloqueos que la página puede pedir | El parche 0026 no se los entrega a la página, así que no importa adónde los enviara. Requiere APK. |
| Nombre del aparato y ámbito de certificación | Permitido: el primero identifica la TV al enlazar el móvil y el segundo forma parte del cliente certificado. |
| `api/stats/qoe` | Bloqueado desde la generación 1798308291. Informa del códec, el ancho de banda, los cortes y los errores de cada vídeo. |
| `play.googleapis.com/log`, `youtube.com/player_204`, `log_event` en `youtube.googleapis.com` | Bloqueado desde la misma generación. |
| Avisos de la política de seguridad de la página (`csp.withgoogle.com`, `youtube.com/cspreport`) | Bloqueado desde la misma generación. Van aparte de los informes del navegador y pueden describir elementos añadidos por la app. |
| Si Android cerró la app por falta de memoria en la sesión anterior | El parche 0026 responde siempre que no. Requiere APK. |
| `api/stats/playback`, `watchtime` | Permitido: son el historial y el punto donde se dejó el vídeo. Cortarlos los quita. |
| `api/stats/delayplay` | Permitido: repite el vídeo y la sesión que ya lleva `playback`, así que cortarlo no oculta nada. |
| `api/stats/atr` | Permitido: es la comprobación del cliente. Dos listas lo bloquearon en 2025, se relacionó con una caída de las visitas contadas a los canales y la regla se retiró. |
| `att/get`, `jnn-pa.googleapis.com`, `oauth2`, `accounts.google.com`, alta de Widevine en `www.googleapis.com` | Permitido: comprobación del cliente, inicio de sesión y licencias. |
| Sonda `*-panelresearch.googlevideo.com` | Permitida: su fallo es lo que inicia el registro en el panel, y ese registro sí está bloqueado. |

**Lo que envía VireoPlayTV por su cuenta.** Ninguna función envía estadísticas de uso.

| Función | Destino | Qué viaja |
|---|---|---|
| FluxSkip y FluxClarity | `sponsor.ajay.app`, `dearrow-thumb.ajay.app` | Sin cookies. Para segmentos y títulos, solo el principio de un resumen del identificador. Para una miniatura, el identificador del vídeo. |
| Reglas y actualizaciones | `raw.githubusercontent.com`, `api.github.com`, `github.com` | Descarga, sin identificador del aparato. |
| Copia de ajustes | Copia de seguridad de Android | Los ajustes de la app, si la TV tiene activada la copia. |

**De dónde sale cada decisión** (consultado el 2026-12-26).

| Dato | Fuente |
|---|---|
| `qoe` se puede cortar | [AdGuard, specific.txt](https://github.com/AdguardTeam/AdguardFilters/blob/683cb94391c5458c8c581b9acb6051d621570048/SpywareFilter/sections/specific.txt), línea 6321, lo bloquea en `youtube.com`. EasyPrivacy bloquea una de sus formas. [MediaServiceCore](https://github.com/yuliskov/MediaServiceCore/blob/4e0f0f40370836c3388721b7b781da6d5ece173b/youtubeapi/src/main/java/com/liskovsoft/youtubeapi/track/TrackingApi.java), usado en Android TV, solo envía `playback` y `watchtime` y mantiene el historial. |
| `player_204` y `play.googleapis.com/log` | AdGuard, misma revisión: `specific.txt`, línea 6324, y `mobile.txt`, líneas 1276 y 1277. |
| `playback` mantiene el historial | EasyPrivacy [retiró su regla](https://github.com/easylist/easylist/commit/b3e33b360dce8d4c79fd93879cce4f30cd285075) porque rompía el historial. |
| `atr` y las visitas | [Análisis de Jeff Geerling](https://www.jeffgeerling.com/blog/2025/digging-deeper-youtubes-view-count-discrepancy). EasyPrivacy conserva la regla comentada. |
| Avisos de la política de seguridad | Diseño propio. Ninguna lista revisada los nombra para YouTube y no se ha capturado su envío en una TV. |
| TizenTube y youtube-webos | Su código no corta ningún envío de telemetría: solo quitan anuncios de las respuestas. |

**Lo que no se hace y por qué.** No se bloquea `initplayback` sin `oad` de entrada: puede ser contenido. Solo se cierra si un anuncio llega a la pantalla. No se retienen todas las respuestas de vídeo sin longitud, solo las primeras de cada reproducción: hacerlo siempre obligaría a copiar todo el vídeo en la TV. No se recorta la espera en respuestas de más de 4096 bytes: ya traen vídeo, y ahí la espera es el ritmo normal de descarga, no la de un anuncio retirado. `adSlotRenderer` como miembro suelto se quita desde 0.1.27 con `!vf-prune-loose`: si define una tarjeta de una lista, se va la tarjeta entera. Los motores anteriores dejarían un objeto vacío, por eso leen esa línea como comentario. No se tocan `daiConfig` ni `adBreakHeartbeatParams`, que no programan por sí solos un anuncio que hayamos observado. Estos casos se reabren con una lectura de «Actividad» o una captura.

## Anuncios que llegan a la pantalla

Si un anuncio escapa a las capas de red, se distinguen los casos por la duración de la fuente que se está reproduciendo y por lo que declara el reproductor:

| Caso | Cómo se reconoce | Qué se hace |
|---|---|---|
| Anuncio con fuente propia | `ad-showing`, fuente de 180 segundos o menos y al menos 5 segundos más corta que el vídeo, según los datos del propio vídeo | Se salta al final del anuncio. Hasta 6 saltos por pausa. |
| Anuncio cosido por el servidor dentro del vídeo | `ad-showing`, el reproductor lo declara (`SSAP, AD`) con su posición y duración, y la fuente dura lo que el vídeo más el anuncio | Tras un segundo de comprobación se avanza justo lo que le queda al anuncio. Hasta 6 saltos por pausa. |
| Anuncio cosido sin esa declaración | `ad-showing` y falta alguno de esos datos | No se salta: se podría perder vídeo. Queda la aceleración residual, si está encendida. |

No se salta en contenido protegido, en directos ni cuando se desconoce la duración del vídeo. Un anuncio más largo que el vídeo tampoco se salta. El servidor puede contar el salto como anuncio no visto; no se ha medido si reacciona. Código: [stitched-ad-skipper.ts](../modules/playback/stitched-ad-skipper.ts).

**Por qué se espera un segundo en el anuncio cosido.** Tras un salto, el reproductor puede seguir informando del anuncio anterior. Saltar con ese dato quitaría vídeo. Por eso el inicio calculado del anuncio tiene que ser el mismo en dos lecturas separadas por un segundo de reproducción: un dato atrasado se queda quieto mientras el vídeo avanza, y no pasa la comprobación.

**Sin confirmar en TV.** La señal se ha visto usar en la web de escritorio. Si el reproductor de TV no ofrece `getProgressState` o la marca `SSAP, AD`, el anuncio sigue, igual que antes. El salto no evita que el servidor inserte el anuncio.

## Cierre del inicio combinado

`initplayback` puede traer la respuesta del reproductor dentro del flujo de vídeo. Ahí no llegan ni la marca (capa 2) ni la poda (capa 3). Si esa petición se rechaza, el cliente pide `player`, que sí pasa por ambas. Cuesta un viaje más al servidor en cada vídeo, así que no se cierra por defecto.

| Momento | Qué ocurre |
|---|---|
| Ningún anuncio en pantalla | Nada cambia y no se crea ningún temporizador. |
| Primera pausa publicitaria (`ad-showing`) con FluxShield activo | [stream-start-guard.ts](../modules/content/stream-start-guard.ts) envía la opción `ads.block-stream-start`. La regla `!vf-stream-start block if ads.block-stream-start` bloquea `initplayback` con `source=youtube` y `c=TVHTML5` en `googlevideo.com`. Vale desde el vídeo siguiente. |
| Un vídeo falla o no tiene metadatos en 15 segundos con la app visible | Se retira hasta reiniciar la app. |
| Tres pausas publicitarias más con la vía cerrada | Se retira: los anuncios llegan por otro sitio y el viaje extra no aporta nada. |

No es un ajuste y no se guarda en los del usuario. El registro local anota `ads.streamStart` con el estado y el motivo. El vídeo que revela el fallo puede tardar esos 15 segundos; los siguientes ya usan el camino normal. La regla llega por el canal firmado, pero solo actúa con un APK que la entienda.

## Cambio de forma al pedir el vídeo

El servidor puede dejar de aceptar una forma de pedir vídeo sin anuncios y seguir aceptando otra. La capa 2 tiene una lista ordenada y usa una en cada solicitud. **Solo entran campos que el cliente de YouTube para TV envía o que ya se usan con él**:

| Orden | Forma | Regla |
|---|---|---|
| 1 | `isInlinePlaybackNoAd: true` | `!vf-request no-ad-playback` |
| 2 | `lactMilliseconds` alto: espectador inactivo desde hace mucho | `!vf-request-fallback` |

**Cuándo cambia.** [rotation.rs](../engine/content-filter/src/rotation.rs) exige las dos señales en el mismo arranque: la respuesta del reproductor aún programa anuncios y, en los 10 segundos siguientes, el servidor impone una espera superior al tope de `!vf-sabr`. Con dos arranques así descarta la forma. Una señal suelta no cuenta: la poda ya quita la programación, y una espera puede ser el ritmo normal del vídeo.

**Cuándo descarta un respaldo.** Al primer `UNPLAYABLE`, `ERROR` o error HTTP. Ese arranque puede fallar; el siguiente ya usa otra forma. Agotada la lista, vuelve la primera y se queda hasta reiniciar la app o cargar reglas nuevas. Un vídeo no disponible también descarta el respaldo: se prefiere perderlo a repetir un fallo.

**Qué no cambia.** Mientras la primera forma funciona, las solicitudes son idénticas byte a byte a las de 0.1.26. Una cuenta sin anuncios no da la señal y nunca cambia. La poda, los bloqueos de red y el tope de espera siguen activos con cualquier forma.

**Ampliarla.** Una forma nueva que consista en un valor simple dentro de la solicitud se añade, se reordena o se retira con una regla firmada, sin APK. Los motores anteriores leen esas líneas como comentarios. Máximo ocho formas y 256 bytes por cambio. Lo que no se incluyó y su motivo está en [Origen de cada técnica](#origen-de-cada-técnica-y-cómo-repetir-la-revisión).

**Coste en ARMv7** (instrucciones emuladas, frente a 0.1.26). Marcar la solicitud: 37.800 a 38.300. Arranque completo con una respuesta de 198 KB: igual sin anuncios (1,45 millones) y 1,28 millones más con anuncios. Si la respuesta no trae nada que podar, no hay programación de anuncios y no se vuelve a leer. Solo se lee una segunda vez cuando la poda actuó o hay un respaldo en uso, una vez por reproducción. Agotada la lista, no se lee más.

**Qué puede detectar YouTube.** La página no ve funciones alteradas: FluxShield actúa en la red del motor y no toca `fetch`, `XMLHttpRequest` ni `JSON.parse`. El servidor sí puede notar que no se piden ni reproducen anuncios. Cambiar de forma no oculta eso; evita depender de un único campo.

## Origen de cada técnica y cómo repetir la revisión

Este es el único sitio donde se nombran las fuentes de esta capa. El código, las reglas nuevas, el menú y los commits describen lo que hace FluxShield, sin nombrar a otros proyectos. Se mantienen los avisos de licencia y los nombres de las listas que consulta la vigilancia automática. De las fuentes se toma el dato (campo, valor o señal); el código se escribe desde cero.

| Técnica | Dónde se obtuvo (consultado el 2026-12-26) | Qué hace la fuente | Cómo lo hacemos nosotros |
|---|---|---|---|
| Varias formas en orden | [uAssets, quick-fixes.txt](https://github.com/uBlockOrigin/uAssets/blob/5923f050f2111f345b3635afeefaf1c35ec585b2/filters/quick-fixes.txt), líneas 25 a 34; [AdGuard, specific.txt](https://github.com/AdguardTeam/AdguardFilters/blob/6e203489f2121393e3df23de6db6818b83a951ac/BaseFilter/sections/specific.txt), líneas 1082 a 1089 | Modifica la solicitud desde la página y prueba otra forma si el vídeo no abre. Excluye YouTube para TV. | Lista en las reglas firmadas; el cambio se hace en el proceso nativo, antes de enviar la solicitud. |
| Señal de rechazo: anuncios y espera | [Morphe, WebsiteSession.java](https://github.com/MorpheApp/morphe-patches/blob/99002f12e624a9003d5379faf25a22adb9d04aa1/extensions/shared-youtube/library/src/main/java/app/morphe/extension/shared/spoof/WebsiteSession.java), líneas 340 a 396 y 2379 a 2402 | Si el servidor retiene el vídeo por los anuncios, prueba la forma siguiente. | Se exigen las dos señales en el mismo arranque, dos veces, porque en TV no se ha medido cada una. |
| `isInlinePlaybackNoAd` | [uAssets, quick-fixes.txt](https://github.com/uBlockOrigin/uAssets/blob/5923f050f2111f345b3635afeefaf1c35ec585b2/filters/quick-fixes.txt), línea 98 (ahora comentada); [explicación del mecanismo](https://iter.ca/post/yt-adblock/) | La usó en escritorio y la retiró. | Sigue primera: es la que funciona en TV desde 0.1.24. |
| `lactMilliseconds` | Morphe, misma referencia (`AD_RULE_INACTIVE_USER`); AdGuard, línea 1119, en la web móvil. Base en TV: [MediaServiceCore](https://github.com/yuliskov/MediaServiceCore/blob/4e0f0f40370836c3388721b7b781da6d5ece173b/youtubeapi/src/test/resources/youtube-requests.http), líneas 515 y 1410, solicitudes de la app de TV de 2021 y 2023 | En web, pone la hora actual en milisegundos. El cliente de TV envía este campo en cada vídeo con su valor real. | Valor fijo de la misma magnitud, en la regla. Cambia el valor de un campo que el servidor ya espera de la TV. |
| Tarjeta publicitaria suelta | [VAG11TV, vag11.user.js](https://github.com/VAG11/VAG11TV) en `cobalt/`, rama principal | Borra `adSlotRenderer` a cualquier profundidad, también como miembro suelto, en Inicio de una TV real. | `!vf-prune-loose` en las reglas y retirada de la tarjeta completa en el motor nativo. |
| Anuncio con fuente propia | Diseño propio. [Explicación de los flujos separados](https://iter.ca/post/yt-adblock/) | Describe que anuncio y vídeo van en flujos distintos. | Salto al final según la duración, sin alterar funciones de la página. |
| Anuncio cosido: marca del reproductor | [uAssets, quick-fixes.txt](https://github.com/uBlockOrigin/uAssets/blob/335b4885bc2d6722572bcd7e91aa5f0534b3a69c/filters/quick-fixes.txt#L25), línea 25 | En escritorio, si `getStatsForNerds().debug_info` empieza por `SSAP, AD`, lleva el reproductor al final del anuncio. Se desactiva en YouTube para TV. | La misma marca, solo durante `ad-showing`. En vez de pedir una posición al reproductor se avanza lo que le queda al anuncio, para que un dato mal interpretado no salte más que eso. |
| Anuncio cosido: el tiempo del anuncio está dentro del elemento de vídeo | [AdGuard, specific.txt](https://github.com/AdguardTeam/AdguardFilters/blob/91f54ed43f0ec68367210843c35979d35b1449b9/BaseFilter/sections/specific.txt#L1075), línea 1075; [maze-utils](https://github.com/ajayyy/maze-utils/blob/6ed7bd71b64c14b1c94f634b6669f8be90f06af9/src/injected/document.ts#L397), línea 397 | Leen los tramos `ssap` que el reproductor guarda, sustituyendo `Array.prototype.push`. AdGuard salta al inicio del vídeo; maze-utils solo mide el desfase. | Se toma el dato, no el método: se exige que la fuente dure lo que el vídeo más el anuncio. No se altera ninguna función de la página. |
| Anuncio cosido: protocolo | [googlevideo, SabrStream.ts](https://github.com/LuanRT/googlevideo/blob/407a418cf23d2a17fb82d32ca3b04a8bc0521bb0/src/core/SabrStream.ts), parte `CUEPOINT_LIST` | Su propio reproductor declara al servidor los anuncios como limitados por el cliente. | No incluido: exigiría reescribir las solicitudes de vídeo en curso. |
| Anuncio cosido: clientes de TV | TizenTube, TizenTube Cobalt, NoTubeTV, VAG11TV, SmartTube y Morphe | No lo detectan ni lo saltan en lo revisado. | Queda además silencio y velocidad mientras dura `ad-showing`, opcional. |
| Formas nuevas de anuncio, Shorts y directos en las listas | [youtube-webos de NicholasBly, constants.js](https://github.com/NicholasBly/youtube-webos/blob/44e0d6a3d34b58634129b80b6825a2e8462f6934/src/features/adblock/constants.js), rama `test` | Quita en JavaScript las tarjetas con esos nombres. | Reglas de poda en el motor nativo desde la generación 1798316243. Anuncios siempre; Shorts, directos y estrenos según su opción. |
| Botones de gracias, compras e IA | [TizenTube, customUI.js](https://github.com/reisxd/TizenTube/blob/f99945a84ff767bf14ad8c1146e8e3fd49a3d628/mods/ui/customUI.js), líneas 120 a 145 | Los filtra al dibujar los controles. | Se quitan de la respuesta `next`, con la opción `clarity.player-extras`. |

### Funciones fuera del bloqueo

| Función | Dónde se obtuvo | Qué hace la fuente | Cómo lo hacemos nosotros |
|---|---|---|---|
| Seguir donde lo dejaste | [TizenTube, propuesta 781](https://github.com/reisxd/TizenTube/pull/781) | Guarda la posición en la TV. | [flux-resume.ts](../modules/playback/flux-resume.ts): 200 vídeos y 60 días como máximo; una vez por visita y solo si el reproductor empieza de cero. |
| Página al abrir | [TizenTube, ui.js](https://github.com/reisxd/TizenTube/blob/f99945a84ff767bf14ad8c1146e8e3fd49a3d628/mods/ui/ui.js), línea 233 | Envía una orden al arrancar. | [startup-choices.ts](../core/runtime/startup-choices.ts): cede ante un enlace, un vídeo o una tecla. |
| Entrar sin preguntar quién eres | [TizenTube, disableWhosWatching.js](https://github.com/reisxd/TizenTube/blob/f99945a84ff767bf14ad8c1146e8e3fd49a3d628/mods/ui/disableWhosWatching.js) | Adelanta la fecha del último aviso. | Mismo archivo: solo cambia registros que ya existen y los devuelve al apagar la opción. |
| Filas por adelantado | [youtube-webos de NicholasBly, rows-ahead.js](https://github.com/NicholasBly/youtube-webos/blob/44e0d6a3d34b58634129b80b6825a2e8462f6934/src/features/rows-ahead.js) | Sube el umbral con que el cliente pide más filas. | [client-environment.ts](../core/runtime/client-environment.ts): de 1 a 4, solo si el cliente envía un número menor. |
| Miniaturas más nítidas | [youtube-webos de webOS Brew, thumbnail-quality.ts](https://github.com/webosbrew/youtube-webos/blob/f1b3b72926bb0cc312b5ceddc6a5b8c8ca081914/src/thumbnail-quality.ts) | Cambia cada miniatura por `sddefault`. | [sharp-thumbnails.ts](../modules/interface/sharp-thumbnails.ts): cuatro descargas a la vez y sin repetir las que no existen. |
| Aviso de vídeo entero | [Interfaz de SponsorBlock](https://wiki.sponsor.ajay.app/w/API_Docs), acción `full` | Publica la etiqueta. | [smart-skip.ts](../modules/playback/smart-skip.ts): en la misma consulta, sin saltar nada. |
| Orden del siguiente vídeo | [SmartTube, SuggestionsController.java](https://github.com/yuliskov/SmartTube/blob/a71c1d78f14c9e8e9ab08a9efc76302b37e11633/common/src/main/java/com/liskovsoft/smartyoutubetv2/common/app/models/playback/controllers/SuggestionsController.java), `getNext`, y su [corrección de mixes](https://github.com/yuliskov/SmartTube/commit/ad1418b1c4cc45d6235002756bf36aaa24066997) del 2026-10-03 | Cola, mix, fila elegida y, al final, el relacionado de YouTube. TizenTube y las dos versiones de youtube-webos revisadas no sustituyen la elección de YouTube. | [channel-sequence.ts](../core/runtime/channel-sequence.ts): mismo orden; en un canal sigue además el resto de la página, y en Inicio y búsqueda se deja el relacionado. |
| Repetir vídeo, estado de la conexión | Diseño propio | | Repite sin que el reproductor vea el final. La conexión se lee de lo que ya se descarga, sin pruebas de velocidad. |

**Visto y no incluido.** `params` = `oAEBogYBLg` (uAssets, línea 27): se probó como tercera forma y se retiró el mismo día; es de la web de escritorio y ninguna de las solicitudes de TV revisadas lleva `params`. `eAFgAQ`: AdGuard corrige después un arranque silenciado (línea 1088). `adPlaybackContext.pyv`: Morphe documenta que la web de escritorio responde con un vídeo no reproducible. `clientScreen: CHANNEL`: ambas listas lo limitan al cliente web. [Reabrir el vídeo en una sesión nueva](https://github.com/brave/adblock-lists/blob/da2714a1d53221a6377a8e4c939291646dc26673/brave-unbreak.txt): la regla estaba desactivada en su propia lista y exigiría controlar el reproductor desde la página.

**Secuencia para la próxima revisión.**

1. Abrir cada fuente en su versión actual y compararla con la revisión enlazada. Buscar `SSAP`, `isInlinePlaybackNoAd`, `lactMilliseconds`, `params`, `adPlaybackContext` y `clientScreen`.
2. Anotar qué forma se añadió, se retiró o cambió de orden. Descartarla si el cliente de TV no envía ese campo y nadie la usa con él.
3. Leer «Formas de pedir vídeo sin anuncios rechazadas» en Actividad, en una TV real.
4. Probar la forma candidata la primera en una compilación de desarrollo: que el vídeo abra, suene, conserve sus calidades y guarde el historial.
5. Cambiar las líneas `!vf-request-fallback` y publicar una generación nueva. Solo hace falta un APK si la forma no es un valor simple.
6. Actualizar esta tabla con la revisión consultada y [VALIDATION.md](VALIDATION.md) con el resultado.

## Segundo servidor de vídeo

No es bloqueo, pero vive en el mismo paso nativo y solo actúa con FluxShield activo (desde 0.1.27, [parche 0033](../engine/cobalt/patches/0033-second-media-host.patch)). La dirección de cada vídeo nombra dos servidores.

| Situación | Qué ocurre |
|---|---|
| El servidor responde en menos de 2 segundos | Se pide una sola vez y sin cambios. |
| Rechaza la conexión o la corta antes de responder | Se pide enseguida al segundo servidor. |
| Lleva 2 segundos sin responder | Se pide también al segundo. Sigue el primero que conteste y se cancela el otro. |
| Fallan los dos | La página recibe el primer error, como antes. |
| Contestó el segundo | Durante 10 minutos se le pregunta primero a él. Se olvida al cerrar la app. |

Quedan fuera los directos, donde el servidor puede retener la respuesta hasta que exista el fragmento, las direcciones sin segundo servidor y la TV sin red. **Origen:** [SmartTube, GoogleVideoHosts.java](https://github.com/yuliskov/SmartTube/blob/a71c1d78f14c9e8e9ab08a9efc76302b37e11633/exoplayer-amzn-2.10.6/library/sabr/src/main/java/com/google/android/exoplayer2/source/sabr/GoogleVideoHosts.java), que documenta que el servidor no forma parte de la firma y cómo se forma la segunda dirección, y [DefaultSabrChunkSource.java](https://github.com/yuliskov/SmartTube/blob/a71c1d78f14c9e8e9ab08a9efc76302b37e11633/exoplayer-amzn-2.10.6/library/sabr/src/main/java/com/google/android/exoplayer2/source/sabr/DefaultSabrChunkSource.java), línea 1193, que cambia de servidor cuando no llega respuesta. El código es propio.

## Qué cambiar según el síntoma

| Síntoma | Primera comprobación | Código responsable |
|---|---|---|
| Anuncio antes del vídeo | Ver si se modifica la solicitud de reproducción y si la respuesta aún contiene una programación de anuncios | [Política de solicitudes](../engine/content-filter/src/request_policy.rs) y [filtrado JSON](../engine/content-filter/src/response.rs) |
| Vídeos que no abren y aparecen formas rechazadas en Actividad | Retirar la forma de respaldo con una generación nueva de reglas | [Reglas](../engine/content-filter/lists/default-rules.txt) y [cambio de forma](../engine/content-filter/src/rotation.rs) |
| Anuncio al avanzar o a mitad del vídeo | Comprobar el destino, tipo de recurso y parámetros de `initplayback`, `player/ad_break` y `get_midroll_info` | [Lista local](../engine/content-filter/lists/default-rules.txt) y [motor de red](../engine/content-filter/src/lib.rs) |
| Tarjetas, promociones o anuncios en Inicio, búsqueda o Shorts | Identificar el elemento en la respuesta y distinguirlo de una tarjeta normal. Comprobar por separado el filtrado visual opcional | [Reglas](../engine/content-filter/lists/default-rules.txt) y [CosmeticShield](../modules/content/cosmetic-shield.ts) |
| Anuncio integrado en el flujo de vídeo | Revisar el ajuste de aceleración residual y la clase `ad-showing` del reproductor asociado al vídeo | [Detección del anuncio](../modules/playback/stitched-ad-skipper.ts) y [sesión](../core/runtime/media-session-binding.ts) |
| Espera o pantalla negra | Separar la espera del protocolo SABR de los reintentos del decodificador, las licencias y los cambios de formato | [Política SABR](../engine/content-filter/src/stream_policy.rs), [selección de formatos](../engine/content-filter/src/codec.rs) y [registro de validación](VALIDATION.md) |
| El menú indica activo pero nada cambia | Leer la fila de actividad (sección siguiente). Revisar generación, carga de la lista, activación nativa y opciones enviadas por el menú | [Parche 0001](../engine/cobalt/patches/0001-vireoplay-content-engine.patch), [puente 0004](../engine/cobalt/patches/0004-vireoplay-runtime-bridge.patch) y [opciones](../modules/content/response-options.ts) |

## Qué dice la fila «Actividad desde el inicio»

Está en FluxShield, bajo «Versión de reglas». Suma lo ocurrido desde que se abrió la app y vuelve a cero al cerrarla. Son números en memoria: no guardan direcciones, títulos ni identificadores, y no se envían a ningún servicio. La página de YouTube puede leerlos por el puente local, igual que la generación. Ver un número confirma que FluxShield actuó sobre una petición o respuesta, no que hubiera un anuncio.

| Lectura | Qué revisar |
|---|---|
| Cero solicitudes revisadas | La interceptación no llega al servicio, o el interruptor nativo está apagado. |
| Solicitudes antes de cargar las reglas | Tráfico que pasó sin revisar durante el arranque. Si no deja de crecer, la lista no se cargó. |
| Cero modificadas tras reproducir varios vídeos | La marca de reproducción sin anuncios no se aplica: cuerpo distinto, otra ruta o motor sin reglas activas. |
| Cero limpiadas del reproductor, con anuncios en pantalla | Comprobar primero las respuestas omitidas. El contador por sí solo no identifica la vía de entrega. |
| Inicios de flujo permitidos | Solicitudes `initplayback` que ninguna regla bloqueó. Pueden llevar la respuesta del reproductor dentro del flujo, donde no llega el filtrado JSON. Si crece al ver un anuncio, la app cierra esa vía por sí sola: ver [Cierre del inicio combinado](#cierre-del-inicio-combinado). |
| Solicitudes de reproducción con un cuerpo no admitido | El cuerpo supera 256 KiB, no es un único bloque en memoria o va comprimido con gzip y no se pudo abrir. |
| Solicitudes de reproducción sin nada que cambiar | El cuerpo ya estaba marcado, no trae el contexto de reproducción o no es JSON legible, por ejemplo si va comprimido con otro método. |
| Servidores de vídeo sustituidos | Veces que el primer servidor no contestó y siguió el segundo. Requiere el parche 0033. |
| Esperas recortadas | Veces que `!vf-sabr` redujo una espera. Con cero y pantalla negra al empezar, mirar la fila siguiente. |
| Formas de pedir vídeo sin anuncios rechazadas | Con 1 está en uso la forma 2 y con 2 la forma 3. Con 3 se agotaron y volvió la primera. Si aparece a menudo, anotar el número y revisar el orden de las reglas. |
| Respuestas de vídeo sin longitud | Respuestas SABR que no declaran su tamaño. Desde 0.1.27 se comprueba la espera en las 32 primeras de cada reproducción; las demás pasan sin comprobar. |
| Pausas publicitarias en pantalla | Veces que el reproductor activó `ad-showing` durante la reproducción, con la aceleración encendida o apagada. Varios anuncios seguidos cuentan como una. Es el dato que confirma que un anuncio escapó. |
| Excepción antigua de filtrado | Debe valer cero desde 0.1.24. En clientes anteriores indicaba una excepción aplicable a la ruta, sin confirmar que hubiera publicidad. |
| Con error del servidor, en otro formato, demasiado grandes o ilegibles | Respuestas que una regla nombra y pasaron intactas. El motivo indica la ruta del código que hay que revisar. |

## Bloqueo y DRM

Decisión del propietario: FluxShield bloquea la publicidad igual en todo el contenido. El motor de red, el filtrado JSON y el filtrado visual no consultan si un título está protegido, y no se añaden excepciones ni ramas por DRM en ellos. La excepción de DRM cubre solo las intervenciones de reproducción: resolución, HDR, FPS, códec, audio y velocidad. Nació porque forzar formatos causaba pantallas negras, reinicios del decodificador y reproducción sin fin. La prueba `ad_removal_is_the_same_for_protected_and_clear_titles` fija esta separación.

## Cómo funciona

1. Cobalt intercepta las solicitudes con el cargador de red de Chromium. El servicio C++ carga las reglas empaquetadas y comparte el motor Rust mediante la [interfaz C](../engine/content-filter/include/content_filter.h). Java conserva el interruptor nativo. El [runtime](../core/runtime/tv-document.ts) lee ese estado al arrancar. La generación acredita qué reglas se cargaron. Para confirmar que actuaron hay que observar una petición o respuesta concreta.
2. El motor evalúa la URL, el origen y el tipo de recurso. La excepción general de Google Video protege el contenido legítimo. La regla específica de inicialización tiene prioridad. Comprueba los seis órdenes de `source=youtube`, `c=TVHTML5` y `oad` con cualquier valor: positivo, cero, vacío, lista o lista codificada. uBlock Origin tampoco mira el valor. Un nombre parecido, como `notoad`, no coincide.
3. Con FluxShield activo, `!vf-request` intenta marcar `isInlinePlaybackNoAd` en el contexto de reproducción de una solicitud a `player`, `get_watch` o `reel/reel_item_watch`. En las dos últimas el contexto puede ir dentro de `playerRequest`. `!vf-prune` elimina campos como `adPlacements`, `adSlots` y `playerAds` en las rutas configuradas. El analizador calcula los rangos antes de compactar el búfer. Avanza por el texto en palabras de memoria y solo compara las claves cuya longitud coincide con la de alguna regla; las pruebas `word_scan_stops_where_a_byte_scan_does` y `keys_whose_length_shares_a_bit_are_still_compared` fijan que decide lo mismo que byte a byte. Ante datos incompatibles o fuera de presupuesto se conserva la respuesta. Una regla para JSON no cubre automáticamente HTML, otros dominios ni una solicitud con otro cuerpo.
4. `!vf-sabr` limita determinadas esperas a 500 ms según la regla actual. No identifica anuncios. El filtrado cosmético oculta elementos de la página. FluxSkip gestiona segmentos comunitarios dentro del contenido y tiene su propio interruptor.
5. Con FluxShield activo, un anuncio con fuente propia se lleva a su final. **Acelerar anuncios residuales** está apagado por defecto. Desde 0.1.24 solo interviene si el reproductor señala un anuncio con `ad-showing`. Silencia e intenta 4× o 2×, oculta el indicador de velocidad y los avisos de salto propios durante la intervención y restaura el sonido y la velocidad que aún controla. En contenido protegido deja la velocidad al reproductor. El bloqueo sigue activo en ambos casos. FluxSkip espera la primera actualización de posición del contenido antes de ofrecer saltos o momentos destacados que sigan vigentes.
6. La selección de códec, HDR, calidad y audio sigue una ruta independiente. Conserva los formatos y las licencias protegidas. Una lista larga de formatos no demuestra DRM. No modifiques la gestión de claves ni bloquees el dominio completo de vídeo para corregir una regla.

## Dependencias y adaptaciones que hay que conservar

Las versiones siguientes corresponden a la revisión de la rama sobre 0.1.23. Para cualquier revisión posterior consulta los archivos enlazados.

| Componente | Referencia y función |
|---|---|
| Cobalt 27.lts.30, Chromium 138, NDK r28 | [Pin del motor](../engine/cobalt/upstream.lock) y [serie de parches](../engine/cobalt/patches/SERIES). Revisar juntos la carga nativa, los recursos del APK y el puente. El destino de publicación es `android-arm`, ABI `armeabi-v7a`. |
| Rust y motor de red | [Toolchain](../engine/content-filter/rust-toolchain.toml), [Cargo.toml](../engine/content-filter/Cargo.toml) y [Cargo.lock](../engine/content-filter/Cargo.lock). El paquete `adblock` 0.14.0 usa expresiones regulares completas. Desde la revisión posterior a 0.1.24, [domains.rs](../engine/content-filter/src/domains.rs) decide qué peticiones son del propio sitio, en lugar de incluir la lista mundial de sufijos de dominio (`addr`, `psl`, `psl-types`). Si algún día se filtran páginas de otros sitios, revisar esa decisión. La versión 0.1.20 usaba 0.13.10. |
| Adaptación local | [Comparador de dominios](../engine/content-filter/vendor/adblock/src/filters/network_matchers.rs). Comprueba el límite final del dominio para evitar coincidencias engañosas. Al actualizar compara el paquete oficial sin cambios y la copia local con los mismos casos positivos y negativos. Conserva el ajuste mientras falle el caso original. En la compilación de reglas, [el constructor](../engine/content-filter/vendor/adblock/src/filters/fb_builder.rs) reutiliza cadenas vacías según [el cambio #789](https://github.com/brave/adblock-rust/pull/789). Retira la adaptación cuando venga integrada y repite los casos de dominios vacíos. Revisa [licencias y procedencia](../THIRD_PARTY_NOTICES.md). |
| Integridad y datos | `sha2`, `ed25519-dalek`, `serde` y `serde_json`. Las claves públicas verifican el canal. Las claves privadas pertenecen al proceso de publicación. |
| Menú y reproducción | TypeScript, [configuración](../core/configuration/configuration-store.ts), [runtime](../core/runtime/vireoplay-runtime.ts) y [dependencias npm](../package-lock.json). El paquete JS se incluye en el APK. |

## Cómo revisar las fuentes de desarrollo

- [Vigilancia de versiones](../tooling/check-upstream-versions.py) e [inventario de dependencias](../tooling/development-sources.txt). Comparar el pin publicado de adblock-rust con `master` y la rama de versión configurada cuando exista. Si una rama desaparece tras una integración, comprobar el historial. Revisar también cambios de dominios, expresiones regulares, serialización y listas de sufijos. Para Cobalt usar [la revisión de parches](../tooling/check-upstream-fixes.py).
- [Vigilancia de reglas](../tooling/fluxshield-upstream.mjs). La tabla `SOURCES` identifica once entradas de uAssets, EasyList y EasyPrivacy. El filtro extrae las reglas que nombran a YouTube y las de los servidores publicitarios de Google que lo atienden, aunque la lista no nombre ningún sitio. Las listas que solo traen excepciones para otras webs quedan fuera. El motor de uBlock Origin sirve de referencia para estudiar cambios de sintaxis. El APK ejecuta el motor Rust local. Las listas de referencia no se descargan directamente en la TV. Los scripts externos se excluyen.
- Para cada cambio relevante registrar repositorio, rama, SHA, ruta, problema, evidencia y decisión en [VALIDATION.md](VALIDATION.md). Revisar el diff completo desde el último punto verificado. Una alerta automática solo identifica candidatos. Dejar constancia de fuentes inaccesibles y de revisiones parciales.
- Contrastar con las peticiones de TV y registrar cada decisión en el [inventario de reglas](../engine/content-filter/upstream/youtube-rules.lock.json). Una entrada marcada como cubierta necesita una prueba sobre la ruta exacta. Una regla de navegador de escritorio puede romper el inicio de sesión, las miniaturas o la reproducción en TV.

## Cómo aislar una regresión

1. Conserva los ajustes. Anota el paquete instalado, SHA del APK, versión, generación activa, equipo, salida HDMI, sesión, región y modo de FluxShield. El cambio del identificador anterior a `com.reiniertutoriales.vireoplaytv` creó dos instalaciones independientes. Iguala manualmente los ajustes antes de comparar.
2. Alterna ambas versiones en el mismo equipo con el mismo vídeo y punto de reproducción. Repite como invitado y con sesión. Registra oportunidades de anuncio, anuncios vistos, esperas, avance normal y errores. Una reproducción sin oferta publicitaria no acredita un bloqueo. Comprueba también un directo, una película protegida y después un vídeo normal.
3. Con una muestra anonimizada, reproduce la misma solicitud y respuesta en los dos motores. Cruza motor anterior y nuevo con lista anterior y nueva en pruebas locales. Si el resultado cambia solo al cambiar la lista, revisa las reglas. Si cambia con el motor, revisa la dependencia y la integración. Si empatan, investiga activación, datos de la sesión, formato de la respuesta y publicidad integrada. No instales listas antiguas a la fuerza en la TV.
4. Conserva solo el host, ruta, tipo de recurso, parámetros relevantes saneados y estructura JSON mínima. Excluye cookies, credenciales, URL firmadas, identificadores personales y datos de licencia. Añade una prueba que falle antes y pase después, junto a un caso legítimo que deba conservarse.
5. La 0.1.20 exige la cabecera `vireoflux-rules 1`. El canal publica `vireoplay-rules 1` desde la generación 1798025381, así que esa versión rechaza todo manifiesto posterior y se queda en la última generación que activó, como máximo 1798020780. Anota siempre la generación de cada equipo.
6. Para el ensayo 0.1.20 frente a 0.1.23, ambos motores bloquearon 8 de 10 muestras con la lista antigua y 10 con la nueva. Es cobertura de [peticiones de prueba](../engine/content-filter/tests/fixtures/network-coverage.tsv), no un porcentaje de anuncios reales. El orden de parámetros fallaba en ambas versiones. La causa de la diferencia observada en TV sigue abierta. Véanse la [captura anterior](evidence/2026-12-22-fluxshield-live-rule-audit.md) y los resultados en [VALIDATION.md](VALIDATION.md).

## Comprobaciones y entrega

Desde la raíz, con las herramientas fijadas por el proyecto y el NDK r28 en `ANDROID_NDK_HOME`:

```sh
node tooling/fluxshield-upstream.mjs check
npm run check
(
  cd engine/content-filter &&
  cargo fmt --check &&
  cargo clippy --locked --all-targets -- -D warnings &&
  cargo test --locked &&
  cargo test --release --locked
)
python3 tooling/test-codec-preference.py
python3 tooling/test-content-engine-service.py
python3 tooling/test-media-host-fallback.py
bash tooling/check-content-filter-android.sh "$ANDROID_NDK_HOME" armeabi-v7a
```

| Cambio | Cómo llega a la TV |
|---|---|
| Reglas compatibles con la gramática instalada | Actualizar la [lista](../engine/content-filter/lists/default-rules.txt), su SHA-256 y el [manifiesto](../engine/content-filter/lists/default-rules.manifest) con generación superior. Revisar el inventario y pasar las pruebas. Tras integrar en main, [el workflow de reglas](../.github/workflows/rules-release.yml) firma y publica con la aprobación correspondiente. Confirmar la generación activa en TV. |
| Rust, Java, C++, puente, bundle TypeScript o nueva gramática | Compilar y validar un APK ARMv7 con el código actualizado. Un cambio de reglas compatible se puede distribuir por separado. |
| Solo documentación | Ejecutar `npm run verify:docs`. No requiere APK ni publicación de reglas. |

Para corregir una lista publicada, prepara una generación superior con las últimas reglas buenas. El canal rechaza retrocesos. Conserva la sesión al verificar la actualización. El servicio comprueba el canal al volver al primer plano cuando corresponde y periódicamente mientras está visible y habilitado. Consulta [ADR 0003](adr/0003-fluxshield-shared-module.md), [ADR 0004](adr/0004-fluxshield-signed-rule-channel.md), [ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md) y [ADR 0006](adr/0006-fluxshield-upstream-rule-watch.md) para los contratos del motor y del canal.

## Actualización desde 0.1.23

El ajuste guardado `fastForwardPlayerAds` sigue en el menú. El módulo deja de enviar `ads.fast-forward` y el puente Android descarta esa entrada al restaurar opciones antes de la primera solicitud. Mantener el resto de opciones, incluidos los canales ocultos. Las listas firmadas conservan la condición para clientes antiguos. La corrección requiere actualizar el APK.

Si aparece pantalla negra, comparar temporalmente con el interruptor principal apagado, recuperar su estado y anotar generación, ruta, demora y actividad. Esa prueba desactiva el filtro completo. La aceleración residual ya no recupera los anuncios programados. Véase [contraste en TV](VALIDATION.md#residual-ad-playback).
