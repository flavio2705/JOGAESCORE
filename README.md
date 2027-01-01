# JogaêScore — versão externa (etapa 6)

App standalone de placar ao vivo, estatísticas e projeções em 9 esportes,
pronto pra publicar no mesmo caminho do Torre Maluca: GitHub (flavio2705) + Vercel.
Sem dependências: só Node >= 18.

## Arquivos (flat, igual Torre Maluca)
- `index.js` — servidor + API (fontes públicas com cache)
- `conta.js` — conta do usuário + Premium (amarras da semana grátis)
- `index.html`, `app.js`, `style.css` — app (PWA instalável)
- `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`
- `vercel.json`, `package.json`, `smoke.js` (teste)

## Rodar local
```
node index.js        # http://localhost:4173
node smoke.js        # teste com dado real
```

## Publicar (quando o Flávio aprovar)
1. Criar repo `JOGAESCORE` em github.com/flavio2705 e subir estes arquivos na raiz.
2. Vercel: importar o repo (framework: Other) e ligar um Neon/Postgres
   gratuito ao projeto (Storage) — ele injeta `POSTGRES_URL`/`DATABASE_URL`
   e as contas passam a persistir no banco (tabela `jogaescore_estado`,
   criada sozinha). Sem banco, conta fica só em memória na Vercel.
3. Conferir `/api/health` (campo `banco:true`) e a home. Domínio próprio depois.

## Fontes (públicas e gratuitas, sem furar login/paywall)
ESPN PT/EN (jogos, detalhe, tabelas, elenco, notícias), TheSportsDB
(handebol/vôlei/busca), Wikipédia (ficha do jogador), Transfermarkt público
(valor de mercado, cache 7 dias + retry de 5s no cliente quando limita) e
busca web pública de reserva (transmissão). Sem anúncios, sem aposta/odds.

## Premium — R$ 5,99/mês, valor único (decisão do Flávio, 2027-01-01)
Cadastro ganha **1 semana de Premium grátis** pra teste, sem cartão.
Amarras contra criar conta nova pra renovar o teste (`conta.js`):
- teste de 7 dias **uma vez por e-mail verificado** (e-mail normalizado:
  `+apelido` e pontos do Gmail não criam e-mail "novo");
- teste **uma vez por aparelho** (deviceId gerado no aparelho);
- registro de quando o teste foi usado fica mesmo se a conta sumir;
- contador de dias restantes no selo do topo e na tela Premium;
- ao acabar, volta pro grátis com chamada pra assinar (R$ 5,99/mês);
- limite de cadastros por aparelho/IP em janela curta.
Senha/tokens só com hash. Bloqueios no grátis já funcionam (projeções
completas, objetivos ilimitados, ficha completa, avisos inteligentes).
**Simulação local por enquanto:** o código de verificação volta na resposta
da API pra testar sem e-mail — na publicação ele vai por e-mail de verdade
e sai da resposta. Persistência local em `contas.json` (nunca servido pela
web; fora do zip/repo) atrás de interface simples pra trocar por Neon.
Pagamento Pix (Mercado Pago, igual Torre) entra na publicação: rota
`/api/conta/assinar` e `creditarPremium()` já prontos pro webhook.

## Limites honestos desta rodada
- Handebol/vôlei dependem do TheSportsDB (cobertura menor; projeção sem histórico estruturado).
- Valor Transfermarkt pode limitar a consulta; a tela mostra "Buscando valores…" e tenta a cada 5s.
- Transmissão brasileira nem sempre confirmável na busca pública; a tela diz quando não confirma.
- Favoritos/objetivos ficam no aparelho; conta/Premium em simulação local até a publicação (Neon + e-mail real + Pix).
