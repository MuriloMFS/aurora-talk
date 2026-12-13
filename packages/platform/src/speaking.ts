/**
 * Quem está falando, decidido no próprio aparelho a partir do nível do som (0–1, linear).
 *
 * O servidor de voz também avisa quem fala, mas em ciclos de ~0,5 s com suavização: medimos de
 * 0,6 s a 2 s para acender. Aqui o nível chega a cada pacote, então acende em ~1 ciclo de leitura.
 * Acende rápido e apaga com uma folga curta, para não piscar entre as sílabas.
 */

/** ~ -34 dBov: acima disso é voz (o servidor usa -35 dBov). */
export const SPEAKING_ON_LEVEL = 0.02;
/** Abaixo disso por `SPEAKING_HOLD_MS` a pessoa parou de falar. */
export const SPEAKING_OFF_LEVEL = 0.012;
export const SPEAKING_HOLD_MS = 300;
/** De quanto em quanto tempo o nível é lido. */
export const SPEAKING_POLL_MS = 50;

export interface SpeakingState {
  speaking: boolean;
  /** Última vez (ms) que o nível passou do limite de "ainda falando". */
  lastLoud: number;
}

export const QUIET: SpeakingState = { speaking: false, lastLoud: 0 };

export function nextSpeaking(previous: SpeakingState, level: number, now: number): SpeakingState {
  if (level >= SPEAKING_ON_LEVEL) return { speaking: true, lastLoud: now };
  if (previous.speaking && level >= SPEAKING_OFF_LEVEL) return { speaking: true, lastLoud: now };
  if (previous.speaking && now - previous.lastLoud < SPEAKING_HOLD_MS) return previous;
  return { speaking: false, lastLoud: previous.lastLoud };
}

/**
 * Nível mais recente de quem envia o áudio, lido do próprio receptor WebRTC (vem em cada pacote).
 * Pacote velho (silêncio com DTX, ou a pessoa mutou) conta como silêncio.
 */
export function receiverLevel(
  receiver: Pick<RTCRtpReceiver, "getSynchronizationSources"> | undefined,
  clock: { perf: number; epoch: number },
  staleMs = 250,
): number | null {
  if (!receiver || typeof receiver.getSynchronizationSources !== "function") return null;
  const sources = receiver.getSynchronizationSources();
  // o servidor de voz pode não repassar o nível nos pacotes: aí quem mede é o analisador
  if (!sources.some((source) => typeof source.audioLevel === "number")) return null;
  let level = 0;
  for (const source of sources) {
    // a especificação usa o relógio de performance; navegadores antigos mandam hora de época
    const now = source.timestamp > 1e12 ? clock.epoch : clock.perf;
    if (now - source.timestamp > staleMs) continue;
    level = Math.max(level, source.audioLevel ?? 0);
  }
  return level;
}

/** Iguais? (evita avisar a tela sem mudança). */
export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}
