# FluxShield en VireoPlayTV

Guía de mantenimiento y diagnóstico para Android TV ARMv7. Si reaparecen anuncios, empieza por anotar **versión del APK, generación activa en FluxShield → Rule version, estado del interruptor principal, modo de avance rápido y el texto de FluxShield → Actividad desde el inicio**. Dos equipos con el mismo APK pueden tener reglas distintas.

## Prioridad del bloqueo

Desde 0.1.24, al cambiar solo «Acelerar anuncios residuales», las opciones enviadas al motor deben ser idénticas, incluso tras reiniciar. Con FluxShield activo comprobar estas tres garantías en solicitudes y respuestas compatibles:

1. Mantener los bloqueos de red, incluido `initplayback` con los parámetros publicitarios de TV.
2. Mantener la marca `isInlinePlaybackNoAd` en `player`.
3. Eliminar la programación publicitaria de `player`, `reel/*` y `get_watch`, sin alterar licencias. El DRM limita la intervención sobre los formatos y la reproducción.

La aceleración solo actúa después, sobre anuncios visibles. Si reaparece publicidad, comprobar primero el ajuste guardado y la generación activa en el mismo equipo. En 0.1.23 el interruptor enviaba `ads.fast-forward` y permitía anuncios. El [contraste ADB](VALIDATION.md#residual-ad-playback) aisló ese cambio en dos vídeos, sin determinar cuánto aporta cada capa por separado.

Antes de publicar, ejecutar `npm run check`, `python3 tooling/test-native-java-logic.py` y `cargo test --locked --manifest-path engine/content-filter/Cargo.toml`. Verificar la actualización sobre una instalación con el ajuste activado. Una prueba del token antiguo en el motor comprueba compatibilidad, nunca autoriza volver a emitirlo desde el menú.

## Qué cambiar según el síntoma

| Síntoma | Primera comprobación | Código responsable |
|---|---|---|
| Anuncio antes del vídeo | Ver si se modifica la solicitud de reproducción y si la respuesta aún contiene una programación de anuncios | [Política de solicitudes](../engine/content-filter/src/request_policy.rs) y [filtrado JSON](../engine/content-filter/src/response.rs) |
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
| Cero modificadas tras reproducir varios vídeos | La marca de reproducción sin anuncios no se aplica: cuerpo distinto, otra ruta como `get_watch` o motor sin reglas activas. |
| Cero limpiadas del reproductor, con anuncios en pantalla | Comprobar primero las respuestas omitidas. El contador por sí solo no identifica la vía de entrega. |
| Inicios de flujo permitidos | Solicitudes `initplayback` que ninguna regla bloqueó. Pueden llevar la respuesta del reproductor dentro del flujo, donde no llega el filtrado JSON. Si crece al ver un anuncio, capturar esa solicitud antes de proponer una regla: también puede ser contenido. |
| Solicitudes de reproducción por otra ruta | Llegaron por `get_watch` o `reel/reel_item_watch`, que `!vf-request` no marca. Si aparecen junto a anuncios, estudiar la marca en esa ruta. |
| Solicitudes de reproducción con un cuerpo no admitido | El cuerpo supera 64 KiB o no es un único bloque en memoria. |
| Solicitudes de reproducción sin nada que cambiar | El cuerpo ya estaba marcado, no trae el contexto de reproducción o no es JSON legible, por ejemplo si va comprimido. |
| Esperas recortadas | Veces que `!vf-sabr` redujo una espera. Con cero y pantalla negra al empezar, mirar la fila siguiente. |
| Respuestas de vídeo sin longitud | Respuestas SABR que no declaran su tamaño: pasan sin comprobar la espera. |
| Pausas publicitarias en pantalla | Veces que el reproductor activó `ad-showing` durante la reproducción, con la aceleración encendida o apagada. Varios anuncios seguidos cuentan como una. Es el dato que confirma que un anuncio escapó. |
| Excepción antigua de filtrado | Debe valer cero desde 0.1.24. En clientes anteriores indicaba una excepción aplicable a la ruta, sin confirmar que hubiera publicidad. |
| Con error del servidor, en otro formato, demasiado grandes o ilegibles | Respuestas que una regla nombra y pasaron intactas. El motivo indica la ruta del código que hay que revisar. |

## Bloqueo y DRM

Decisión del propietario: FluxShield bloquea la publicidad igual en todo el contenido. El motor de red, el filtrado JSON y el filtrado visual no consultan si un título está protegido, y no se añaden excepciones ni ramas por DRM en ellos. La excepción de DRM cubre solo las intervenciones de reproducción: resolución, HDR, FPS, códec, audio y velocidad. Nació porque forzar formatos causaba pantallas negras, reinicios del decodificador y reproducción sin fin. La prueba `ad_removal_is_the_same_for_protected_and_clear_titles` fija esta separación.

## Cómo funciona

1. Cobalt intercepta las solicitudes con el cargador de red de Chromium. El servicio C++ carga las reglas empaquetadas y comparte el motor Rust mediante la [interfaz C](../engine/content-filter/include/content_filter.h). Java conserva el interruptor nativo. El [runtime](../core/runtime/tv-document.ts) lee ese estado al arrancar. La generación acredita qué reglas se cargaron. Para confirmar que actuaron hay que observar una petición o respuesta concreta.
2. El motor evalúa la URL, el origen y el tipo de recurso. La excepción general de Google Video protege el contenido legítimo. La regla específica de inicialización tiene prioridad. Comprueba los seis órdenes de `source=youtube`, `c=TVHTML5` y `oad` con cualquier valor: positivo, cero, vacío, lista o lista codificada. uBlock Origin tampoco mira el valor. Un nombre parecido, como `notoad`, no coincide.
3. Con FluxShield activo, `!vf-request` intenta marcar `isInlinePlaybackNoAd` en el contexto de reproducción de una solicitud compatible. `!vf-prune` elimina campos como `adPlacements`, `adSlots` y `playerAds` en las rutas configuradas. El analizador calcula los rangos antes de compactar el búfer. Avanza por el texto en palabras de memoria y solo compara las claves cuya longitud coincide con la de alguna regla; las pruebas `word_scan_stops_where_a_byte_scan_does` y `keys_whose_length_shares_a_bit_are_still_compared` fijan que decide lo mismo que byte a byte. Ante datos incompatibles o fuera de presupuesto se conserva la respuesta. Una regla para JSON no cubre automáticamente HTML, otros dominios ni una solicitud con otro cuerpo.
4. `!vf-sabr` limita determinadas esperas a 500 ms según la regla actual. No identifica anuncios. El filtrado cosmético oculta elementos de la página. FluxSkip gestiona segmentos comunitarios dentro del contenido y tiene su propio interruptor.
5. **Acelerar anuncios residuales** está apagado por defecto. Desde 0.1.24 solo interviene si el reproductor señala un anuncio con `ad-showing`. Silencia e intenta 4× o 2×, oculta el indicador de velocidad y los avisos de salto propios durante la intervención y restaura el sonido y la velocidad que aún controla. En contenido protegido deja la velocidad al reproductor. El bloqueo sigue activo en ambos casos. FluxSkip espera la primera actualización de posición del contenido antes de ofrecer saltos o momentos destacados que sigan vigentes.
6. La selección de códec, HDR, calidad y audio sigue una ruta independiente. Conserva los formatos y las licencias protegidas. Una lista larga de formatos no demuestra DRM. No modifiques la gestión de claves ni bloquees el dominio completo de vídeo para corregir una regla.

## Dependencias y adaptaciones que hay que conservar

Las versiones siguientes corresponden a la revisión de la rama sobre 0.1.23. Para cualquier revisión posterior consulta los archivos enlazados.

| Componente | Referencia y función |
|---|---|
| Cobalt 27.lts.30, Chromium 138, NDK r28 | [Pin del motor](../engine/cobalt/upstream.lock) y [serie de parches](../engine/cobalt/patches/SERIES). Revisar juntos la carga nativa, los recursos del APK y el puente. El destino de publicación es `android-arm`, ABI `armeabi-v7a`. |
| Rust y motor de red | [Toolchain](../engine/content-filter/rust-toolchain.toml), [Cargo.toml](../engine/content-filter/Cargo.toml) y [Cargo.lock](../engine/content-filter/Cargo.lock). El paquete `adblock` 0.14.0 usa resolución de dominios integrada y expresiones regulares completas. La versión 0.1.20 usaba 0.13.10. |
| Adaptación local | [Comparador de dominios](../engine/content-filter/vendor/adblock/src/filters/network_matchers.rs). Comprueba el límite final del dominio para evitar coincidencias engañosas. Al actualizar compara el paquete oficial sin cambios y la copia local con los mismos casos positivos y negativos. Conserva el ajuste mientras falle el caso original. En la compilación de reglas, [el constructor](../engine/content-filter/vendor/adblock/src/filters/fb_builder.rs) reutiliza cadenas vacías según [el cambio #789](https://github.com/brave/adblock-rust/pull/789). Retira la adaptación cuando venga integrada y repite los casos de dominios vacíos. Revisa [licencias y procedencia](../THIRD_PARTY_NOTICES.md). |
| Integridad y datos | `sha2`, `ed25519-dalek`, `serde` y `serde_json`. Las claves públicas verifican el canal. Las claves privadas pertenecen al proceso de publicación. |
| Menú y reproducción | TypeScript, [configuración](../core/configuration/configuration-store.ts), [runtime](../core/runtime/vireoplay-runtime.ts) y [dependencias npm](../package-lock.json). El paquete JS se incluye en el APK. |

## Cómo revisar las fuentes de desarrollo

- [Vigilancia de versiones](../tooling/check-upstream-versions.py) e [inventario de dependencias](../tooling/development-sources.txt). Comparar el pin publicado de adblock-rust con `master` y la rama de versión configurada cuando exista. Si una rama desaparece tras una integración, comprobar el historial. Revisar también cambios de dominios, expresiones regulares, serialización y listas de sufijos. Para Cobalt usar [la revisión de parches](../tooling/check-upstream-fixes.py).
- [Vigilancia de reglas](../tooling/fluxshield-upstream.mjs). La tabla `SOURCES` identifica ocho entradas de uAssets, EasyList y EasyPrivacy. El motor de uBlock Origin sirve de referencia para estudiar cambios de sintaxis. El APK ejecuta el motor Rust local. Las listas de referencia no se descargan directamente en la TV. Los scripts externos se excluyen.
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
