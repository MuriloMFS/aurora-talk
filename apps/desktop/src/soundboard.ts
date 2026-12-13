/**
 * Mesa de sons da chamada. Todos os sons são ORIGINAIS: sintetizados na hora com Web Audio
 * (osciladores, ruído e filtros), sem arquivos — nada de sons de outros apps (identidade original).
 * Quem toca manda só o identificador pelo canal de dados; cada aparelho sintetiza o som.
 */

export const SOUNDBOARD_IDS = ["pato", "buzina", "grilos", "aplausos", "trombone", "badum", "sino", "vitoria"] as const;
export type SoundboardId = (typeof SOUNDBOARD_IDS)[number];

export interface SoundboardSound {
  id: SoundboardId;
  label: string;
  emoji: string;
  /** Duração aproximada, em segundos (para o aviso no bloco de quem tocou). */
  seconds: number;
}

export const SOUNDBOARD: readonly SoundboardSound[] = [
  { id: "pato", label: "Pato", emoji: "🦆", seconds: 0.6 },
  { id: "buzina", label: "Buzina", emoji: "📯", seconds: 1.4 },
  { id: "grilos", label: "Grilos", emoji: "🦗", seconds: 2 },
  { id: "aplausos", label: "Aplausos", emoji: "👏", seconds: 2.2 },
  { id: "trombone", label: "Trombone triste", emoji: "🎺", seconds: 2.4 },
  { id: "badum", label: "Ba-dum-tss", emoji: "🥁", seconds: 1.6 },
  { id: "sino", label: "Sino", emoji: "🔔", seconds: 1.8 },
  { id: "vitoria", label: "Vitória", emoji: "🎉", seconds: 1.5 },
];

export const isSoundboardId = (value: unknown): value is SoundboardId => typeof value === "string" && (SOUNDBOARD_IDS as readonly string[]).includes(value);

/** Volume da mesa de sons, em % (0–100), guardado no aparelho. */
export const SOUNDBOARD_VOLUME_DEFAULT = 60;

/** Quanto esperar entre dois sons da mesma pessoa (quem toca e quem ouve aplicam). */
export const SOUNDBOARD_COOLDOWN_MS = 1500;

/** Aceita o som de `identity` agora? Guarda o último instante por pessoa (anti-spam de quem ouve). */
export function soundboardGate(last: Map<string, number>, identity: string, now: number, cooldown = SOUNDBOARD_COOLDOWN_MS): boolean {
  const previous = last.get(identity);
  if (previous !== undefined && now - previous < cooldown) return false;
  last.set(identity, now);
  return true;
}

type Recipe = (ctx: AudioContext, out: AudioNode, t: number) => void;

/** Envelope: sobe rápido, segura e cai até sumir. */
function envelope(ctx: AudioContext, t: number, attack: number, hold: number, release: number, peak = 1): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
  return g;
}

function osc(ctx: AudioContext, type: OscillatorType, freq: number, t: number, stop: number): OscillatorNode {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.start(t);
  o.stop(stop);
  return o;
}

let noiseBuffer: AudioBuffer | null = null;
function noise(ctx: AudioContext, t: number, stop: number): AudioBufferSourceNode {
  if (!noiseBuffer || noiseBuffer.sampleRate !== ctx.sampleRate) {
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  src.start(t, Math.random());
  src.stop(stop);
  return src;
}

function filter(ctx: AudioContext, type: BiquadFilterType, freq: number, q = 1): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

/** Vibrato (oscilador lento somado à frequência). */
function vibrato(ctx: AudioContext, target: AudioParam, rate: number, depth: number, t: number, stop: number) {
  const lfo = osc(ctx, "sine", rate, t, stop);
  const amount = ctx.createGain();
  amount.gain.value = depth;
  lfo.connect(amount).connect(target);
}

const RECIPES: Record<SoundboardId, Recipe> = {
  // dois "quá" nasais: dente de serra caindo de tom, passando por um filtro de voz
  pato(ctx, out, t) {
    for (const [at, from] of [[0, 620], [0.28, 560]] as const) {
      const start = t + at;
      const o = osc(ctx, "sawtooth", from, start, start + 0.24);
      o.frequency.exponentialRampToValueAtTime(from * 0.6, start + 0.2);
      const formant = filter(ctx, "bandpass", 1300, 3);
      formant.frequency.setValueAtTime(1500, start);
      formant.frequency.exponentialRampToValueAtTime(900, start + 0.2);
      o.connect(formant).connect(envelope(ctx, start, 0.01, 0.12, 0.1, 0.9)).connect(out);
    }
  },
  // três toques de buzina de estádio: acorde de dente de serra desafinado, o último longo
  buzina(ctx, out, t) {
    for (const [at, hold] of [[0, 0.16], [0.26, 0.16], [0.52, 0.62]] as const) {
      const start = t + at;
      const tone = filter(ctx, "lowpass", 2600, 0.7);
      const env = envelope(ctx, start, 0.02, hold, 0.12, 0.5);
      for (const f of [440, 443, 554, 659]) {
        const o = osc(ctx, "sawtooth", f, start, start + hold + 0.2);
        vibrato(ctx, o.frequency, 6, 4, start, start + hold + 0.2);
        o.connect(tone);
      }
      tone.connect(env).connect(out);
    }
  },
  // noite quieta: cricris agudos em grupos, com o pulso rápido de um grilo
  grilos(ctx, out, t) {
    for (let chirp = 0; chirp < 4; chirp++) {
      const start = t + chirp * 0.5;
      const o = osc(ctx, "sine", 4300, start, start + 0.3);
      const pulse = ctx.createGain();
      pulse.gain.value = 0;
      const lfo = osc(ctx, "square", 30, start, start + 0.3);
      const depth = ctx.createGain();
      depth.gain.value = 0.5;
      lfo.connect(depth).connect(pulse.gain);
      o.connect(pulse).connect(envelope(ctx, start, 0.01, 0.16, 0.1, 0.35)).connect(out);
    }
  },
  // plateia: muitas palmas curtas (ruído filtrado) em momentos aleatórios, crescendo e sumindo
  aplausos(ctx, out, t) {
    const claps = 70;
    for (let i = 0; i < claps; i++) {
      const at = t + Math.random() * 2;
      const n = noise(ctx, at, at + 0.06);
      const band = filter(ctx, "bandpass", 1200 + Math.random() * 1600, 1.2);
      const loud = 0.25 + 0.35 * Math.sin(((at - t) / 2) * Math.PI);
      n.connect(band).connect(envelope(ctx, at, 0.002, 0.008, 0.04, loud)).connect(out);
    }
  },
  // "uó, uó, uó, uóóó": quatro notas descendo, a última tremendo
  trombone(ctx, out, t) {
    const notes = [[233.08, 0, 0.36], [220, 0.42, 0.36], [207.65, 0.84, 0.36], [196, 1.26, 1]] as const;
    for (const [f, at, dur] of notes) {
      const start = t + at;
      const o = osc(ctx, "sawtooth", f, start, start + dur + 0.15);
      o.frequency.setValueAtTime(f * 1.03, start);
      o.frequency.exponentialRampToValueAtTime(f, start + 0.08);
      if (dur > 0.5) vibrato(ctx, o.frequency, 5, 5, start + 0.2, start + dur + 0.15);
      const mute = filter(ctx, "lowpass", 700, 4);
      mute.frequency.setValueAtTime(400, start);
      mute.frequency.exponentialRampToValueAtTime(1200, start + 0.12);
      mute.frequency.exponentialRampToValueAtTime(600, start + dur);
      o.connect(mute).connect(envelope(ctx, start, 0.04, dur - 0.1, 0.12, 0.6)).connect(out);
    }
  },
  // piada de bateria: dois tambores e o prato chiado
  badum(ctx, out, t) {
    for (const [at, from] of [[0, 210], [0.18, 150]] as const) {
      const start = t + at;
      const o = osc(ctx, "sine", from, start, start + 0.35);
      o.frequency.exponentialRampToValueAtTime(from * 0.5, start + 0.3);
      o.connect(envelope(ctx, start, 0.003, 0.02, 0.28, 0.9)).connect(out);
      const hit = noise(ctx, start, start + 0.06);
      hit.connect(filter(ctx, "bandpass", 900, 1)).connect(envelope(ctx, start, 0.002, 0.01, 0.05, 0.3)).connect(out);
    }
    const crash = t + 0.42;
    const n = noise(ctx, crash, crash + 1.2);
    n.connect(filter(ctx, "highpass", 6000, 0.7)).connect(envelope(ctx, crash, 0.004, 0.05, 1.05, 0.45)).connect(out);
  },
  // sino de balcão: parciais inarmônicas que somem devagar
  sino(ctx, out, t) {
    for (const [ratio, gain, decay] of [[1, 0.5, 1.6], [2.76, 0.25, 1], [5.4, 0.12, 0.6], [8.93, 0.06, 0.35]] as const) {
      const o = osc(ctx, "sine", 880 * ratio, t, t + decay + 0.1);
      o.connect(envelope(ctx, t, 0.003, 0, decay, gain)).connect(out);
    }
  },
  // fanfarra curtinha subindo até um acorde maior
  vitoria(ctx, out, t) {
    const notes = [[523.25, 0, 0.12], [659.25, 0.13, 0.12], [783.99, 0.26, 0.12], [1046.5, 0.4, 0.9]] as const;
    for (const [f, at, dur] of notes) {
      const start = t + at;
      const tone = filter(ctx, "lowpass", 3000, 0.7);
      for (const detune of [0, 4]) osc(ctx, "square", f + detune, start, start + dur + 0.2).connect(tone);
      tone.connect(envelope(ctx, start, 0.01, dur * 0.6, dur * 0.4 + 0.15, 0.22)).connect(out);
    }
    for (const f of [659.25, 783.99]) {
      const start = t + 0.4;
      osc(ctx, "triangle", f, start, start + 1.1).connect(envelope(ctx, start, 0.02, 0.4, 0.6, 0.2)).connect(out);
    }
  },
};

let shared: AudioContext | null = null;
let sharedSink = "default";

/** Saída de som da mesa (a mesma escolhida para a chamada). */
export function setSoundboardOutput(deviceId: string): void {
  sharedSink = deviceId || "default";
  applySoundboardSink();
}
function applySoundboardSink() {
  const context = shared as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
  // "" = padrão do sistema
  void context?.setSinkId?.(sharedSink === "default" ? "" : sharedSink).catch(() => undefined);
}

/** Toca um som da mesa neste aparelho, no volume pedido (0–100). Sem Web Audio, fica em silêncio. */
export function playSoundboard(id: SoundboardId, volume: number): void {
  if (volume <= 0 || typeof AudioContext === "undefined") return;
  if (!shared) {
    shared = new AudioContext();
    applySoundboardSink();
  }
  if (shared.state === "suspended") void shared.resume();
  const master = shared.createGain();
  master.gain.value = Math.min(1, volume / 100) * 0.8;
  // compressor evita estouro quando várias pessoas tocam ao mesmo tempo
  const limiter = shared.createDynamicsCompressor();
  master.connect(limiter).connect(shared.destination);
  RECIPES[id](shared, master, shared.currentTime + 0.02);
}

/** Para os testes: toda receita existe para todo som da lista. */
export const hasRecipe = (id: SoundboardId): boolean => typeof RECIPES[id] === "function";
