/**
 * FluxUI text catalog. English is the source language; Spanish ships in the bundle.
 * The active language follows the `ui.locale` setting, or the TV system language when it is `auto`.
 */
export type FluxLocale = 'en' | 'es';

const EN = {
  'panel.title': 'VireoFlux TV',
  'panel.label': 'VireoFlux TV settings',
  'panel.actionFailed': 'Could not apply this action. Try again.',
  'dependency.shield': 'Requires FluxShield',
  'dependency.skip': 'Requires Skip segments',
  'skip.inactive': 'Turn on to apply the categories below',
  'dependency.clarity': 'Requires Clear titles',
  'dependency.captions': 'Requires Captions',
  'dependency.speed': 'Requires Custom speed',
  'dependency.display': 'Requires Match frame rate',
  'dependency.clock': 'Requires Clock',
  'panel.hintMenu': 'OK to open  ·  Back to close',
  'panel.hintPage': 'OK to change  ·  ◀ ▶ to adjust  ·  Back to return',
  'panel.hintToggle': 'OK to change  ·  Back to return',
  'status.on': 'On',
  'status.off': 'Off',
  'page.Protection': 'Ad blocking',
  'page.Playback': 'Speed and pitch',
  'page.Discovery': 'Find less played videos',
  'discover.query': 'new music releases',
  'discover.searchFailed': 'Could not open search',
  'discover.started': 'Starting mix ({count})',
  'discover.pending': 'Finish your queue first or add discoveries to it',
  'discover.disabled': 'Turn on local playback history first',
  'discover.empty': 'No fresh videos here. Try another row or search',
  'discover.playing': 'Opening a discovery',
  'discover.failed': 'Could not open the video',
  'discover.full': 'Queue full',
  'discover.added': 'Added to the queue ({count})',
  'discover.cleared': 'Discovery history cleared',
  'discover.clearFailed': 'Could not clear saved history',
  'page.Audio': 'Tracks, channels and bitrate',
  'page.Video': 'Quality and codec',
  'page.Skip': 'Segment skipping',
  'page.Clarity': 'Clear titles and thumbnails',
  'page.Display': 'Frame rate and picture-in-picture',
  'page.Captions': 'Subtitle style and size',
  'page.Interface': 'AMOLED theme, clock and motion',
  'page.Updates': 'Official releases',
  'page.Support': 'Donate and source code',
  'value.auto': 'Auto',
  'value.screen': 'Screen max',
  'value.2160p-hdr': '4K HDR (2160p)',
  'value.2160p': '4K (2160p)',
  'value.1440p': '2K (1440p)',
  'value.1080p': 'Full HD (1080p)',
  'value.720p': 'HD (720p)',
  'value.stereo': 'Stereo',
  'value.highest': 'Highest',
  'value.lowest': 'Lowest',
  'value.opus': 'Opus',
  'value.aac': 'AAC',
  'value.ac3': 'AC-3',
  'value.eac3': 'E-AC-3',
  'value.es': 'Español',
  'value.en': 'English',
  'value.pt': 'Português',
  'value.fr': 'Français',
  'value.it': 'Italiano',
  'value.de': 'Deutsch',
  'value.ja': '日本語',
  'audio.available': '{total} offered: {formats}',
  'audio.unknown': 'No channel data for this video',
  'value.manual': 'Ask',
  'value.off': 'Off',
  'hud.pending': 'Queued: {total}',
  'skip.channelLimit': 'Limit of {max} channel exceptions reached',
  'hud.queue': 'Queue {position}/{total}',
  'hud.frameRate': '{fps} fps',
  'toast.frameRateBlocked': 'To switch the TV to {fps} fps, set Match content frame rate to Always in the TV display settings',
  'toast.frameRateNotSeamless': 'This TV cannot switch to {fps} fps without a brief blank. Turn off Seamless switches only to switch',
  'toast.skipRestored': 'Skipped segment restored',
  'toast.queueAdded': 'Added to queue ({count})',
  'toast.queueNext': 'Playing next from queue',
  'toast.update': 'VireoFlux TV {version} available',
  'skip.prompt': 'Skip {category}',
  'pip.entered': 'Picture-in-picture on',
  'pip.exited': 'Picture-in-picture off',
  'pip.unsupported': 'Picture-in-picture is not available on this TV',
  'pip.no-video': 'Start a video to use picture-in-picture',
  'pip.failed': 'Picture-in-picture could not start',
  'toast.seekPercent': 'Jumped to {percent}%',
  'dim.unavailable': 'The screen cannot be turned off here',
  'share.caption': 'Scan to open this video on your phone',
  'share.noVideo': 'Start a video to share it',
  'share.unavailable': 'Sharing is not available on this TV',
  'support.donateCaption': 'Scan to support VireoFlux TV with PayPal',
  'support.repositoryCaption': 'Scan to open the source code and releases',
  'vault.restored': 'Previous settings restored',
  'vault.noBackup': 'No previous settings saved',
  'vault.reset': 'Settings reset. Restore brings them back',
  'channel.unknown': 'Start a video to choose this channel',
  'skip.channelExempt': 'No segments skipped on this channel',
  'skip.channelIncluded': 'Segments skipped on this channel again',
  'skip.savedTime': '{minutes} min {seconds} s saved since the app started',
  'speed.channelSaved': '{rate}x remembered for this channel',
  'update.upToDate': 'VireoFlux TV {version} is up to date',
  'update.checking': 'Checking for updates…',
  'update.installOffered': 'VireoFlux TV {version} is available. If the installer prompt does not open, try again.',
  'update.available': 'VireoFlux TV {version} available on GitHub. Installed version {installed}',
  'update.noCompatibleApk': 'VireoFlux TV {version} is available, but there is no compatible APK for this installation',
  'playback.infoShown': 'Playback info shown',
  'playback.sizes': 'TV output {lines} lines · Video {size}',
  'toast.originalAudio': 'Original audio',
  'playback.infoHidden': 'Playback info hidden',
  'playback.infoUnavailable': 'Playback info is available during playback',
  'channel.hidden': 'Channel hidden. Lists change when they reload',
  'channel.hiddenNeedsShield': 'Channel hidden. Turn on FluxShield to apply it',
  'channel.shown': 'Channel shown again',
  'channel.hiddenLimit': 'Up to {max} channels can be hidden',
  'channel.hiddenCleared': '{count} hidden channels shown again',
  'channel.noneHidden': 'No channels are hidden',
  'rules.generation': 'FluxShield rules: generation {generation}',
  'rules.packaged': 'FluxShield rules: the ones packaged in the app',
  'rules.notLoaded': 'FluxShield rules are not loaded',
  'update.failed': 'Could not check for updates. Installed version {version}',
  'update.unknownVersion': 'The installed version is unknown, so updates cannot be checked',
  'update.disabled': 'Turn on update notices to check for updates',
  'speed.channelCleared': 'This channel uses the default speed again',
  'menu.next': 'Next in queue',
  'menu.undoSkip': 'Undo skip',
  'menu.settings': 'VireoFlux TV',
  'menu.playNext': 'Play next',
  'menu.enqueue': 'Add to queue',
} as const;

export type FluxMessageKey = keyof typeof EN;

const ES: Record<FluxMessageKey, string> = {
  'panel.title': 'VireoFlux TV',
  'panel.label': 'Ajustes de VireoFlux TV',
  'panel.actionFailed': 'No se pudo aplicar esta acción. Vuelve a intentarlo.',
  'dependency.shield': 'Requiere FluxShield',
  'dependency.skip': 'Requiere Saltar segmentos',
  'skip.inactive': 'Activa para aplicar las categorías de abajo',
  'dependency.clarity': 'Requiere Títulos claros',
  'dependency.captions': 'Requiere Subtítulos',
  'dependency.speed': 'Requiere Velocidad personalizada',
  'dependency.display': 'Requiere Ajustar frecuencia',
  'dependency.clock': 'Requiere Reloj',
  'panel.hintMenu': 'OK para abrir  ·  Atrás para cerrar',
  'panel.hintPage': 'OK para cambiar  ·  ◀ ▶ para ajustar  ·  Atrás para volver',
  'panel.hintToggle': 'OK para cambiar  ·  Atrás para volver',
  'status.on': 'Activado',
  'status.off': 'Desactivado',
  'page.Protection': 'Bloqueo de anuncios',
  'page.Playback': 'Velocidad y tono',
  'page.Discovery': 'Vídeos menos vistos',
  'discover.query': 'nuevos lanzamientos musicales',
  'discover.searchFailed': 'No se pudo abrir la búsqueda',
  'discover.started': 'Iniciando mezcla ({count})',
  'discover.pending': 'Termina la cola o añade descubrimientos al final',
  'discover.disabled': 'Activa primero el historial local',
  'discover.empty': 'Sin novedades aquí. Prueba otra fila o una búsqueda',
  'discover.playing': 'Abriendo un descubrimiento',
  'discover.failed': 'No se pudo abrir el vídeo',
  'discover.full': 'Cola llena',
  'discover.added': 'Añadidos a la cola ({count})',
  'discover.cleared': 'Historial de descubrimientos borrado',
  'discover.clearFailed': 'No se pudo borrar el historial guardado',
  'page.Audio': 'Pistas, canales y bitrate',
  'page.Video': 'Calidad y códec',
  'page.Skip': 'Salto de segmentos',
  'page.Clarity': 'Títulos y miniaturas claros',
  'page.Display': 'Frecuencia y PiP',
  'page.Captions': 'Estilo y tamaño de subtítulos',
  'page.Interface': 'Tema AMOLED, reloj y movimiento',
  'page.Updates': 'Versiones oficiales',
  'page.Support': 'Donar y código fuente',
  'value.auto': 'Automático',
  'value.screen': 'Máxima de pantalla',
  'value.2160p-hdr': '4K HDR (2160p)',
  'value.2160p': '4K (2160p)',
  'value.1440p': '2K (1440p)',
  'value.1080p': 'Full HD (1080p)',
  'value.720p': 'HD (720p)',
  'value.stereo': 'Estéreo',
  'value.highest': 'Máximo',
  'value.lowest': 'Mínimo',
  'value.opus': 'Opus',
  'value.aac': 'AAC',
  'value.ac3': 'AC-3',
  'value.eac3': 'E-AC-3',
  'value.es': 'Español',
  'value.en': 'English',
  'value.pt': 'Português',
  'value.fr': 'Français',
  'value.it': 'Italiano',
  'value.de': 'Deutsch',
  'value.ja': '日本語',
  'audio.available': '{total} disponibles: {formats}',
  'audio.unknown': 'Sin datos de canales para este vídeo',
  'value.manual': 'Preguntar',
  'value.off': 'Desactivado',
  'hud.pending': 'En espera: {total}',
  'skip.channelLimit': 'Límite de {max} excepciones de canal alcanzado',
  'hud.queue': 'Cola {position}/{total}',
  'hud.frameRate': '{fps} fps',
  'toast.frameRateBlocked': 'Para que la TV cambie a {fps} fps, elige Siempre en la opción de ajustar la frecuencia de fotogramas del contenido de los ajustes de pantalla de la TV',
  'toast.frameRateNotSeamless': 'Esta TV no puede cambiar a {fps} fps sin un corte breve. Desactiva Solo cambios sin corte para que cambie',
  'toast.skipRestored': 'Segmento restaurado',
  'toast.queueAdded': 'Añadido a la cola ({count})',
  'toast.queueNext': 'Reproduciendo lo siguiente de la cola',
  'toast.update': 'VireoFlux TV {version} disponible',
  'skip.prompt': 'Saltar {category}',
  'pip.entered': 'Imagen en imagen activada',
  'pip.exited': 'Imagen en imagen desactivada',
  'pip.unsupported': 'Imagen en imagen no está disponible en este televisor',
  'pip.no-video': 'Reproduce un video para usar imagen en imagen',
  'pip.failed': 'No se pudo iniciar imagen en imagen',
  'toast.seekPercent': 'Salto al {percent}%',
  'dim.unavailable': 'No se puede apagar la pantalla aquí',
  'share.caption': 'Escanea para abrir este video en tu teléfono',
  'share.noVideo': 'Reproduce un video para compartirlo',
  'share.unavailable': 'Compartir no está disponible en esta TV',
  'support.donateCaption': 'Escanea para apoyar VireoFlux TV con PayPal',
  'support.repositoryCaption': 'Escanea para abrir el código fuente y las versiones',
  'vault.restored': 'Ajustes anteriores restaurados',
  'vault.noBackup': 'No hay ajustes anteriores guardados',
  'vault.reset': 'Ajustes restablecidos. Restaurar los recupera',
  'channel.unknown': 'Reproduce un video para elegir este canal',
  'skip.channelExempt': 'Sin saltos en este canal',
  'skip.channelIncluded': 'Este canal vuelve a saltar segmentos',
  'skip.savedTime': '{minutes} min {seconds} s ahorrados desde que se abrió la app',
  'speed.channelSaved': '{rate}x recordada para este canal',
  'update.upToDate': 'VireoFlux TV {version} está actualizado',
  'update.checking': 'Buscando actualizaciones…',
  'update.installOffered': 'VireoFlux TV {version} disponible. Si no aparece el diálogo, vuelve a intentarlo.',
  'update.available': 'VireoFlux TV {version} disponible en GitHub. Versión instalada {installed}',
  'update.noCompatibleApk': 'VireoFlux TV {version} está disponible, pero no hay un APK compatible con esta instalación',
  'playback.infoShown': 'Información de reproducción visible',
  'playback.sizes': 'Salida TV {lines} líneas · Vídeo {size}',
  'toast.originalAudio': 'Audio original',
  'playback.infoHidden': 'Información de reproducción oculta',
  'playback.infoUnavailable': 'La información está disponible durante la reproducción',
  'channel.hidden': 'Canal oculto. Las listas cambian al recargarse',
  'channel.hiddenNeedsShield': 'Canal oculto. Activa FluxShield para aplicarlo',
  'channel.shown': 'El canal vuelve a mostrarse',
  'channel.hiddenLimit': 'Se pueden ocultar hasta {max} canales',
  'channel.hiddenCleared': '{count} canales ocultos vuelven a mostrarse',
  'channel.noneHidden': 'No hay canales ocultos',
  'rules.generation': 'Reglas de FluxShield: generación {generation}',
  'rules.packaged': 'Reglas de FluxShield: las incluidas en la app',
  'rules.notLoaded': 'Las reglas de FluxShield no están cargadas',
  'update.failed': 'No se pudo buscar actualizaciones. Versión instalada {version}',
  'update.unknownVersion': 'La versión instalada es desconocida, así que no se pueden buscar actualizaciones',
  'update.disabled': 'Activa los avisos de actualización para buscar actualizaciones',
  'speed.channelCleared': 'Este canal vuelve a la velocidad predeterminada',
  'menu.next': 'Siguiente en la cola',
  'menu.undoSkip': 'Deshacer salto',
  'menu.settings': 'VireoFlux TV',
  'menu.playNext': 'Reproducir a continuación',
  'menu.enqueue': 'Añadir a la cola',
};

const CATALOG: Record<FluxLocale, Record<FluxMessageKey, string>> = { en: EN, es: ES };

/** Spanish label and description for settings rows; English lives with each row definition. */
const ES_ITEMS: Readonly<Record<string, { readonly label: string; readonly description: string }>> = {
  'contentFilter.enabled': {
    label: 'FluxShield',
    description: 'Bloquea anuncios en los videos y en el inicio',
  },
  'contentFilter.cosmeticFiltering': {
    label: 'Ocultar promocionados',
    description: 'Quita tarjetas y estantes patrocinados',
  },
  'contentFilter.hideShorts': {
    label: 'Ocultar Shorts',
    description: 'Quita estantes, mosaicos y la entrada del menú lateral de Shorts',
  },
  'contentFilter.hideGuide.music': {
    label: 'Ocultar Música en el menú',
    description: 'Quita la entrada Música del menú lateral',
  },
  'contentFilter.hideGuide.live': {
    label: 'Ocultar En vivo en el menú',
    description: 'Quita la entrada En vivo del menú lateral',
  },
  'contentFilter.hideGuide.gaming': {
    label: 'Ocultar Videojuegos en el menú',
    description: 'Quita la entrada Videojuegos del menú lateral',
  },
  'contentFilter.hideGuide.news': {
    label: 'Ocultar Noticias en el menú',
    description: 'Quita la entrada Noticias del menú lateral',
  },
  'contentFilter.hideGuide.sports': {
    label: 'Ocultar Deportes en el menú',
    description: 'Quita la entrada Deportes del menú lateral',
  },
  'contentFilter.hidePaidPromotionOverlay': {
    label: 'Ocultar aviso de promoción pagada',
    description: 'Quita la etiqueta de promoción pagada sobre los videos',
  },
  'contentFilter.hideEndScreens': {
    label: 'Ocultar pantallas finales',
    description: 'Quita las tarjetas de los últimos segundos del video',
  },
  'contentFilter.hideSignInReminders': {
    label: 'Ocultar avisos de inicio de sesión',
    description: 'Quita los mensajes que piden iniciar sesión, también el de Inicio sin sesión',
  },
  'contentFilter.fastForwardPlayerAds': {
    label: 'Acelerar anuncios de video',
    description: 'Acelera y silencia los anuncios en vez de quitarlos; úsalo si el video queda en negro',
  },
  'contentFilter.suppressStillWatching': {
    label: 'Omitir aviso de inactividad',
    description: 'Sigue reproduciendo sin preguntar si sigues viendo',
  },
  'contentFilter.hideWatchedAtPercent': {
    label: 'Ocultar videos vistos',
    description: 'Quita del inicio los videos vistos al menos este porcentaje',
  },
  'smartSpeed.enabled': {
    label: 'Velocidad personalizada',
    description: 'Recuerda la velocidad y los ajustes por canal',
  },
  'smartSpeed.defaultRate': {
    label: 'Velocidad predeterminada',
    description: 'Se aplica al iniciar cada video',
  },
  'smartSpeed.preferredQuality': {
    label: 'Calidad preferida',
    description: '4K HDR prefiere HDR en 4K si la TV lo admite. Máxima de pantalla se ajusta a la salida',
  },
  'smartSpeed.preferHdr': {
    label: 'Preferir HDR en Auto',
    description: 'Puede bajar la resolución por un nivel solo HDR. Si mezcla HDR y SDR, mantiene Auto',
  },
  'smartSpeed.preservesPitch': {
    label: 'Mantener el tono',
    description: 'Voces naturales a otras velocidades',
  },
  'smartSpeed.audioChannels': {
    label: 'Canales',
    description: 'Desde el próximo vídeo, si la pista y la salida lo admiten',
  },
  'smartSpeed.audioCodec': {
    label: 'Códec de audio',
    description: 'Para los canales elegidos, si está disponible',
  },
  'smartSpeed.audioBitrate': {
    label: 'Bitrate',
    description: 'Compara el mismo códec, canales y frecuencia de muestreo',
  },
  'smartSpeed.audioLanguage': {
    label: 'Idioma preferido',
    description: 'Desde el próximo vídeo, si hay una sola pista del idioma',
  },
  'playback.audioInfo': {
    label: 'Audio de este vídeo',
    description: 'Lista los formatos de este vídeo: códec, canales y DRC',
  },
  'smartSpeed.preferOriginalAudio': {
    label: 'Audio original',
    description: 'Evita el doblaje automático si falta el idioma elegido',
  },
  'playback.info': {
    label: 'Información de reproducción',
    description: 'Muestra u oculta el panel del reproductor: códec, resolución y fotogramas',
  },
  'smartSkip.enabled': {
    label: 'Saltar segmentos',
    description: 'Patrocinios e intros marcados por la comunidad SponsorBlock',
  },
  'smartSkip.policy.sponsor': { label: 'Patrocinios', description: 'Promoción pagada dentro del video' },
  'smartSkip.policy.selfpromo': { label: 'Autopromoción', description: 'Productos, otros canales y menciones propias' },
  'smartSkip.policy.interaction': { label: 'Recordatorios', description: 'Piden like, suscripción o comentarios' },
  'smartSkip.policy.intro': { label: 'Intros', description: 'Animaciones y cortinillas de apertura' },
  'smartSkip.policy.outro': { label: 'Cierres', description: 'Tarjetas finales y créditos' },
  'smartSkip.policy.preview': { label: 'Avances y resúmenes', description: 'Lo que viene o lo que pasó antes' },
  'smartSkip.policy.hook': { label: 'Ganchos y saludos', description: 'Adelantos del video, saludos y despedidas' },
  'smartSkip.policy.music_offtopic': { label: 'Partes sin música', description: 'Charlas o escenas en videos musicales' },
  'smartSkip.policy.filler': { label: 'Relleno', description: 'Digresiones y bromas fuera del tema' },
  'clearView.enabled': {
    label: 'Títulos claros',
    description: 'Títulos y miniaturas de la comunidad DeArrow',
  },
  'clearView.replaceTitles': {
    label: 'Cambiar títulos',
    description: 'Títulos descriptivos en lugar de exagerados',
  },
  'clearView.replaceThumbnails': {
    label: 'Cambiar miniaturas',
    description: 'Un fotograma real del video, elegido por la comunidad',
  },
  'display.autoFrameRate': {
    label: 'Ajustar frecuencia',
    description: 'La pantalla sigue los cuadros por segundo del video',
  },
  'display.seamlessOnly': {
    label: 'Solo cambios sin corte',
    description: 'Evita cortes de imagen. Si está apagado, la TV puede cambiar con un corte breve en cualquier video',
  },
  'display.switchHoldMs': {
    label: 'Pausa al cambiar',
    description: 'Detiene el video mientras la TV cambia de frecuencia',
  },
  'display.pictureInPicture': {
    label: 'Imagen en imagen',
    description: 'Mantiene el video en una ventana pequeña',
  },
  'captions.enabled': {
    label: 'Estilo de subtítulos',
    description: 'Mantiene idioma y estilo entre videos',
  },
  'captions.fontSizePercent': {
    label: 'Tamaño de subtítulos',
    description: 'Para leer cómodamente a distancia',
  },
  'ui.theme': {
    label: 'Negro AMOLED',
    description: 'Paneles VireoFlux en negro puro; ahorra energía en pantallas OLED',
  },
  'ui.showClock': { label: 'Reloj', description: 'Muestra la hora en una esquina' },
  'ui.showAudio': {
    label: 'Mostrar audio en pantalla',
    description: 'Muestra el formato de audio que suena mientras se reproduce un vídeo',
  },
  'ui.showResolution': {
    label: 'Mostrar resolución en pantalla',
    description: 'Muestra la resolución del vídeo mientras se reproduce',
  },
  'ui.clock24Hour': { label: 'Formato de 24 horas', description: '13:00 en lugar de 1:00 p. m.' },
  'display.dimAfterMinutes': {
    label: 'Atenuar al ver',
    description: 'Oscurece la pantalla tras este tiempo sin usar el control',
  },
  'display.blackScreen': {
    label: 'Apagar pantalla',
    description: 'El audio sigue; pulsa cualquier tecla para volver',
  },
  'ui.discoveryEnabled': {
    label: 'Historial local',
    description: 'Recuerda vídeos tras 30 segundos en esta TV entre todas las cuentas',
  },
  'ui.discoveryDays': {
    label: 'Evitar repeticiones',
    description: 'Excluye vídeos recientes de los descubrimientos',
  },
  'discover.search': {
    label: 'Buscar novedades musicales',
    description: 'Abre la búsqueda con el canal actual si está disponible. Sale del vídeo',
  },
  'discover.mix': {
    label: 'Iniciar mezcla',
    description: 'Reproduce hasta cinco vídeos de estos resultados en secuencia',
  },
  'discover.play': {
    label: 'Reproducir un descubrimiento',
    description: 'Abre un vídeo de esta pantalla ahora. Pruébalo en Música',
  },
  'discover.queue': {
    label: 'Añadir descubrimientos',
    description: 'Añade hasta cinco vídeos de esta pantalla a la cola variando los canales',
  },
  'discover.clear': {
    label: 'Borrar historial local',
    description: 'Olvida todas las reproducciones de FluxDiscovery en esta TV',
  },
  'ui.numberKeySeek': {
    label: 'Saltos con números',
    description: 'Las teclas 0 a 9 saltan del 0% al 90% del video',
  },
  'playback.share': {
    label: 'Compartir este video',
    description: 'Muestra un código QR para abrirlo en el teléfono',
  },
  'contentFilter.hideChannel': {
    label: 'Ocultar este canal',
    description: 'Quita sus videos de inicio, búsqueda y sugerencias, o vuelve a mostrarlos',
  },
  'contentFilter.showHiddenChannels': {
    label: 'Mostrar canales ocultos',
    description: 'Vuelve a mostrar todos los canales ocultos',
  },
  'contentFilter.ruleVersion': {
    label: 'Versión de reglas',
    description: 'Muestra qué generación de reglas de FluxShield está activa',
  },
  'smartSkip.channelExemption': {
    label: 'Saltos en este canal',
    description: 'Activa o quita los saltos para el canal del video actual',
  },
  'support.donate': {
    label: 'Apoyar con PayPal',
    description: 'Muestra un código QR para donar desde el teléfono',
  },
  'support.repository': {
    label: 'Código fuente y versiones',
    description: 'Muestra un código QR del repositorio oficial',
  },
  'update.checkNow': {
    label: 'Buscar actualizaciones',
    description: 'Muestra la versión instalada y busca una versión oficial más reciente',
  },
  'smartSpeed.preferredCodec': {
    label: 'Códec preferido',
    description: 'Prefiere un formato compatible a igual resolución y fotogramas por segundo',
  },
  'smartSkip.savedTime': {
    label: 'Tiempo ahorrado',
    description: 'Tiempo saltado desde que se abrió la app',
  },
  'smartSpeed.channelRate': {
    label: 'Velocidad de este canal',
    description: 'Recuerda la velocidad actual para este canal, o la quita',
  },
  'ui.restoreSettings': {
    label: 'Restaurar ajustes anteriores',
    description: 'Vuelve a los ajustes guardados antes del último cambio general',
  },
  'ui.resetSettings': {
    label: 'Restablecer ajustes',
    description: 'Vuelve a los valores iniciales; Restaurar lo deshace',
  },
  'ui.reduceMotion': { label: 'Reducir movimiento', description: 'Desactiva las animaciones' },
  'update.autoCheck': {
    label: 'Avisos de actualización',
    description: 'Consulta las versiones oficiales',
  },
};

const EN_SKIP_CATEGORIES: Readonly<Record<string, string>> = {
  sponsor: 'sponsor',
  selfpromo: 'self-promotion',
  interaction: 'reminder',
  intro: 'intro',
  outro: 'ending',
  preview: 'preview',
  hook: 'hook',
  music_offtopic: 'non-music',
  filler: 'filler',
};

const ES_SKIP_CATEGORIES: Readonly<Record<string, string>> = {
  sponsor: 'patrocinio',
  selfpromo: 'autopromoción',
  interaction: 'recordatorio',
  intro: 'intro',
  outro: 'cierre',
  preview: 'avance',
  hook: 'gancho',
  music_offtopic: 'sin música',
  filler: 'relleno',
};

function matchLocale(value: string | undefined | null): FluxLocale | null {
  const normalized = value?.trim().toLowerCase() ?? '';
  if (normalized.startsWith('es')) return 'es';
  if (normalized.startsWith('en')) return 'en';
  return null;
}

/** An explicit `en`/`es` preference wins; `auto` or anything else follows the system language. */
export function resolveLocale(preference: string | undefined, systemLanguage: string | undefined): FluxLocale {
  return matchLocale(preference) ?? matchLocale(systemLanguage) ?? 'en';
}

export function formatMessage(
  locale: FluxLocale,
  key: FluxMessageKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  const template = CATALOG[locale][key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

export function hasMessage(key: string): key is FluxMessageKey {
  return Object.prototype.hasOwnProperty.call(EN, key);
}

export function localizeItemText(
  locale: FluxLocale,
  id: string,
  fallback: { readonly label: string; readonly description: string },
): { readonly label: string; readonly description: string } {
  return locale === 'es' ? (ES_ITEMS[id] ?? fallback) : fallback;
}

export function localizeSkipCategory(locale: FluxLocale, category: string): string {
  return (locale === 'es' ? ES_SKIP_CATEGORIES : EN_SKIP_CATEGORIES)[category] ?? category;
}
