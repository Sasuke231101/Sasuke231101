# Ajedrez multijugador

```
npm install
npm start
```
Eso es todo. La consola muestra los enlaces y tu contraseña de admin (se guarda sola en `.admin-password`; también puedes fijarla con `ADMIN_PASSWORD`).

- **Jugar:** abre `/`, escribe tu nombre, Enter → sala creada. Pulsa el código para copiar el enlace y envíaselo al rival; al abrirlo entra directo.
- **Admin (solo tú):** `/admin`. Recuerda la contraseña en tu navegador. Trampas: mejor jugada, jugarla por ti, piloto automático, deshacer, teletransportar piezas, cambiar turno, FEN, dar victoria, espiar/cerrar salas. El rival no ve nada de esto.
- **Voz:** botón "Activar voz" (ambos). Requiere HTTPS o localhost; para jugar por internet despliega detrás de HTTPS (Render, Fly, Caddy…).

## Desplegar en Render (HTTPS + voz)
1. Sube este repo a GitHub.
2. En Render: **New → Blueprint**, elige el repo (usa `render.yaml`) y pulsa *Apply*.
3. Tu contraseña admin está en el servicio → **Environment → ADMIN_PASSWORD** (puedes cambiarla ahí).
4. Juega en `https://TU-APP.onrender.com` y administra en `/admin`.

Nota: el plan gratis se duerme tras ~15 min sin uso (la primera visita tarda ~1 min) y las salas viven en memoria, así que se pierden al reiniciar.
