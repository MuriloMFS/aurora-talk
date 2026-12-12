/**
 * Supressão de ruído inteligente: a rede neural GTCRN (código aberto) rodando num AudioWorklet.
 * Tira teclado, ventilador e barulhos de fundo sem estragar a voz — medido em docs/spikes/supressao-de-ruido.md.
 * Roda no próprio computador (nada sai daqui) e só com o AudioContext a 48 kHz (ou 16 kHz).
 */
import gtcrnWorkletUrl from "@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url";
import gtcrnWasmUrl from "@sapphi-red/web-noise-suppressor/gtcrn.wasm?url";

/** Taxa de amostragem dos contextos de áudio que passam pelo filtro. */
export const NOISE_FILTER_SAMPLE_RATE = 48_000;

/** Como tratar o ruído do microfone (como no Discord: inteligente, padrão do sistema ou nada). */
export type NoiseSuppression = "ai" | "standard" | "off";

/** A biblioteca só carrega quando o filtro é usado (ela define classes de AudioWorklet ao carregar). */
const library = () => import("@sapphi-red/web-noise-suppressor");
let binary: Promise<ArrayBuffer> | null = null;
const prepared = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * Baixa o modelo e confere que é WebAssembly de verdade: com um arquivo errado (404, página de erro)
 * o filtro não reclama, só devolve silêncio — e a pessoa ficaria muda sem saber.
 */
async function loadModel(): Promise<ArrayBuffer> {
  const response = await fetch(gtcrnWasmUrl);
  if (!response.ok) throw new Error(`Não deu para baixar o filtro de ruído (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  if (!WebAssembly.validate(bytes)) throw new Error("O arquivo do filtro de ruído veio corrompido.");
  return bytes;
}

/** O navegador consegue rodar o filtro inteligente? (AudioWorklet + WebAssembly) */
export function supportsNoiseFilter(): boolean {
  return typeof globalThis.AudioWorkletNode === "function" && typeof globalThis.WebAssembly === "object";
}

/** Um nó de áudio que tira o ruído. Chame `destroy()` ao desmontar (libera a memória do modelo). */
export interface NoiseFilterNode {
  node: AudioNode;
  destroy(): void;
}

export async function createNoiseFilter(context: AudioContext): Promise<NoiseFilterNode> {
  if (!supportsNoiseFilter()) throw new Error("Este navegador não roda a supressão de ruído inteligente.");
  if (context.sampleRate !== NOISE_FILTER_SAMPLE_RATE) throw new Error(`Supressão de ruído precisa de áudio a 48 kHz (veio ${context.sampleRate} Hz).`);
  const { GtcrnWorkletNode } = await library();
  binary ??= loadModel().catch((error: unknown) => {
    binary = null; // tenta de novo na próxima vez
    throw error;
  });
  const wasmBinary = await binary;
  let ready = prepared.get(context);
  if (!ready) {
    ready = context.audioWorklet.addModule(gtcrnWorkletUrl);
    prepared.set(context, ready);
  }
  await ready;
  const node = new GtcrnWorkletNode(context, { maxChannels: 1, wasmBinary });
  // O filtro só preenche o 1º canal: com entrada estéreo, a saída teria a voz num lado e silêncio
  // no outro, e a chamada (mono) faria a média — voz 6 dB mais baixa. Força tudo em mono.
  node.channelCount = 1;
  node.channelCountMode = "explicit";
  node.channelInterpretation = "speakers";
  return {
    node,
    destroy() {
      node.disconnect();
      node.destroy();
    },
  };
}

/** Contexto de áudio que o filtro aceita. */
export function createVoiceAudioContext(): AudioContext {
  return new AudioContext({ sampleRate: NOISE_FILTER_SAMPLE_RATE, latencyHint: "interactive" });
}
