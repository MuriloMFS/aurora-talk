import type { AudioProcessorOptions, Track, TrackProcessor } from "livekit-client";
import { createNoiseFilter, createVoiceAudioContext, type NoiseFilterNode } from "./noise-filter";

/**
 * Tratamento do microfone antes de ir para a sala: supressão de ruído inteligente (opcional)
 * e volume (0–200%). Um só processador, porque a trilha do LiveKit aceita um por vez.
 * Usa um AudioContext próprio a 48 kHz (o filtro exige essa taxa).
 */
export class MicrophoneProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  readonly name = "aurora-microphone";
  processedTrack?: MediaStreamTrack;
  readonly denoise: boolean;
  /** O filtro inteligente não carregou (navegador sem suporte, erro): segue só com o volume. */
  denoiseFailed = false;
  private gainValue: number;
  private context: AudioContext | null = null;
  private filter: NoiseFilterNode | null = null;
  private gain: GainNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;

  /** `gain`: fator de volume (1 = 100%). `denoise`: passar pela supressão de ruído inteligente. */
  constructor({ gain, denoise }: { gain: number; denoise: boolean }) {
    this.gainValue = gain;
    this.denoise = denoise;
  }

  async init(options: AudioProcessorOptions): Promise<void> {
    await this.build(options);
  }

  async restart(options: AudioProcessorOptions): Promise<void> {
    this.teardown();
    await this.build(options);
  }

  async destroy(): Promise<void> {
    this.teardown();
  }

  setGain(value: number): void {
    this.gainValue = value;
    if (this.gain) this.gain.gain.value = value;
  }

  private async build({ track }: AudioProcessorOptions): Promise<void> {
    const context = createVoiceAudioContext();
    this.context = context;
    this.source = context.createMediaStreamSource(new MediaStream([track]));
    this.gain = context.createGain();
    this.gain.gain.value = this.gainValue;
    let head: AudioNode = this.source;
    if (this.denoise) {
      try {
        this.filter = await createNoiseFilter(context);
        head = head.connect(this.filter.node);
        this.denoiseFailed = false;
      } catch (error) {
        console.warn("[aurora] supressão de ruído inteligente indisponível; seguindo sem ela", error);
        this.denoiseFailed = true;
      }
    }
    const destination = context.createMediaStreamDestination();
    head.connect(this.gain).connect(destination);
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    this.processedTrack = destination.stream.getAudioTracks()[0];
  }

  private teardown(): void {
    this.source?.disconnect();
    this.filter?.destroy();
    this.gain?.disconnect();
    this.processedTrack?.stop();
    void this.context?.close().catch(() => undefined);
    this.source = null;
    this.filter = null;
    this.gain = null;
    this.context = null;
    this.processedTrack = undefined;
  }
}
