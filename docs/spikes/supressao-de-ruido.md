# Supressão de ruído inteligente — medição, 12/12/2026

**O que entrou:** a rede neural **GTCRN** (código aberto, via `@sapphi-red/web-noise-suppressor` 0.4.2, MIT) roda num AudioWorklet antes do microfone ir para a sala (`packages/platform/src/noise-filter.ts`).
- Fica no próprio computador: nada sai daqui.
- Vale para o app no Windows, a versão web e a sala temporária.
- No Linux, o motor nativo ainda usa a supressão do WebRTC (pendente).
- Com o filtro ligado, a supressão do navegador fica desligada, porque as duas juntas abafam a voz.

## 1. Escolha do modelo (offline, mesma entrada para todos)
- **Montagem:**
  - voz limpa gerada pelo TTS do Windows (Maria, pt-BR), 48 kHz;
  - três ruídos misturados com SNR de 5 dB: ventilador (ruído rosa + zumbido de 120 Hz), teclado (cliques curtos) e conversa ao fundo (duas vozes em inglês);
  - 1,5 s só de ruído antes da fala;
  - filtros rodando em Edge headless com `OfflineAudioContext`.
- **Métricas:**
  - SI-SDR contra a voz limpa: quanto maior, mais parecido com a voz original;
  - "ruído sozinho": quanto o trecho sem fala baixou;
  - atraso do filtro;
  - custo em fração do tempo real, num núcleo deste PC.
- **Script:** `ruido/medir.mjs` (rascunho da sessão).

| Ruído | Entrada (SI-SDR) | RNNoise | GTCRN | Ruído sozinho: RNNoise / GTCRN |
|---|---|---|---|---|
| nenhum (voz limpa) | — | 12,1 dB | **32,6 dB** | — |
| ventilador | 4,4 dB | 7,9 dB | **11,6 dB** | −6,5 / **−17,7 dB** |
| teclado | 3,7 dB | 9,4 dB | **27,0 dB** | −2,4 / **−62,4 dB** |
| conversa ao fundo | 3,9 dB | 3,5 dB | 4,7 dB | −1,2 / −0,9 dB |

| | RNNoise | GTCRN |
|---|---|---|
| Atraso | 20,7 ms | 31,9 ms |
| Custo | ~1,3% do tempo real | ~4% do tempo real |
| Volume da voz limpa (entrada −27,3 dB) | −27,5 dB | −27,4 dB |

- **Conclusão:** o GTCRN ganha em tudo que importa.
  - Quase não mexe na voz limpa (32,6 dB contra 12,1 dB do RNNoise, que deforma a voz).
  - Tira teclado e ventilador muito melhor.
  - Custa mais (cerca de 4% de um núcleo) e atrasa uns 11 ms a mais, ainda dentro do aceitável para voz.
- **Limite honesto:** conversa de outras pessoas ao fundo quase não sai (é voz também). Nenhum dos dois resolve isso.
- **A supressão de hoje (WebRTC do navegador)** foi gravada em tempo real pelo microfone falso.
  - Tirou −19 dB do ventilador e −11 dB do teclado no trecho sem fala.
  - O SI-SDR dela não é comparável: a gravação em tempo real escorrega alguns milissegundos e a métrica não perdoa isso.

## 2. Numa chamada de verdade (ponta a ponta)
- **Montagem:**
  - LiveKit local;
  - servidor descartável;
  - página da sala compilada;
  - dois Edge headless: um fala pelo microfone falso com o arquivo, o outro grava o que chega;
  - 16 s gravados por rodada;
  - "piso" = 10% dos trechos mais baixos; "fala" = 10% mais altos.
- **Script:** `ruido-e2e.mjs`.

| Caso | Piso | Fala |
|---|---|---|
| teclado, sem filtro | −66,0 dB | −19,6 dB |
| teclado, com filtro | **−85,6 dB** | −20,0 dB |
| voz limpa, sem filtro | −97,6 dB | −19,0 dB |
| voz limpa, com filtro | −93,8 dB | −19,2 dB |

- **Resultado:** o ruído do teclado cai **19,6 dB** e a voz chega no mesmo volume (−0,2 dB).

## Problemas achados no caminho (corrigidos)
- **O servidor não entregava `.wasm`.** O filtro recebia uma página de erro e devolvia silêncio, deixando a pessoa muda sem aviso.
  - Agora o servidor entrega `application/wasm`.
  - O filtro confere o arquivo (`WebAssembly.validate`) e, se vier errado, segue sem filtro, com a voz passando.
- **Voz 6 dB mais baixa.** O filtro só preenche o 1º canal; com saída estéreo, a chamada fazia a média com um canal mudo. O nó agora trabalha em mono.
- **CSP.** A página da sala e o app ganharam `'wasm-unsafe-eval'`. Isso libera só a compilação de WebAssembly; `eval` de JavaScript continua proibido.
