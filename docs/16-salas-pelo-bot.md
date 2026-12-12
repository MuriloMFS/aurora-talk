# 16 — Salas temporárias pelo bot do Discord

## A ideia
Hoje o bot do dono responde `/chat-meet` com um link do Google Meet. A proposta é fazer o mesmo com o Aurora:

- **Comando:** `/aurora` no Discord.
- **Resposta do bot:** o link de uma sala temporária, com voz, câmera, compartilhamento de tela e chat.
- **Dois jeitos de entrar:** pelo navegador, sem instalar nada e sem conta, ou pelo app do Aurora.
- **Visual:** o mesmo do app (tokens, Inter, painel de voz).
- **Fim da sala:** ela acaba sozinha e não deixa rastro.

## Fluxo
1. **Comando:** alguém digita `/aurora` (opções: `titulo`, `duracao`) num canal do Discord.
2. **Bot pede a sala:** chama a API do Aurora (servidor para servidor, com uma chave só do bot).
3. **Aurora responde:** `{ code, url, appUrl, hostUrl, expiresAt }`.
4. **Bot posta no canal** um cartão com:
   - título, quem criou e "termina às 18h40";
   - botão **"Entrar pelo navegador"**: `https://aurora.muriloferreira.dev/s/<code>`;
   - botão **"Abrir no app"**: `aurora://s/<code>` (abre o app instalado; sem app, cai na página que oferece baixar ou seguir no navegador).
5. **Link de anfitrião:** só quem criou recebe, numa resposta efêmera que só ela vê. Com ele dá para encerrar a sala, tirar alguém e silenciar.
6. **Entrar pelo link:**
   - **Antessala:** o convidado digita o nome, escolhe microfone e câmera e testa o som. Pronto para entrar.
   - **Na sala:**
     - grade de participantes com anel de "falando";
     - compartilhar tela;
     - chat lateral;
     - sair.
7. **Fim:** o prazo acabou, a sala ficou vazia por 10 min ou o anfitrião encerrou.
   - Todos saem.
   - O chat é apagado.
   - O bot edita o cartão para "Sala encerrada · durou 1 h 12 min".

## O que muda além do `/chat-meet`
- **Ninguém precisa de conta**, nem Google nem Aurora: entra com o nome.
- **Antessala com teste de som**, antes de cair na chamada.
- **Cartão vivo no Discord:** quem está na sala (`3 pessoas: Ana, Beto, Caio`), atualizado pelo bot, e "encerrada" no fim.
- **Anfitrião com poderes**, pelo link secreto: encerrar, tirar, silenciar e trancar a sala (ninguém novo entra).
- **Ponte para o Aurora:**
  - quem tem conta abre no app e entra como si mesmo;
  - no fim, a página oferece "crie sua conta para ter servidores fixos". Assim a sala vira porta de entrada para o Aurora.
- **Entrar com o Discord** (opcional, ver decisões): o nome e a foto vêm do Discord e o anfitrião sabe quem é quem.

## Como fica por dentro

### Servidor do Aurora (`apps/server`)
- **Módulo novo `rooms.ts`,** separado dos servidores e canais:
  - tabela `temp_rooms` (code, título, criador no Discord, guild e canal do Discord, criada, expira, trancada, encerrada);
  - o chat fica só na memória.
- **API do bot:** `POST /api/rooms`, `GET /api/rooms/:code` (estado, para o cartão) e `DELETE /api/rooms/:code`.
  - Autenticada por uma chave em variável de ambiente no servidor (nunca no repositório).
  - Limites: salas abertas por pessoa do Discord e por guild.
- **API do convidado:**
  - `POST /api/rooms/:code/join {name}` devolve uma credencial de convidado, que:
    - vale só para aquela sala e só até ela acabar;
    - é recusada em qualquer outra rota.
  - Na mesma resposta vêm o token do LiveKit e o TURN (o mesmo de hoje).
  - O chat da sala vai pelo gateway, num canal próprio da sala.
- **Fim da sala:** um relógio encerra no prazo, e o servidor apaga a sala no LiveKit (`deleteRoom`), o que derruba todos de uma vez.
- **Segurança:**
  - código com 128 bits de acaso (não dá para adivinhar);
  - anfitrião com outro segredo;
  - nome do convidado limpo e curto;
  - limite de entradas por IP;
  - máximo de 25 pessoas por sala;
  - nada é gravado.

### Página web da sala
- **Entrada nova** do Vite no app (`sala.html`), reaproveitando os mesmos componentes, tokens e `MediaEngine`.
  - O navegador usa `livekit-client`, que já funciona no `pnpm dev:web`.
  - O servidor publica em `/s/*` com a CSP estrita.
- **Celular:** voz e câmera funcionam. Compartilhar tela só no computador (o navegador do iPhone não deixa), e a página avisa.
- **Navegadores:** Chrome, Edge e Firefox recentes no computador; Safari e Chrome no celular.

### App (Tauri)
- **Link `aurora://`:** novo, com o plugin de deep link (capacidade do SO, dentro da regra do Rust mínimo), nas duas implementações do `PlatformPort`.
- **No app:** a sala abre numa visão própria.
  - Quem está logado entra com a própria conta.
  - Quem não está entra como convidado.

### Bot do Discord

#### Como ele está hoje (lido em 2026-12-12, fase S0)
- **Onde:** `~/Documents/bot-discord-meet` no servidor (agora em `192.168.50.102`).
  - Roda no contêiner Docker `bot-meet`, com `restart: unless-stopped`.
  - Node 22 e discord.js 14 (CommonJS).
  - Não está num repositório git.
- **`index.js`** (199 linhas):
  - **Comando:** só registra `/chat-meet`, como comando global.
  - **Filtros antes de criar a sala, todos com resposta efêmera:**
    - só dentro de servidor;
    - lista de servidores permitidos (`GUILD_IDS`);
    - cargo opcional (`ALLOWED_ROLE_ID`);
    - espera de 30 s por pessoa;
    - no máximo 10 salas por minuto no total.
  - **Criação:** `deferReply`, depois cria um espaço do Meet aberto pela API do Google e responde com o link em texto.
  - **Uso:** contado por servidor (`registrarUso`).
- **`panel.js`:** painel web com senha (cookie assinado com HMAC), na porta 127.0.0.1:3100, com estatísticas por servidor.
- **Configuração e segredos** ficam fora da imagem: `.env`, `credentials.json` e `token.json` do Google. Não foram abertos.
- **Situação:** o bot está em 5 servidores do Discord e funcionando.

#### O que muda nele
- **Comando novo `/aurora`** (opções `titulo` e `duracao`), ao lado do `/chat-meet`, que continua igual.
  - Os filtros que já existem (servidores, cargo, espera, limite global) passam a valer para os dois comandos, numa função só.
  - O uso é contado por comando no painel.
- **Arquivo novo `aurora.js`,** para não misturar com o Meet:
  - chama a API do Aurora;
  - monta o cartão (embed com os botões de link) e a resposta efêmera com o link de anfitrião;
  - atualiza o cartão.
- **Como o bot chega no Aurora:**
  - pelo endereço público (`https://aurora.muriloferreira.dev`), porque o Aurora escuta só em 127.0.0.1:3000 e o contêiner não alcança esse endereço;
  - `.env` ganha `AURORA_URL` e `AURORA_BOT_KEY`, e a mesma chave entra na configuração do servidor do Aurora.
- **Atualização do cartão:**
  - de 30 em 30 s, enquanto a sala estiver aberta;
  - no fim, "encerrada".
  - Se o bot reiniciar, ele pergunta ao Aurora as salas abertas e retoma.
- **Antes de mexer:** fazer uma cópia da pasta e começar um repositório git privado nela, sem os segredos (o `.gitignore` já está certo).
- **Publicação:** `docker compose up -d --build` na pasta, que já é como o bot sobe hoje.

## Fases
| Fase | Entrega |
|---|---|
| **S0** | Ler o bot atual e fechar o contrato da API (este doc ganha os detalhes). |
| **S1** | Servidor: salas, credencial de convidado, fim automático e limites, com testes de propriedade (convidado nunca acessa nada fora da sala; sala encerrada não aceita entrada; código não reaproveitado). |
| **S2** | Página web: antessala, voz, câmera, tela e chat, nos dois temas e em 390 px; teste de ponta a ponta com 2 navegadores headless. |
| **S3** | Bot: `/aurora`, cartão vivo, link de anfitrião e "encerrada". |
| **S4** | Anfitrião (tirar, silenciar, trancar) e "Abrir no app" (`aurora://`). |
| **S5** | Acabamento: entrar com o Discord (se aprovado), convite para criar conta e medição com 10 pessoas na sala (registrada em `docs/spikes/`). |

Uma versão publicada por fase que mexe no app; S1–S3 já dão o `/aurora` funcionando no navegador.

## Situação
- **S0 a S4 feitas em 2026-12-12** (versão 1.18.0, ainda não publicada):
  - **Servidor:** `apps/server/src/rooms.ts` com 18 testes (inclui propriedade com 150 passos contra um modelo e a página com a CSP).
  - **Página:** `apps/desktop/src/sala` (entrada `sala.html`, `pnpm --filter @aurora/desktop build:sala`), 7 testes da lógica.
  - **Contrato:** o `MediaEngine` ganhou câmera, lista de pessoas, chat e motivo de saída; o motor nativo do Linux responde "ainda não".
  - **Bot:** `aurora.js`, testado com `node --test` (8 testes, um deles contra um Aurora local de verdade).
  - **Ponta a ponta:** roteiro com LiveKit local e 3 Edge headless — bot cria; anfitriã e convidado se veem; câmera; chat; silenciar; trancar; tirar; 390 px; encerrar; bot vê "encerrada". Tudo passou, nos dois temas.
- **Mudanças em relação ao plano:**
  - **Chat:** vai pelo canal de dados do LiveKit, não pelo gateway. O servidor não guarda nenhuma mensagem e quem chega depois não vê as anteriores.
  - **Atualização do cartão:** o bot consulta a cada 30 s (sem webhook).
  - **"Abrir no app":** o Discord só aceita `https` em botão, então ele leva a `/s/<código>?app=1`, e a página tenta o `aurora://`.
  - **No app:** a pessoa entra como convidada, com o nome da conta já preenchido (não como a própria conta).
- **Falta:**
  - publicar (servidor, app 1.18.0 e bot);
  - conferir o `aurora://` no app instalado;
  - medir com 10 pessoas pela internet.
- **Compartilhar tela no navegador:** não entrou no roteiro headless, que poderia capturar a tela real do PC. O caminho é o mesmo do app, já testado lá.

## Decisões que precisam do dono
1. **Identidade do convidado:** só o nome digitado, como no Meet, ou também "Entrar com o Discord", que exige registrar um redirect OAuth no app do bot.
2. **Duração padrão e máxima:** proposta de 2 h e 8 h.
3. **Quem pode usar `/aurora`:** os mesmos filtros do `/chat-meet` (proposta), ou regras próprias.
