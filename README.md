# Meu espaço (web app)

O teu Meu espaço como app: abre no iPad, no iPhone e no computador, pede senha, guarda os dados no teu servidor e sincroniza entre aparelhos. O timer avisa mesmo com o app fechado.

Funciona num Cloudflare Worker (gratuito) com um Durable Object que guarda os dados, a senha, os aparelhos com avisos ligados e o alarme do timer.

## Pôr online (uma vez)

1. No Cloudflare (dash.cloudflare.com): **Workers & Pages** → **Create** → **Import a repository** → escolhe o repositório `meu-espaco` do GitHub → **Deploy**. Não é preciso mudar nada nas opções.
2. Quando terminar, o Cloudflare mostra o endereço do app, algo como `https://meu-espaco.<o-teu-nome>.workers.dev`.
3. Abre o endereço e cria a tua senha. É ela que vais usar em todos os aparelhos.

## IA (opcional, paga à parte)

O app funciona sem isto e sem custos. As partes com IA (sessão da Confiança, conversa, notícias, ideias) continuam no Meu espaço dentro do Claude. Só se um dia quiseres a IA aqui também:


1. Em console.anthropic.com cria uma chave (API key).
2. No Cloudflare: o teu Worker `meu-espaco` → **Settings** → **Variables and Secrets** → **Add** → tipo **Secret**, nome `ANTHROPIC_API_KEY`, valor: a tua chave → **Deploy**.
3. Abre o app de novo. As partes com IA passam a funcionar.

A chave fica só no Cloudflare. Nunca a mandes por mensagem a ninguém.

## No iPad e no iPhone

1. Abre o endereço do app no **Safari**.
2. Toca em **Partilhar** → **Adicionar ao ecrã principal**.
3. Abre o app pelo ícone novo, entra com a senha e vai a **Ajustes** → **Avisos do timer** → **ligar avisos** → **Permitir**.
4. Toca em **testar aviso**, fecha o app e espera alguns segundos.

Faz o passo 3 em cada aparelho onde queres receber o aviso do timer.

## Ainda não está nesta versão

- Gmail, Hotmail e Google Calendar (fase 3: precisam de autorizações no Google e na Microsoft).
- Banco de clips (upload de vídeos e fotos) e ditado por voz.
- Os dados do Meu espaço do Claude não passam sozinhos para cá: o app começa vazio.

## Para quem programa

- `npm i` e `npx wrangler dev` para correr no computador.
- `public/index.html` é o Meu espaço; `public/shim.js` faz a ponte (dados, IA, avisos) para o servidor em `src/worker.js`.
