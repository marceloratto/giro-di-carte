# Giro di Carte

Jogo de cartas/quiz em italiano (A1–B2), multijogador: cada um no seu celular, na mesma roda.

- **Hospedagem:** site estático (Vercel). Não precisa de build.
- **Servidor:** Supabase — Realtime (roda ao vivo) + tabelas `rooms` e `cards`. Estrutura em `supabase/schema.sql`.
- **Cartas fixas:** `js/cards.js` (120 cartas, vida cotidiana).
- **Cartas dos jogadores:** tabela `cards`, aprovadas em `/#admin` (login criado em Authentication → Users).
- **Teste local sem servidor:** abra `?local=1` em várias abas do mesmo navegador.

Estrutura: `js/app.js` (telas), `js/game.js` (regras e pontos, roda no celular do anfitrião), `js/net.js` (Supabase), `js/i18n.js` (🇮🇹/🇧🇷).
