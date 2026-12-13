# Atraso da voz e do indicativo de fala (sala temporária)

Medido em 2026-12-12, no mesmo PC (Windows 11), com o LiveKit local (`--dev`) e dois Edge sem janela.
Um lado toca um trecho de voz real a cada 2,5 s, com chiado de fundo de microfone (~ -60 dB); o
outro registra quando o som chega e quando o quadro de quem fala acende. Como os dois usam o mesmo
relógio, a diferença é o atraso de ponta a ponta (sem a internet: na rede, soma-se o caminho).

| Situação | Voz chega | Indicativo acende | Indicativo apaga (depois da fala) |
|---|---|---|---|
| Antes, supressão inteligente (padrão) | ~126 ms | ~530 ms (420–725) | ~520 ms |
| Antes, sem filtro | — | ~575 ms (380–680) | — |
| **Depois**, supressão inteligente | ~126 ms | **~155 ms** (120–177) | ~420 ms |
| **Depois**, sem filtro | ~76 ms | **~134 ms** (103–172) | ~380 ms |

## O que mudou
- **Indicativo de fala:** vinha do servidor de voz, que avisa em ciclos de ~0,5 s com suavização.
  Agora cada aparelho mede o nível do som de cada pessoa (analisador de áudio, a cada 50 ms),
  acende na primeira leitura acima de ~-34 dBov e apaga 300 ms depois de baixar (para não piscar
  entre sílabas). O aviso do servidor fica só de reserva (`packages/platform/src/speaking.ts`).
  O servidor de voz **não repassa** o nível nos pacotes (`audioLevel` vem vazio em
  `getSynchronizationSources`), por isso o analisador.
- Vale para a sala pelo navegador e para o app no Windows (mesmo motor). O app no Linux usa o motor
  nativo e segue com o aviso do servidor.

## O que pesa na voz e opções
- **Supressão inteligente (GTCRN):** ~+50 ms de ponta a ponta nesta medição. Quem quiser o menor
  atraso pode escolher "Padrão do sistema" (Configurações → Voz).
- **Caminho de rede:** nos logs do LiveKit de produção (3 dias), 10 de 13 conexões passaram pelo
  retransmissor TURN da Cloudflare e 3 foram diretas por UDP. É a decisão de `docs/07-publicacao.md`
  (não abrir portas no roteador). Abrir **7882/udp** (e 7881/tcp) no roteador deixaria quem está fora
  ir direto ao servidor, sem o desvio pelo retransmissor — decisão de rede/segurança do dono.
- **Teste com silêncio digital absoluto** (sem chiado) dá ~0,9 s para a voz aparecer: é efeito do DTX
  com silêncio perfeito, que microfone real não tem. Não reflete uso real.
