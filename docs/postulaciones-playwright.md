# Postulaciones laborales con Playwright

El módulo `server/job-portal.ts` procesa únicamente registros laborales `pendiente_portal` de `data/empleo-privado/job_search_state.json`, de forma independiente a las campañas de venta.

- Mantener `CV.pdf` y `applicant.json` exclusivamente en la carpeta privada persistente `CENTRAL_DATA_DIR/empleo-privado/`. No subirlos a GitHub. El perfil real se carga por el panel autenticado.
- Establecer `CENTRAL_JOB_PORTAL_ENABLED=true` en el ejecutor donde corre CENTRAL COMERCIAL, después de instalar Chromium de Playwright (`npx playwright install chromium`).
- Se requieren nombre real, email y teléfono; no se inventan respuestas sobre empleo, documentación, salario o disponibilidad.
- El sistema completa campos conocidos, adjunta el PDF y envía únicamente cuando existe un botón de envío inequívoco y no quedan campos requeridos sin responder.
- CAPTCHA, autenticación, validación humana y preguntas no respondibles se informan como bloqueos. Nunca se eluden.
- Cada intento queda guardado en `portal_attempts.json`; ante un resultado incierto, no se reenvía automáticamente.
- Un CV existente en la Biblioteca de ChatGPT **no se publica en GitHub**; debe cargarse al almacenamiento privado del ejecutor desde el panel.
- Un cron o scheduler llama `runPortalApplications()` desde el servidor para avanzar un formulario por ciclo. El procesador es deliberadamente independiente de SMTP, WhatsApp y campañas.
- El navegador debe usar un contexto controlado y bloquear recursos no públicos. No garantiza soporte para portales que exijan cuentas, pasos múltiples o cookies de terceros.

Este módulo conserva los registros previos sin migraciones destructivas.
