# 05 — Versão 1.0 (entrega do dia 2026-11-12)

> Decisão do dono (2026-11-12): **Tauri é definitivo** e o spike de medição (S2–S6) foi **cancelado**. Objetivo: uma **1.0 usável hoje**. Este documento troca o escopo do M1/M2 do roadmap por um **MVP de chat de texto em tempo real** que funciona de ponta a ponta.

## O que a 1.0 faz
| Área | Incluído |
|---|---|
| Conta | cadastro e login (usuário + senha), sessão persistente, sair |
| Servidores | criar servidor (já vem com `#geral`), gerar convite, entrar por código de convite |
| Canais | canais de texto; o dono cria canais |
| Mensagens | enviar, editar e apagar as próprias (o dono também apaga as dos outros); histórico com "carregar anteriores"; até 2000 caracteres |
| Tempo real | mensagens, canais, membros novos, presença online/offline e "digitando…" chegam por WebSocket; reconexão automática com aviso na tela |
| Membros | lista por **online/offline** |
| App | instalador Windows (NSIS/MSI), tema escuro/claro/sistema, indicador de canal não lido |

## Entregue depois da 1.0 (mesmo dia)
- **1.0.1 — atualização automática assinada** ([docs/06](06-atualizacoes.md)).
- **1.1.0 — canais de voz**: entrar/sair, mutar, ensurdecer, ver quem está na sala e quem está falando; reentra sozinho se a conexão cair. Servidor de mídia **LiveKit** local (`pnpm voice`), atrás da porta `MediaEngine` (ADR-002). Testado com áudio real entre o app Tauri e um segundo cliente (21/21 passos). Ainda sem escolha de microfone na interface (usa o padrão do Windows) e sem compartilhar tela.
- **1.1.1** — microfone/câmera liberados **sem a caixa de permissão** do WebView2, como no Discord: o app concede a permissão só às próprias telas (`tauri.localhost`; `localhost:1420` em desenvolvimento), e qualquer outra origem continua perguntando. Atualização com o app aberto vira um **botão de download no topo**.

**Voz na rede local:** o LiveKit precisa das portas **7880 (TCP)**, **7881 (TCP)** e **7882 (UDP)** liberadas no firewall do PC que roda `pnpm voice` (o Windows pergunta na primeira vez — permita em redes privadas). Para testar sozinho com duas instâncias no mesmo PC, use fone de ouvido (com caixa de som vira microfonia).

- **1.2.0** — **compartilhar tela**: o seletor nativo do WebView2 ("janela" ou "tela inteira", com opção de **áudio do sistema**); selo **AO VIVO** para todos do servidor; palco "Assistir transmissão" com tela cheia; parar pela barra do sistema também avisa todos. Testado entre dois clientes (vídeo 1920×1080 recebido). O seletor ainda aparece em inglês (idioma padrão do WebView2).

- **1.2.1** — tela **"Transmitir sua tela"** no padrão do Aurora antes do seletor do sistema:
  - **o que mostrar:** tela inteira ou uma janela, abrindo o seletor já na aba certa; "uma janela" esconde a aba de telas;
  - **qualidade:** leve 720p 30 fps · padrão 1080p 30 fps · fluida 1080p 60 fps;
  - a última escolha fica lembrada.

  Outras mudanças:
  - **Seletor do sistema e menus do WebView2 em português** (`--lang=pt-BR` em `additionalBrowserArgs`, mantendo os argumentos padrão do Tauri).
  - **Vídeo e áudio publicados separados:** se o áudio do sistema falhar, a tela continua no ar e o painel de voz avisa.
  - **Erros explicados no próprio diálogo**, sem esconder o painel de voz.
  - **Verificação:** 15/15 no WebView2 real, com a janela fora da tela.
    - A seleção automática "Tela inteira" só casa com o seletor em pt-BR.
    - A tela chegou ao palco em 1920×1080.
    - Erro de áudio e cancelamento foram tratados.

  **Limite:** a janela de escolha (miniaturas de janelas e telas) é do WebView2 e não pode ser redesenhada nem dispensada:
  - escolher a fonte por código (`chromeMediaSourceId`, o caminho do Electron) falha no WebView2;
  - o evento `ScreenCaptureStarting` só permite cancelar.

  Um seletor 100% próprio exigiria captura nativa (Windows.Graphics.Capture) entregue ao WebRTC.

- **1.2.2** — **som do computador na transmissão, sem eco**, capturado nativamente (Rust, `src-tauri/src/system_audio.rs`).

  Por que nativo — medido nesta máquina (WebView2 / Edge 157, headset Logitech PRO X em 7.1, 8 canais a 44,1 kHz):
  - O áudio do sistema via `getDisplayMedia` **falha** com `NotReadableError: Could not start audio source`. Era o erro relatado na tela inteira com "áudio do sistema" ligado, ligado a saídas multicanal.
  - O modo `restrictOwnAudio` **entrega só zeros**.
  - O loopback WASAPI nativo funciona.

  Como funciona:
  - Usa o **loopback por processo** do Windows (10 2004+), excluindo o **processo navegador do WebView2** (`BrowserProcessId`).
  - **Medido:** o Windows exclui só o processo-alvo e os **filhos diretos**.
    - Excluir o aurora.exe deixava passar o serviço de áudio, que é neto dele.
    - Excluir o navegador do WebView2 tira as vozes da sala.
  - O áudio sai em PCM float 48 kHz estéreo, em blocos de 20 ms, por um `Channel` do Tauri. Vira trilha WebRTC via `MediaStreamTrackGenerator` (`PlatformPort.captureSystemAudio`).
  - É publicado como `ScreenShareAudio` em estéreo.
  - No navegador (dev), continua o áudio do seletor, com `restrictOwnAudio` quando houver.

  Na interface:
  - Nova chave **"Transmitir o som do computador"** no diálogo, ligada por padrão.
  - O seletor do sistema deixa de oferecer áudio.

  **Verificado no WebView2 real (11/11):**
  - Tom de 19,5 kHz de outro programa entra na trilha (−63 dB).
  - Tom de 18 kHz tocado pelo próprio app fica de fora (−160 dB; antes da correção do alvo, −68 dB = eco).
  - Trilha enviada ao servidor de voz (~65 KB em 2 s).
  - Parar encerra a captura; com a chave desligada, só imagem.

- **1.3.0** — **conversa completa**:
  - **Responder:** a linha "respondendo a…" leva à original, a original apagada aparece marcada, e quem é respondido é mencionado.
  - **Reações:** emoji Unicode, até 20 diferentes por mensagem, ao vivo, otimistas no app; o seletor guarda os recentes.
  - **@menções:** sugestões no compositor (setas, Enter/Tab, Esc). O texto guarda `<@id>`, e o servidor só aceita membros. A mensagem que menciona você fica destacada.
  - **Markdown próprio**, montado como árvore e nunca como HTML: negrito, itálico, sublinhado, riscado, spoiler, código, bloco de código, citação, links e escape com `\`.
    - Os links abrem no navegador padrão, só `http(s)`.
  - **Não lidas e menções guardadas no servidor** (`read_states`, `POST /api/channels/:id/ack`):
    - valem em todos os aparelhos;
    - quem entra num servidor não vê o histórico antigo como não lido;
    - o que você envia já conta como lido;
    - o canal aberto só conta como lido com a janela em foco.
  - **Integração com o Windows:**
    - notificação quando mencionarem você fora de vista;
    - o ícone pisca;
    - selo com o total de menções sobre o ícone da barra de tarefas;
    - instância única, em que abrir de novo ou clicar na notificação traz a janela aberta.
    - Plugins oficiais `notification`, `opener` e `single-instance`, com permissões mínimas em `capabilities/default.json`.
  - **Compatibilidade:** o gateway agora tem versão de protocolo (`identify.v = 2`). Apps 1.2.x não recebem os eventos novos, que quebrariam o reducer antigo, e o reducer novo ignora eventos desconhecidos.
- **1.3.1** — publicação: site de download e servidor oficial no ar pelo Cloudflare Tunnel (`docs/07-publicacao.md`); o app já vem apontando para ele.
- **1.3.2** — **voz e tela pela internet sem abrir portas**:
  - O servidor gera credenciais temporárias (24 h) do retransmissor TURN da Cloudflare a cada entrada na voz (`apps/server/src/turn.ts`) e as manda junto com o token. A chave fica só no servidor (`deploy/linux/configurar-turn.sh`).
  - O app passa os servidores ao LiveKit (`packages/platform/src/ice.ts`). O WebRTC escolhe sozinho: direto na rede de casa, pelo retransmissor de fora.
  - Se a Cloudflare falhar, a voz segue só com conexão direta. `GET /api/health` mostra `voiceRelay`.
  - Medido só pelo retransmissor: tela 1080p e voz sem perda, ida e volta de 7 a 10 ms (`docs/spikes/medicao-voz-retransmissor.md`).
- **1.4.0** — **configurações e sons de feedback** (detalhes em `docs/08-configuracoes.md`):
  - Tela de configurações em tela cheia (engrenagem no painel do usuário ou Ctrl+,): Minha conta, Voz e vídeo, Sons, Notificações, Aparência, Acessibilidade, Atalhos de teclado, Idioma, Windows e Avançado.
  - Sons próprios (sintetizados, sem arquivos) ao entrar e sair da voz, quando alguém entra ou sai da sala, ao mutar, ensurdecer, transmitir e ao ser mencionado.
  - Bandeja do Windows, fechar para a bandeja, abrir com o Windows e iniciar minimizado.
  - Servidor: mudar o nome de exibição (ao vivo, `USER_UPDATE`) e trocar a senha.

- **1.4.1** — mesma 1.4.0, recompilada: o instalador 1.4.0 foi acusado pelo Defender (falso positivo `Bearfoos.A!ml`). O `pnpm release` agora só publica instalador aprovado pelo Defender ([06](06-atualizacoes.md)).
- **1.5.0** — **configurações do servidor, cargos e permissões** (fase 1 do [09](09-configuracoes-do-servidor.md)):
  - Cargos com nome, cor, ordem e "mostrar separado na lista de membros", mais 14 permissões. O cargo base @todos vale para todo mundo, e os servidores antigos o ganharam na migração.
  - Hierarquia: só se mexe em cargos e pessoas abaixo do seu cargo mais alto, e só se concede o que se tem.
  - Moderação: expulsar, banir (com motivo e sem volta pelo convite) e desfazer banimento.
  - Convites: lista e revogação. Canais: renomear e excluir. Servidor: renomear, excluir (só o dono) e sair.
  - Registro de auditoria com quem fez o quê.
  - Tudo é conferido no servidor. Na voz, a credencial do LiveKit só libera o microfone com "Falar" e a tela com "Transmitir"; quem perde "Conectar", é expulso ou banido sai da sala na hora.
  - App: engrenagem no cabeçalho do servidor, lista de membros agrupada por cargo e botões que respeitam as permissões.
- **1.6.0** — **permissões por canal e moderação** (fase 2 do [09](09-configuracoes-do-servidor.md)):
  - Canal privado (com cadeado) e canal só de leitura; regras Negar/Herdar/Permitir por cargo ou pessoa em cada canal. Quem não vê um canal não recebe nada dele.
  - Castigo: só ler até a hora marcada (sai da voz; não escapa saindo e voltando).
  - Na voz: silenciar para todos, mover para outra sala e desconectar (menu "…" em quem está na sala).
  - Criar canal já como privado.
- **1.7.0** — **foto de perfil** (fase A do [10](10-recursos-basicos.md)):
  - Escolher, ver a prévia, trocar e remover a foto em Minha conta. O app corta o quadrado central e reduz para 256 px antes de enviar.
  - A foto aparece na hora para quem divide servidor (mensagens, voz, membros); sem foto, continua o avatar de iniciais.
  - Servidor: arquivos em `data/files/`, tipo conferido pelos bytes (PNG, JPEG, WebP, GIF; nada de SVG), limite de 2 MB, entregue com `nosniff` e cache longo.
- **1.8.0** — **imagens e arquivos nas mensagens** (fase B do [10](10-recursos-basicos.md)):
  - Até 10 arquivos por mensagem, 25 MB cada, pelo botão **+**, arrastando para o chat ou com **Ctrl+V** (print). Cada arquivo sobe ao entrar na fila (com progresso); dá para mandar só o anexo, sem texto.
  - Imagens na conversa (em grade, na ordem escolhida) e em tela cheia (setas trocam, Esc fecha, abrir no navegador para salvar); outros arquivos viram cartão com nome, tamanho e baixar.
  - Sigilo: o link do anexo é assinado e vence em ~1 dia; só quem vê o canal recebe. Imagem só é mostrada se os bytes forem de imagem; o resto sempre vai como download.
  - Apagar a mensagem apaga o arquivo; o que ficou sem mensagem (envio abandonado, canal apagado) é limpo em até 1 h.
- **1.9.0** — **amigos, bloqueio e mensagens diretas** (fase C do [10](10-recursos-basicos.md)):
  - Botão **Início** no topo da barra de servidores: lista de amigos (Online, Todos, Pendentes, Bloqueados) e "Adicionar amigo" pelo @usuário.
  - Conversas a dois e em grupo (até 10 pessoas, só com amigos): renomear, pôr gente, sair; quem criou pode tirar pessoas. Tudo do chat vale nelas (respostas, reações, menções, anexos, não lidas, digitando) e toda mensagem direta conta como menção.
  - Mandar mensagem e pedir amizade direto da lista de membros de um servidor.
  - Bloquear: a pessoa não manda mensagem direta nem pede amizade (sem ser avisada), e as mensagens dela nos servidores ficam recolhidas ("Mostrar").
  - Minha conta → Mensagens diretas: aceitar de quem divide servidor (padrão) ou só de amigos.
  - Servidor: conversas diretas são canais sem servidor (a tabela de canais foi refeita na migração, sem perder mensagens); quem está fora da conversa recebe 404 em tudo.
- **1.10.0** — **status** (fase D do [10](10-recursos-basicos.md)):
  - Clique no seu avatar (painel do usuário): Online, Ausente, Não perturbe e Invisível, mais status personalizado (texto + emoji, limpar depois de 30 min, 1 h, 4 h, hoje ou nunca).
  - Ausente automático depois de X minutos sem mexer no computador (no app, o Windows informa o tempo; ajuste em Minha conta). Com mais de um aparelho, só fica ausente quando todos estão parados.
  - Não perturbe: sem som, notificação nem ícone piscando; o número de menções continua. Invisível: aparece offline para todos.
  - Status e personalizado aparecem na lista de membros, nos amigos e nas conversas diretas, com forma e texto (não só cor).
- **1.11.0** — **segurança da conta** (fase E do [10](10-recursos-basicos.md)):
  - Verificação em duas etapas com app autenticador (TOTP, RFC 6238): QR code ou chave, confirmação com um código, e o login passa a pedir os 6 dígitos. Código repetido não vale; tentativas limitadas.
  - 10 códigos de recuperação (uso único, mostrados uma vez): entram sem o celular e trocam a senha esquecida ("Esqueci a senha" na tela de login), desconectando todos os aparelhos.
  - Aparelhos conectados: nome, quando entrou e último uso; desconectar um ou todos os outros (cai na hora).
  - Sem e-mail por enquanto: a recuperação depende dos códigos.
- **1.11.1** — mesma 1.11.0, gerada de novo: a 1.11.0 passou a ser acusada pelo Defender (falso positivo) meia hora depois de publicada. A conferência do `pnpm release` ficou mais rígida ([06](06-atualizacoes.md)).
- **1.12.0** — **visual novo e instalação que já abre o app**:
  - Paleta nova: cinzas neutros (sem puxar para o azul) e destaque rosa "pôr do sol", com texto branco nos botões; laranja → rosa → roxo só na marca e no ícone. Contraste conferido nos dois temas (guia visual §3).
  - Mais compacto: mensagens mais juntas, canais mais finos (seleção por fundo, sem barra lateral), categorias de canais que recolhem (lembradas por servidor), lista de membros e barra de servidores mais justas.
  - Instalador: ao terminar, cria o atalho, abre o Aurora e fecha sozinho (sem a tela de "Concluir"). A atualização automática continua reabrindo o app como antes.
- **1.13.0** — **servidores mais completos**:
  - Imagem e capa do servidor (escolhidas ao criar ou em Configurações → Visão geral, cortadas e reduzidas no app). A imagem aparece na barra de servidores, a capa no topo da lista de canais e no cartão do servidor (online, membros, desde quando).
  - Clicar numa pessoa (lista de membros ou mensagem) abre um menu: perfil, mencionar, mensagem, amizade, bloquear e, conforme o seu cargo, dar/tirar cargos, castigar, expulsar e banir.
  - O nome do servidor virou menu (convidar, configurações, criar canal, sair). Nos canais, ao passar o mouse: convidar e editar o canal; nas salas de voz, abrir o chat da sala (as salas de voz agora têm chat).
  - Busca de pessoas na barra do topo.
  - Lista de membros agrupada por cargo ou por status (Online, Ausente, Não perturbe, Offline).
- **1.13.1** — **texto no tamanho certo**: a escala de texto foi recalibrada para a Inter (base 14 px em vez de 16, títulos menores, linhas mais justas), que desenhava tudo ~12% maior que o comum no gênero ([medição](spikes/tipografia.md)). O tamanho do chat que estava no padrão antigo passa para 14 px; quem escolheu outro mantém.
- **1.14.0** — **apertar para falar**:
  - Em Configurações → Voz e vídeo → Modo de entrada: escolha uma tecla ou um botão do meio ou lateral do mouse. Funciona com o Aurora em segundo plano e com jogo na frente.
  - O Aurora observa só a tecla escolhida, e só enquanto você está numa sala de voz.
  - Atraso ao soltar ajustável e sons de abrir e fechar (dá para desligar em Sons).
  - O painel de voz mostra "Aperte V para falar" ou "Microfone aberto".
- **1.15.0** — **buscar mensagens**:
  - Na barra do topo, a busca agora procura mensagens (o botão ao lado troca para pessoas).
  - Acha sem acento e pelo começo da palavra.
  - Filtros `de:@pessoa`, `em:#canal`, `tem:anexo/imagem/link`, `antes:` e `depois:` (dd/mm/aaaa).
  - Os resultados aparecem à direita; clicar leva até a mensagem, mesmo antiga, com "Ir para o presente" para voltar.
  - Só aparecem mensagens de canais que você vê.
  - Funciona também nas conversas diretas.
  - Painel de voz reorganizado: microfone, fone e tela numa fileira própria, e o estado da voz não quebra mais a linha.
- **1.15.1** — **Aurora para Linux**:
  - App nativo em `.AppImage` (qualquer distribuição) e `.deb` (Ubuntu, Debian, Mint), com atualização automática assinada: o AppImage troca o próprio arquivo e o `.deb` instala pelo `dpkg`.
  - O selo de menções e o "ausente" funcionam no Linux.
  - A voz e a tela ainda não funcionam no Linux: o app avisa e o chat segue normal. Elas chegam com o motor de voz nativo ([ADR-003](adr/ADR-003-linux-nativo.md), [doc 13](13-linux.md)).
  - Correção: da 1.13.1 à 1.15.0, o app saiu sem o servidor oficial embutido, e a tela de login abria em `localhost`. Agora o `release` usa o servidor oficial por padrão.
- **1.16.0** — **voz no Linux**:
  - O app para Linux entra nas salas de voz pelo motor de voz nativo (WebRTC do próprio app, ADR-003), com mudo, ensurdecer, indicador de fala, escolha de microfone e saída e o tratamento do microfone (eco, ruído, ganho).
  - O teste de microfone das configurações funciona no Linux.
  - No Linux, apertar para falar funciona com a janela do Aurora em foco; a tecla em qualquer janela é a próxima fase (L2).
  - Ainda não existem no Linux: compartilhar a tela e os controles de volume (por enquanto, o volume é o do sistema).
  - Testado no Kali com uma pessoa no Windows na mesma sala: ouvir, falar (com voz real), mudo, ensurdecer e sair.
- **1.16.1** — o texto do campo de mensagem volta a ficar alinhado com o "+" e o "enviar" (desalinhou com a escala de texto da 1.13.1).
- **1.17.0** — **menu "+" e enquetes**:
  - O "+" do campo de mensagem virou menu: "Enviar um arquivo" e "Criar enquete". Arrastar e `Ctrl+V` continuam enviando arquivos.
  - Enquete de 2 a 10 respostas, com duração de 1 h a 1 semana e opção de mais de uma resposta.
  - Votos aparecem ao vivo. O resultado aparece depois de votar ou no fim, com quem votou em quê.
  - Quem criou (ou quem gerencia mensagens) pode encerrar antes.
  - Permissão nova: "Criar enquetes" (no @todos). Votar usa "Adicionar reações".
- **1.18.0** — **salas temporárias pelo bot do Discord** ([doc 16](16-salas-pelo-bot.md)):
  - O comando `/aurora` do bot cria uma sala e posta um cartão com "Entrar pelo navegador" e "Abrir no app". Quem criou recebe em particular o link de anfitrião.
  - Pelo navegador, sem conta: antessala com nome, teste de microfone e prévia da câmera; na sala, voz, câmera, tela (no computador), chat e lista de pessoas.
  - O chat vai pelo canal de dados da chamada e some com a sala. Nada é gravado.
  - Anfitrião: trancar, silenciar, tirar da sala e encerrar para todos.
  - A sala acaba sozinha no prazo (2 h por padrão, até 8 h) ou depois de 10 min vazia. O cartão no Discord mostra quem está e, no fim, "encerrada".
  - Link `aurora://`: o app instalado abre a sala por cima do Aurora (no Linux, abre no navegador até o motor nativo ter câmera e chat).
  - Segurança: código de 128 bits, credencial de convidado só para aquela sala, até 25 pessoas, limites por IP e por pessoa do Discord, CSP própria da página.
- **1.19.0** — **supressão de ruído inteligente** e transmissão de tela melhor na sala ([medição](spikes/supressao-de-ruido.md)):
  - Supressão de ruído com a rede neural GTCRN, no próprio computador. Tira teclado, cliques e ventilador sem abafar a voz. Vem ligada no perfil "Isolar a voz".
  - Em "Escolher cada ajuste": inteligente, padrão do sistema ou desligada. No Linux, a inteligente ainda usa a padrão.
  - Na sala temporária: chave na antessala e botão na barra da chamada.
  - Sala pelo navegador: antes do seletor do navegador, o mesmo diálogo do app (tela inteira, janela ou **uma aba**, qualidade e som), com textos certos para cada navegador. No Firefox e no Safari, que têm o seletor próprio e não levam som, o diálogo avisa.
  - Segurança das salas: quem foi tirado e reconecta sai de novo; sala recriada depois do fim é fechada; nomes no cartão do Discord viram texto literal.
- **1.20.0** — **quem fala aparece na hora** e sala mais completa ([medição](spikes/latencia-da-fala.md)):
  - Indicativo de fala medido no próprio aparelho: acende em ~150 ms (antes ~530 ms, vindo do servidor). Vale na sala e no app do Windows.
  - Sala: som ao entrar (para todos) e ao sair (só para quem sai); botão de tela cheia na tela compartilhada; botão "Conhecer o Aurora" para a página inicial; botões da chamada preenchidos, sem contorno serrilhado.
  - Sala no Firefox e no Safari: em vez do interruptor de som travado, aviso com "Copiar link da sala" e "Abrir no app".
- **1.21.0** — **sala com controles de verdade** e mesa de sons:
  - Grade que sempre cabe acima dos botões (maior bloco possível, 16:9 ou 3:4 no celular); menu ⋮ por pessoa: fixar em destaque (só para quem fixou), e para o anfitrião silenciar para todos e tirar da sala.
  - Anfitrião sem atrito: botão "Sou o anfitrião" no cartão do bot (link só para quem criou), acesso lembrado no navegador enquanto a sala existe. Quem foi tirado não volta pelo mesmo navegador; recarregar a página não deixa "fantasma" (mesma vaga = mesma pessoa).
  - Mesa de sons com 8 sons originais sintetizados na hora (nada de arquivos de outros apps); só o identificador viaja pelo canal de dados, com espera de 1,5 s por pessoa e volume próprio.
  - Aviso discreto acima dos botões (some sozinho), logo da Aurora no lugar do quadrado colorido, e o cabeçalho mostra quem criou e de qual servidor do Discord veio.
- **1.22.0** — **saída de som e mais tempo** na sala:
  - Escolha da saída de som na entrada (com "Testar") e no meio da chamada, junto com o microfone; sons da sala e da mesa seguem a mesma saída (Chrome, Edge e app; Firefox/Safari usam a do sistema).
  - Anfitrião dá mais tempo (+30 min, +1 h, +2 h; atalho "Mais 30 min" quando faltam menos de 15 min), com teto de 8 h à frente e 24 h no total; convidados e o cartão do bot veem o novo prazo.
  - Barra da chamada menor no celular, sem passar da tela; o botão "Sou o anfitrião" saiu do cartão do bot.

## O que fica para depois (ordem sugerida)
escolha de microfone/fone · DMs e amigos · anexos e prévia de links · cargos e permissões (pacote `permissions` do doc 03) · lista virtualizada para canais grandes · servidor hospedado (VPS) com HTTPS · depois, o restante do roadmap.

## Desvios conscientes da arquitetura alvo (dívida registrada)
| Alvo (doc 03) | Na 1.0 | Por quê / como migrar |
|---|---|---|
| PostgreSQL + Redis + NATS | **SQLite embutido do Node** (`node:sqlite`), fan-out em memória, 1 processo | zero instalação e zero serviços; trocar o módulo `db` por Postgres e o fan-out por NATS quando houver mais de 1 servidor |
| Argon2id | **scrypt** (`node:crypto`) | sem dependência nativa; scrypt é aceito pela OWASP; migrar com *rehash* no login |
| Snowflake 64 bits | ID ordenado no tempo **de 53 bits** (ms desde 2026 × 1024 + sequência), exposto como **string** | cabe em `number`; a API já usa string, então a troca para 64 bits não muda o cliente |
| RESUME com replay | reconexão refaz o `READY` | simples e correto para poucos usuários |
| Cargos e 52 permissões | **dono × membro** | o pacote de permissões entra na 1.2 |
| Token no cofre do SO | token em `localStorage` do WebView | trocar por keychain/Stronghold na 1.6 |
| Lista virtualizada | lista comum + paginação de 50 | suficiente até alguns milhares de mensagens por canal |
| Servidor hospedado | servidor na máquina do dono | amigos na mesma rede usam `http://<IP-do-PC>:3000`; internet exige VPS ou túnel (1.6) |

## Arquitetura da 1.0
```
apps/desktop (Tauri + React) ──REST /api/*──►  apps/server (Fastify, Node 22)
            ▲                 ──WS   /gateway──►     ├─ node:sqlite  → data/aurora.db
            └──── eventos (DISPATCH) ◄──────────────┘  └─ fan-out em memória por servidor
packages/schema — tipos compartilhados (objetos da API e eventos do gateway)
```

## Como rodar
```bash
pnpm install
pnpm server            # API + gateway em http://localhost:3000 (dados em apps/server/data)
pnpm dev               # app desktop em modo desenvolvimento
pnpm build:desktop     # instalador 1.0.0
```
Para amigos na mesma rede: libere a porta 3000 no firewall do Windows e, na tela de login, use `http://<IP-do-PC>:3000`.

## Pronto quando (verificado em 2026-11-12)
- [x] Dois usuários conversam em tempo real (mensagem, edição, exclusão, digitando, presença) — UI + segundo usuário via API
- [x] Convite funciona entre contas diferentes
- [x] Reconexão automática após reiniciar o servidor — teste automático `reconnect.test.ts`
- [x] Teste de integração do servidor (REST + WebSocket) passando — `server.test.ts`
- [x] Typecheck e testes verdes — **43 testes** em 5 pacotes; servidor repetido 3× sem instabilidade
- [x] Instalador 1.0.0 gerado (NSIS **1,45 MB**, MSI 1,93 MB), instala e desinstala; o app real conecta ao servidor (CSP e CORS ok)

## Testes realizados
| Camada | Como | Resultado |
|---|---|---|
| Servidor | Vitest: integração REST + WebSocket com 3 usuários (cadastro, login, convite, mensagens, permissões, digitando, presença, paginação, logout), unidades (IDs, scrypt, limitador), reconexão do cliente do app | 21/21 |
| App | Vitest: reducer do estado (não lidas, ordem, deduplicação, edição/exclusão, digitando, reconexão), agrupamento de mensagens, tema, plataforma, contrato | 22/22 |
| Ponta a ponta (navegador) | interface com a "Ana" + script Node como "Bruno" | digitando, mensagem, edição e presença ao vivo nos dois sentidos |
| Ponta a ponta (app Tauri real) | WebView2 dirigido por CDP numa build só de teste (mesmo código e CSP; só liga a porta de depuração) | **15/15**: CSP/CORS, WebSocket, cadastro, convite, enviar, editar, apagar com confirmação, diálogo, membros, tema, sair |

Bugs achados e corrigidos durante os testes: diálogo ficava atrás do fundo escurecido (cliques fechavam o modal); botões de editar/apagar não recebiam clique sem hover prévio; corrida no desligamento do servidor (gateway consultava o banco já fechado); campos do login sem rótulo explícito; texto do convite apontava para um botão com outro nome.

## Começar a usar (passo a passo)
1. **Apague os dados de teste:** pare o servidor de teste e apague a pasta `apps/server/data` (só tem contas fictícias criadas durante os testes).
2. **Ligue o servidor e a voz:** `pnpm server` e, em outro terminal, `pnpm voice` (deixe as duas janelas abertas; na primeira vez, o Windows pergunta sobre o firewall — permita em **redes privadas** para amigos na mesma rede).
3. **Instale o app:** `apps/desktop/src-tauri/target/release/bundle/nsis/Aurora_1.0.0_x64-setup.exe`. Sem certificado de código, o SmartScreen mostra um aviso ("Mais informações" → "Executar assim mesmo").
4. **Crie sua conta** (servidor `http://localhost:3000`), crie um servidor e use **Convidar pessoas** para gerar um código.
5. **Amigos na mesma rede:** instalam o mesmo `.exe` e, no login, usam `http://<IP-do-seu-PC>:3000` (o servidor mostra esse endereço ao ligar).
