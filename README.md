# Ajedrez multijugador

```
npm install
npm start
```
La consola muestra los enlaces y tu contraseña de admin (se guarda en `.admin-password`; o fíjala con `ADMIN_PASSWORD`).

## Jugar
- `/` → nombre → **Enter** crea la sala (elige reloj y color). Pulsa el código para copiar el enlace de invitación.
- Si la sala está llena, quien entre será **espectador**. Relojes, tablas, rendición, revancha, reclamar victoria si el rival se desconecta 60 s.
- Arrastra las piezas o toca origen/destino. Sonidos, 4 temas de tablero, girar tablero, material capturado. Funciona en móvil.
- **Voz**: "Activar voz" (ambos). Requiere HTTPS o localhost. Para redes restrictivas define un servidor TURN: `TURN_URL`, `TURN_USER`, `TURN_PASS`.

## Funciones tipo plataforma de ajedrez
Premovimientos (clic derecho los cancela), flechas y marcas con clic derecho, revisión de jugadas (⏮ ◀ ▶ ⏭ o flechas del teclado), notación con figuras y tiempo por jugada, nombre de la apertura, pedir deshacer, rechazar ofertas, abortar al inicio, análisis con Stockfish y barra de evaluación al terminar la partida, panel de ajustes (tablero, piezas, coordenadas, jugadas legales, coronar a dama, sonidos), chat plegable, ficha de información de la sala.

## Contra la computadora
En el inicio elige "Computadora" y un nivel (Fácil, Medio, Difícil, Experto, Máximo). Usa Stockfish con fuerza limitada; acepta tablas solo si está peor, deshacer es inmediato y la revancha cambia los colores.

## Admin (`/admin`, solo tú)
Motor **Stockfish** (proceso aparte): mejor jugada con flecha y evaluación, jugarla por ti, pista automática, piloto automático con fuerza ajustable (≈1300–3200 ELO, para parecer humano), deshacer, teletransportar piezas, cambiar turno, FEN, ±30 s de reloj, dar victoria, espiar/cerrar salas. Atajos: `H` pista, `P` jugar, `U` deshacer, `T` teletransporte. El rival no ve nada de esto y cada comando se valida en el servidor.

## Créditos
Piezas: "cburnett" de Colin M.L. Burnett (GPLv2+ / BSD / GFDL), tomadas del repositorio lichess-org/lila. Estilo visual inspirado en las plataformas de ajedrez online; no usa marcas ni recursos de ninguna de ellas.

## Pruebas
`npm test` (10 pruebas de servidor: reglas, reloj, reconexión, espectadores, permisos admin, motor).

## Desplegar en Render
Blueprint con `render.yaml` (New → Blueprint). Contraseña en Environment → `ADMIN_PASSWORD`. El plan gratis se duerme tras ~15 min y las salas viven en memoria.
