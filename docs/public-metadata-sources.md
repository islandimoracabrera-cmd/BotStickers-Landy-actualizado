# Fuentes públicas de metadatos para `!videoinfo` y `!perfilinfo`

**Revisión de fuentes:** 14 de diciembre de 2026.
**Alcance:** datos visibles sin iniciar sesión, usar cookies, crear una app o pedir permisos a la cuenta objetivo. La disponibilidad depende de cada URL y de los límites que aplique la plataforma.

## Hallazgos por plataforma

| Plataforma | Fuentes públicas útiles | Qué aportan y límites |
| --- | --- | --- |
| TikTok | HTML público con estado embebido; `yt-dlp` con `--no-cookies`; oEmbed oficial para metadatos básicos de inserción | La página a veces incluye contadores de perfil/video. La documentación del perfil embebido enumera seguidores, seguidos, likes acumulados y hasta 10 videos, pero el oEmbed devuelve HTML/metadatos de inserción, no promete esos contadores en su JSON. Cuentas privadas, menores o con edad sin declarar no se pueden embeber. La Display API requiere alta y autorización del creador, por lo que queda fuera del modo anónimo. |
| YouTube | `yt-dlp` sin cookies; HTML público/JSON-LD; oEmbed | oEmbed proporciona título, autor y miniatura, no estadísticas. La Data API puede devolver datos de videos públicos, pero requiere una API key registrada; no cumple el requisito de evitar registro de aplicación. Las métricas públicas pueden faltar o cambiar según el video y la disponibilidad del extractor. |
| Facebook | `yt-dlp` sin cookies; etiquetas HTML públicas/JSON-LD cuando se entreguen | Meta habilitó oEmbed tokenless para contenido público el 15 de junio de 2026, pero el endpoint está pensado para crear una inserción y entrega campos técnicos/HTML, no métricas. No se usa como extractor de analíticas. Videos restringidos o no publicados públicamente pueden no dar información. |
| Instagram | `yt-dlp` sin cookies; etiquetas HTML públicas/JSON-LD cuando se entreguen | La documentación de Instagram limita expresamente oEmbed a incrustar contenido en una interfaz y prohíbe usar/extraer sus metadatos o contenido para analítica; por ello no se consulta desde estos comandos. Posts privados, inactivos o con restricción de edad no son compatibles con embeds. No hay API oficial anónima de estadísticas de perfiles. |
| X | `yt-dlp` sin cookies; HTML público/JSON-LD; oEmbed oficial sin autenticación para datos básicos del post/autor | oEmbed no requiere autenticación ni tiene límite publicado en la referencia, pero entrega principalmente markup de inserción y datos de autor, no todas las métricas de interacción. La API X v2 requiere credenciales y tiene planes de pago; se excluye de la ruta anónima. |
| Pinterest | `yt-dlp` sin cookies; etiquetas HTML públicas/JSON-LD cuando se entreguen | La API oficial requiere registrar una aplicación y utilizar OAuth. No se encontró una API oEmbed oficial anónima que entregue estadísticas de Pins o perfiles; no se inventan endpoints ni se eluden controles. |

## Estrategia implementada

1. Consultar las fuentes públicas de la propia página (metadatos Open Graph/Twitter Cards, JSON-LD y, cuando exista, estado público específico de la plataforma).
2. Consultar `yt-dlp` sin cookies para obtener campos adicionales disponibles públicamente.
3. Usar solo respaldos oEmbed documentados que sean apropiados para mostrar metadatos básicos (YouTube, TikTok y autor de X); no tratar su HTML de inserción como estadísticas.
4. Combinar campos faltantes de fuentes distintas sin reemplazar una métrica ya obtenida con un valor vacío. Continuar con la siguiente fuente cuando la anterior falle o solo devuelva parte de la información.
5. Mostrar `No disponible` cuando la plataforma no entregue ese dato públicamente. No se inicia sesión, no se solicitan cookies ni se intenta leer contenido privado, restringido o eliminado.

La cascada mejora la cobertura, pero ninguna ruta anónima puede garantizar que cada plataforma proporcione todas las métricas de cada enlace. El bot debe indicar esa limitación en lugar de presentar estimaciones como datos oficiales.

## Referencias oficiales

- TikTok, [Embed Creator Profiles](https://developers.tiktok.com/docs/en/embed-creator-profiles): alcance de perfiles embebidos, contadores y cuentas privadas/menores.
- TikTok, [Display API overview](https://developers.tiktok.com/docs/en/display-api-overview): permisos y APIs que requieren autorización.
- Meta, [Introducing Tokenless Access to Meta oEmbed APIs](https://developers.facebook.com/blog/post/2026/06/15/tokenless-access-to-meta-oembed-apis/): disponibilidad sin token desde el 15 de junio de 2026 y finalidad de inserción.
- Meta, [Facebook oEmbed Video reference](https://developers.facebook.com/docs/graph-api/reference/oembed-video/): campos, endpoint y límites de uso tokenless.
- Meta, [Instagram oEmbed documentation](https://developers.facebook.com/documentation/instagram-platform/oembed): restricción expresa contra uso/derivación de datos de oEmbed con fines analíticos.
- Google, [YouTube Data API `videos.list`](https://developers.google.com/youtube/v3/docs/videos/list): campos públicos de video y estadísticas.
- Google, [YouTube Data API getting started](https://developers.google.com/youtube/v3/getting-started): registro de proyecto y credenciales (API key) requeridos para llamadas a la API.
- X, [oEmbed API](https://docs.x.com/x-for-websites/oembed-api): endpoint, ausencia de autenticación y respuesta de inserción.
- X, [X API overview](https://docs.x.com/x-api/overview): acceso de API y planes/credenciales.
- Pinterest, [API v5 introduction](https://developers.pinterest.com/docs/api/v5/introduction/) y [Connect app](https://developers.pinterest.com/docs/getting-started/connect-app/): alcance de la API, registro de aplicación y flujo OAuth.
- yt-dlp, [Extractors wiki](https://github.com/yt-dlp/yt-dlp/wiki/Extractors): cobertura mantenida por extractores, errores de disponibilidad y necesidades ocasionales de tokens para material restringido.
