# Ajedrez multijugador

Ajedrez en tiempo real con salas por código, chat de texto, chat de voz (WebRTC) y panel de administración.

## Ejecutar
```
npm install
ADMIN_PASSWORD='tu-clave-secreta' npm start     # http://localhost:3000
```
- Jugadores: `/` → crear sala → enviar el código (o el enlace) al rival.
- Admin (solo tú): `/admin` con tu `ADMIN_PASSWORD`. Si no la defines, se imprime una temporal en consola.

## Panel admin (invisible para el rival)
Mejor jugada (motor propio), jugarla por ti, piloto automático, pista automática, deshacer jugadas,
teletransportar cualquier pieza, cambiar turno, cargar FEN, otorgar victoria, ver/espiar/cerrar cualquier sala.
Todo se valida en el servidor con tu sesión de admin; el rival no recibe ninguna señal de ello.

## Voz
El audio va directo entre navegadores (WebRTC, STUN de Google). El micrófono exige HTTPS (o localhost).
Detrás de redes muy restrictivas haría falta un servidor TURN. Para desplegar con HTTPS usa un proxy
(Caddy/nginx/Render/Fly) delante; el cliente usa `wss://` automáticamente.
