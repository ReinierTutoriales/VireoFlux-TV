# VireoPlayTV — Directiva maestra de ingeniería, desarrollo y optimización integral

> **Estado:** Documento rector de arquitectura e ingeniería del producto. Para el estado verificado de implementación, compilación y pruebas físicas en dispositivos Android TV, consultar [ROADMAP.md](ROADMAP.md) y [VALIDATION.md](VALIDATION.md).

## 1. Identidad y objetivo

**Propietario en GitHub:** `ReinierTutoriales` (usar siempre `ReinierTutoriales` para referirse a la cuenta propietaria, sin inferir una identidad personal a partir del nombre de usuario)  
**Producto:** VireoPlayTV  
**Identificador de paquete Android:** `com.reiniertutoriales.vireoplaytv`  
**Repositorio oficial:** [ReinierTutoriales/VireoPlayTV](https://github.com/ReinierTutoriales/VireoPlayTV)  
**Plataforma:** Android TV y Google TV  
**Licencia:** GPL-3.0-only

Desarrollar un cliente multimedia independiente, moderno, altamente optimizado, seguro, modular y mantenible, construido sobre tecnologías oficiales de última generación.

Todas las funcionalidades están integradas en una única aplicación, con identidad propia, arquitectura coherente y código optimizado desde su concepción.

Prioridades fundamentales:
- Máximo rendimiento y arranque rápido.
- Mínimo consumo de recursos y reproducción fluida.
- Estabilidad prolongada y compatibilidad amplia.
- Interfaz moderna diseñada para televisión.
- Privacidad, seguridad, facilidad de mantenimiento y actualización continua de tecnologías.

## 2. Arquitectura tecnológica

| Tecnología | Responsabilidad |
|---|---|
| Cobalt LTS | Motor principal |
| Chromium | Infraestructura web y de red |
| Blink | Renderizado |
| V8 | Ejecución JavaScript |
| Starboard | Infraestructura multimedia y plataforma |
| Rust | Procesamiento de alto rendimiento |
| adblock-rust (crate `adblock`, MPL-2.0) | Motor de filtrado |
| C++ | Integración nativa |
| Mojo IPC | Comunicación entre procesos |
| JNI | Integración Android |
| TypeScript estricto | Lógica funcional |
| esbuild | Compilación y optimización |
| DOM y CSS nativos | Interfaz integrada |
| Android SDK/NDK | Integración con el sistema |
| GN y Ninja | Compilación del motor |
| Vitest | Pruebas funcionales |
| ESLint | Calidad estática |

Cobalt, Chromium, Blink, V8, Starboard y sus dependencias deben actualizarse coordinadamente, respetando los requisitos oficiales del motor y sin introducir frameworks o motores secundarios redundantes.

## 3. Arquitectura funcional propia

| Componente | Responsabilidad | Estado actual en código |
|---|---|---|
| FluxCore | Núcleo, ciclo de vida y activación por documento | Implementado en `core/runtime/` (`VireoPlayRuntime`, `activateTvDocument`) |
| FluxCommand | Sistema tipado de comandos y adaptadores | Implementado en `core/commands/flux-command.ts` |
| FluxSettings | Configuración tipada, versionada (v3) y migraciones | Implementado en `core/configuration/configuration-store.ts` |
| FluxBridge | Frontera nativa validada (origen, frame, esquema) | Implementado en `core/security/` + parche `0004` |
| FluxShield | Protección y filtrado nativo (`adblock-rust` + Cobalt) | Motor Rust + parche `0001`; corpus de producción pendiente |
| FluxSkip | Gestión inteligente de segmentos multimedia | Implementado en `modules/playback/smart-skip.ts` (desactivado por defecto) |
| FluxClarity | Optimización de títulos y miniaturas | Implementado en `modules/interface/clear-view.ts` (desactivado por defecto) |
| FluxPlayback | Reproducción adaptativa, velocidad y sesión multimedia | Implementado en `core/lifecycle/` + `modules/playback/smart-speed.ts` |
| FluxDisplay | Adaptación de frecuencia de pantalla y restauración | Implementado en `modules/display/flux-display.ts` |
| FluxCaptions | Estilo persistente de subtítulos (el idioma lo elige el reproductor) | Implementado en `modules/playback/flux-captions.ts` |
| Vinculación | Vincular un teléfono con código de TV y transmitir | La provee el propio cliente de TV; VireoPlayTV no añade código. `FluxConnect` se eliminó el 2026-12-06 porque ningún componente leía su estado |
| FluxUI | Panel lateral de ajustes sobre el cliente de TV sin alterarlo (D-pad, Select, Back; español/inglés) | Implementado en `modules/interface/flux-ui.ts` |
| FluxUpdate | Verificación de publicaciones oficiales y SHA-256 | Implementado en `modules/update/flux-update.ts` |

## 4. Criterios de seguridad, calidad y aceptación

- **Frontera nativa (`FluxBridge`):** Validación estricta de origen (`https://www.youtube.com`), frame principal (`isTopFrame`), ciclo de vida del documento y argumentos tipados. Prohibida la ejecución arbitraria o la instalación de APK desde contenido web.
- **Filtrado (`FluxShield`):** Motor Rust único (`adblock-rust`), verificación SHA-256 antes de compilar, sustitución atómica de generaciones, conservación de la última configuración válida y preservación de TLS, CSP y DRM.
- **Interfaz (`FluxUI`):** Panel lateral que no modifica el cliente de TV, con seis secciones siempre a la vista, fila enfocada invertida, interruptores, selectores que cambian con izquierda y derecha, una línea de ayuda, textos en español o inglés según el idioma del televisor, restauración del foco al cerrar y navegación completa mediante D-pad, Select y Back. Se abre con la tecla Menú del mando o con la entrada VireoPlayTV del menú de reproducción.
- **Validación física obligatoria:** Ninguna funcionalidad se declara completa en dispositivo hasta verificar compilación completa de `cobalt_apk`, firma, arranque frío/caliente, reproducción física, navegación con mando y estabilidad prolongada según [VALIDATION.md](VALIDATION.md).
