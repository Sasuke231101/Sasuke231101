# Ajedrez multijugador

```
npm install
npm start
```
Eso es todo. La consola muestra los enlaces y tu contraseña de admin (se guarda sola en `.admin-password`; también puedes fijarla con `ADMIN_PASSWORD`).

- **Jugar:** abre `/`, escribe tu nombre, Enter → sala creada. Pulsa el código para copiar el enlace y envíaselo al rival; al abrirlo entra directo.
- **Admin (solo tú):** `/admin`. Recuerda la contraseña en tu navegador. Trampas: mejor jugada, jugarla por ti, piloto automático, deshacer, teletransportar piezas, cambiar turno, FEN, dar victoria, espiar/cerrar salas. El rival no ve nada de esto.
- **Voz:** botón "Activar voz" (ambos). Requiere HTTPS o localhost; para jugar por internet despliega detrás de HTTPS (Render, Fly, Caddy…).
