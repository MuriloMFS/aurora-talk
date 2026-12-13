import { AudioPresets, ConnectionState, DisconnectReason, Room, RoomEvent, Track, type AudioCaptureOptions, type LocalAudioTrack, type Participant, type RemoteAudioTrack, type RemoteTrack } from "livekit-client";
import { QUIET, SPEAKING_POLL_MS, nextSpeaking, receiverLevel, sameSet, type SpeakingState } from "./speaking";
import { DEFAULT_VOICE_SETTINGS, captureConstraints, type VoiceSettings } from "./audio";
import { MicrophoneProcessor } from "./gain-processor";
import { supportsNoiseFilter } from "./noise-filter";
import { MEDIA_CHAT_MAX, MEDIA_SOUND_PATTERN, type CameraFeed, type MediaCredentials, type MediaEngine, type MediaEngineEvents, type MediaParticipant, type PlatformInfo, type PlatformPort, type ScreenShare, type SystemAudioCapture, type VoiceConnectionState } from "./index";
import { parseChatPayload } from "./camera";

/** Tópico do canal de dados usado pelo chat da sala. */
const CHAT_TOPIC = "aurora-chat";
/** Tópico da mesa de sons: só o identificador do som. */
const SOUND_TOPIC = "aurora-som";

const isHost = (participant: Participant): boolean => {
  try {
    return (JSON.parse(participant.metadata || "{}") as { host?: unknown }).host === true;
  } catch {
    return false;
  }
};

function participantOf(participant: Participant, local: boolean): MediaParticipant {
  return {
    identity: participant.identity,
    name: participant.name || participant.identity,
    local,
    host: isHost(participant),
    microphone: participant.isMicrophoneEnabled,
    camera: participant.isCameraEnabled,
    screen: participant.isScreenShareEnabled,
  };
}
import { rtcConfigFor } from "./ice";
import { SCREEN_SHARE_PROFILES, canExcludeOwnAudio, displayMediaOptions, type ScreenShareOptions, type ScreenShareResult } from "./screen-share";

function toState(state: ConnectionState): VoiceConnectionState {
  switch (state) {
    case ConnectionState.Connecting:
      return "connecting";
    case ConnectionState.Connected:
      return "connected";
    case ConnectionState.Disconnected:
      return "disconnected";
    default:
      return "reconnecting"; // Reconnecting / SignalReconnecting
  }
}

type VideoTrack = Pick<RemoteTrack, "attach" | "detach">;

/** Configurações da pessoa no formato de captura do LiveKit. */
const captureOptions = (voice: VoiceSettings): AudioCaptureOptions => captureConstraints(voice) as AudioCaptureOptions;


function feedOf(identity: string, local: boolean, track: VideoTrack): CameraFeed {
  return {
    identity,
    local,
    attach(element) {
      track.attach(element);
      return () => void track.detach(element);
    },
  };
}

function shareOf(identity: string, local: boolean, track: VideoTrack): ScreenShare {
  return {
    identity,
    local,
    attach(element) {
      track.attach(element);
      return () => void track.detach(element);
    },
  };
}

/** MediaEngine sobre LiveKit (WebRTC do WebView2 no Windows). */
export class LiveKitMediaEngine implements MediaEngine {
  private room: Room | null = null;
  // "quem fala" medido aqui (ver speaking.ts); o aviso do servidor fica só de reserva
  private speakingTimer: ReturnType<typeof setInterval> | null = null;
  private speakingStates = new Map<string, SpeakingState>();
  private speakingNow: ReadonlySet<string> = new Set();
  private serverSpeakers: ReadonlySet<string> = new Set();
  private meterContext: AudioContext | null = null;
  private meters = new Map<string, { trackId: string; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; data: Float32Array<ArrayBuffer> }>();
  private events: MediaEngineEvents | null = null;
  private deafened = false;
  private readonly audioElements = new Set<HTMLMediaElement>();
  /** Telas remotas por identidade. */
  private readonly remoteShares = new Map<string, VideoTrack>();
  /** Câmeras remotas por identidade. */
  private readonly remoteCameras = new Map<string, VideoTrack>();
  readonly supports = { camera: true, chat: true, soundboard: true };
  /** Som do computador capturado pelo app (transmissão em andamento). */
  private systemAudio: SystemAudioCapture | null = null;
  /** Dispositivos, volumes e processamento escolhidos nas configurações. */
  private voice: VoiceSettings = DEFAULT_VOICE_SETTINGS;
  /** Microfone desligado pela pessoa (ou ensurdecida, ou sem permissão). */
  private userMuted = true;
  /** Apertar para falar: null = desligado; senão, se a tecla está apertada. */
  private pushToTalk: boolean | null = null;
  /** Mudanças do microfone em fila: apertar e soltar rápido não podem se atropelar. */
  private micQueue: Promise<void> = Promise.resolve();

  private readonly platform: PlatformPort;
  private readonly info: PlatformInfo;

  constructor(platform: PlatformPort, info: PlatformInfo) {
    this.platform = platform;
    this.info = info;
  }

  async join(credentials: MediaCredentials, events: MediaEngineEvents, options: { muted: boolean; deafened: boolean; voice?: VoiceSettings; pushToTalk?: boolean | null }): Promise<void> {
    await this.leave();
    if (options.voice) this.voice = options.voice;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      // microfone, cancelamento de eco, supressão de ruído e ganho automático conforme as configurações
      audioCaptureDefaults: captureOptions(this.voice),
      audioOutput: { deviceId: this.voice.outputDeviceId },
    });
    this.room = room;
    this.events = events;
    this.deafened = options.deafened;
    room.on(RoomEvent.ConnectionStateChanged, (state) => events.onStateChange(toState(state)));
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      this.serverSpeakers = new Set(speakers.map((p) => p.identity));
    });
    this.speakingTimer = setInterval(() => this.pollSpeaking(), SPEAKING_POLL_MS);
    room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      if (track.kind === Track.Kind.Audio) this.attachAudio(track);
      else if (publication.source === Track.Source.ScreenShare) {
        this.remoteShares.set(participant.identity, track);
        this.emitShares();
      } else if (publication.source === Track.Source.Camera) {
        this.remoteCameras.set(participant.identity, track);
        this.emitCameras();
      }
    });
    room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
      if (track.kind === Track.Kind.Audio) this.detachAudio(track);
      else if (publication.source === Track.Source.ScreenShare) {
        this.remoteShares.delete(participant.identity);
        this.emitShares();
      } else if (publication.source === Track.Source.Camera) {
        this.remoteCameras.delete(participant.identity);
        this.emitCameras();
      }
    });
    // quem está na sala e o que tem ligado (salas temporárias)
    for (const event of [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.ParticipantNameChanged,
      RoomEvent.ParticipantMetadataChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
    ] as const) {
      room.on(event, () => this.emitParticipants());
    }
    room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
      if (topic === SOUND_TOPIC && participant) {
        const sound = parseSoundPayload(payload);
        if (sound) events.onSound?.({ sound, identity: participant.identity, name: participant.name || participant.identity, local: false });
        return;
      }
      if (topic !== CHAT_TOPIC || !participant) return;
      const message = parseChatPayload(payload, MEDIA_CHAT_MAX);
      if (!message) return;
      events.onChatMessage?.({ ...message, identity: participant.identity, name: participant.name || participant.identity, at: Date.now(), local: false });
    });
    room.on(RoomEvent.Disconnected, (reason) => {
      if (this.room !== room) return; // saída pedida (leave): não é "fim"
      const ended =
        reason === DisconnectReason.PARTICIPANT_REMOVED
          ? "removed"
          : reason === DisconnectReason.ROOM_DELETED
            ? "room_closed"
            : reason === DisconnectReason.DUPLICATE_IDENTITY
              ? "replaced"
              : reason === DisconnectReason.CLIENT_INITIATED
                ? null
                : "lost";
      if (ended) events.onEnded?.(ended);
    });
    // Minha tela começou/parou (inclusive pelo botão "Parar de compartilhar" do sistema).
    room.on(RoomEvent.LocalTrackPublished, (publication) => publication.source === Track.Source.ScreenShare && this.emitShares());
    room.on(RoomEvent.LocalTrackUnpublished, (publication) => publication.source === Track.Source.ScreenShare && this.emitShares());

    events.onStateChange("connecting");
    const rtcConfig = rtcConfigFor(credentials);
    await room.connect(credentials.url, credentials.token, rtcConfig && { rtcConfig });
    this.userMuted = options.muted || options.deafened;
    this.pushToTalk = options.pushToTalk ?? null;
    await this.updateMicrophone();
    events.onStateChange("connected");
    this.emitParticipants();
  }

  async applyVoiceSettings(next: VoiceSettings): Promise<void> {
    const previous = this.voice;
    this.voice = next;
    const room = this.room;
    if (!room) return;
    room.options.audioCaptureDefaults = captureOptions(next);
    const captureChanged =
      previous.inputDeviceId !== next.inputDeviceId ||
      previous.echoCancellation !== next.echoCancellation ||
      previous.noiseSuppression !== next.noiseSuppression ||
      previous.autoGainControl !== next.autoGainControl;
    const microphone = this.microphone();
    if (captureChanged && microphone) await microphone.restartTrack(captureOptions(next));
    if (previous.outputDeviceId !== next.outputDeviceId) await room.switchActiveDevice("audiooutput", next.outputDeviceId);
    for (const element of this.audioElements) element.volume = next.outputVolume / 100;
    await this.applyMicrophoneProcessing();
  }

  private pollSpeaking(): void {
    const room = this.room;
    if (!room || !this.events) return;
    const now = Date.now();
    const clock = { perf: performance.now(), epoch: now };
    const next = new Set<string>();
    const decide = (identity: string, level: number | null) => {
      if (level === null) {
        if (this.serverSpeakers.has(identity)) next.add(identity); // sem leitura aqui: vale o servidor
        return;
      }
      const state = nextSpeaking(this.speakingStates.get(identity) ?? QUIET, level, now);
      this.speakingStates.set(identity, state);
      if (state.speaking) next.add(identity);
    };
    for (const participant of room.remoteParticipants.values()) {
      const publication = participant.getTrackPublication(Track.Source.Microphone);
      const track = publication?.track as RemoteAudioTrack | undefined;
      const muted = !publication || publication.isMuted || !track;
      decide(participant.identity, muted ? 0 : (receiverLevel(track.receiver, clock) ?? this.meterLevel(participant.identity, track.mediaStreamTrack)));
    }
    const microphone = this.microphone();
    const mine = microphone && !microphone.isMuted ? (microphone.sender?.track ?? microphone.mediaStreamTrack) : undefined;
    decide(room.localParticipant.identity, mine ? this.meterLevel(room.localParticipant.identity, mine) : 0);
    for (const identity of this.meters.keys()) {
      if (identity !== room.localParticipant.identity && !room.remoteParticipants.has(identity)) this.dropMeter(identity);
    }
    if (sameSet(next, this.speakingNow)) return;
    this.speakingNow = next;
    this.events.onSpeakingChange(next);
  }

  /** Nível (RMS, 0–1) de uma trilha de áudio, medido aqui; null = não deu para medir. */
  private meterLevel(identity: string, track: MediaStreamTrack | undefined): number | null {
    if (!track || track.readyState !== "live") return 0;
    try {
      this.meterContext ??= new AudioContext({ latencyHint: "interactive" });
      const context = this.meterContext;
      let meter = this.meters.get(identity);
      if (meter?.trackId !== track.id) {
        this.dropMeter(identity);
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        const source = context.createMediaStreamSource(new MediaStream([track]));
        source.connect(analyser);
        meter = { trackId: track.id, source, analyser, data: new Float32Array(analyser.fftSize) };
        this.meters.set(identity, meter);
      }
      if (context.state === "suspended") {
        void context.resume().catch(() => undefined);
        return null;
      }
      meter.analyser.getFloatTimeDomainData(meter.data);
      let sum = 0;
      for (const sample of meter.data) sum += sample * sample;
      return Math.sqrt(sum / meter.data.length);
    } catch {
      return null;
    }
  }

  private dropMeter(identity: string): void {
    const meter = this.meters.get(identity);
    if (!meter) return;
    meter.source.disconnect();
    this.meters.delete(identity);
  }

  private stopSpeakingDetection(): void {
    if (this.speakingTimer) clearInterval(this.speakingTimer);
    this.speakingTimer = null;
    for (const identity of [...this.meters.keys()]) this.dropMeter(identity);
    void this.meterContext?.close().catch(() => undefined);
    this.meterContext = null;
    this.speakingStates.clear();
    this.speakingNow = new Set();
    this.serverSpeakers = new Set();
  }

  private microphone(): LocalAudioTrack | undefined {
    return this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
  }

  /**
   * Volume 100% e sem filtro inteligente = trilha original. Senão, passa pelo processador
   * (filtro de ruído e/ou volume) antes de ir para a sala.
   */
  private async applyMicrophoneProcessing(): Promise<void> {
    const microphone = this.microphone();
    if (!microphone) return;
    const factor = this.voice.inputVolume / 100;
    const denoise = this.voice.noiseSuppression === "ai" && supportsNoiseFilter();
    const current = microphone.getProcessor();
    if (current instanceof MicrophoneProcessor && current.denoise === denoise) {
      if (factor === 1 && !denoise) await microphone.stopProcessor();
      else current.setGain(factor);
      return;
    }
    if (factor === 1 && !denoise) {
      if (current) await microphone.stopProcessor();
      return;
    }
    await microphone.setProcessor(new MicrophoneProcessor({ gain: factor, denoise }));
  }

  async leave(): Promise<void> {
    const room = this.room;
    this.room = null;
    this.stopSpeakingDetection();
    this.pushToTalk = null;
    this.userMuted = true;
    await this.stopSystemAudio();
    if (room) {
      room.removeAllListeners();
      await room.disconnect();
    }
    for (const element of this.audioElements) element.remove();
    this.audioElements.clear();
    this.remoteShares.clear();
    this.remoteCameras.clear();
    this.events?.onScreenSharesChange([]);
    this.events?.onCamerasChange?.([]);
    this.events?.onParticipantsChange?.([]);
    this.events = null;
  }

  async setMuted(muted: boolean): Promise<void> {
    this.userMuted = muted;
    await this.updateMicrophone();
  }

  async setPushToTalk(open: boolean | null): Promise<void> {
    this.pushToTalk = open;
    await this.updateMicrophone();
  }

  /** Aplica (em fila) o estado do microfone: mudo vence; no apertar para falar, só abre com a tecla. */
  private updateMicrophone(): Promise<void> {
    const run = this.micQueue.then(() => this.applyMicrophoneState());
    this.micQueue = run.catch(() => undefined);
    return run;
  }

  private async applyMicrophoneState(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const local = room.localParticipant;
    if (this.userMuted) {
      await local.setMicrophoneEnabled(false);
      return;
    }
    const open = this.pushToTalk !== false;
    const microphone = this.microphone();
    if (microphone) {
      // trilha já existe: abrir e fechar é só ligar/desligar o envio (rápido, sem pedir o dispositivo de novo)
      if (open && microphone.isMuted) await microphone.unmute();
      else if (!open && !microphone.isMuted) await microphone.mute();
      return;
    }
    if (open) {
      await local.setMicrophoneEnabled(true);
      await this.applyMicrophoneProcessing(); // o microfone nasceu agora
      return;
    }
    // apertar para falar com a tecla solta: prepara o microfone já fechado, para a 1ª fala não demorar
    const [track] = await local.createTracks({ audio: captureOptions(this.voice) });
    if (!track || this.room !== room) {
      track?.stop();
      return;
    }
    await track.mute();
    await local.publishTrack(track, { source: Track.Source.Microphone });
    await this.applyMicrophoneProcessing();
    if (this.pushToTalk !== false && !this.userMuted) await track.unmute(); // apertou enquanto preparava
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const element of this.audioElements) element.muted = deafened;
  }

  /**
   * Captura e publica separadamente vídeo e áudio: se o áudio do sistema falhar,
   * a tela continua no ar (o `setScreenShareEnabled` do LiveKit derrubaria tudo junto).
   */
  async startScreenShare(options: ScreenShareOptions): Promise<ScreenShareResult> {
    const room = this.room;
    if (!room) throw new Error("Entre num canal de voz para compartilhar a tela.");
    const profile = SCREEN_SHARE_PROFILES[options.quality];
    // App instalado: o som vem da captura nativa (sem as vozes da sala); o seletor fica só com a imagem.
    const nativeAudio = options.systemAudio && this.info.systemAudio === "native";
    const pickerAudio = options.systemAudio && !nativeAudio ? "picker" : "none";
    // Nada de await antes daqui: o seletor do sistema exige o clique recente da pessoa.
    const stream = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions(options, { audio: pickerAudio, excludeOwnAudio: canExcludeOwnAudio() }));
    const stopAll = () => stream.getTracks().forEach((track) => track.stop());
    const [video] = stream.getVideoTracks();
    if (!video) {
      stopAll();
      throw new DOMException("O sistema não entregou o vídeo da tela.", "NotReadableError");
    }
    if (this.room !== room) {
      stopAll(); // saiu da voz enquanto o seletor estava aberto
      throw new Error("Você saiu do canal de voz antes de escolher a tela.");
    }
    video.contentHint = profile.contentHint;
    try {
      await room.localParticipant.publishTrack(video, {
        source: Track.Source.ScreenShare,
        screenShareEncoding: { maxBitrate: profile.maxBitrate, maxFramerate: profile.frameRate },
        degradationPreference: profile.contentHint === "motion" ? "maintain-framerate" : "maintain-resolution",
      });
    } catch (error) {
      stopAll();
      throw error;
    }
    // "Parar de compartilhar" do sistema encerra o vídeo: o LiveKit despublica a tela; o som vai junto.
    video.addEventListener("ended", () => void this.unpublishScreenAudio(), { once: true });

    let audio: ScreenShareResult["audio"] = "none";
    let ownAudioExcluded = false;
    let sound: MediaStreamTrack | undefined;
    if (nativeAudio) {
      try {
        this.systemAudio = await this.platform.captureSystemAudio();
        sound = this.systemAudio.track;
        ownAudioExcluded = true; // o Rust exclui a árvore de processos do Aurora
      } catch (error) {
        audio = "failed";
        console.warn("[aurora] a tela foi, mas o som do computador não", error);
      }
    } else {
      sound = stream.getAudioTracks()[0];
      // O que vale é o que o navegador aplicou de fato, não o que pedimos.
      ownAudioExcluded = (sound?.getSettings() as { restrictOwnAudio?: boolean } | undefined)?.restrictOwnAudio === true;
    }
    if (sound) {
      try {
        await room.localParticipant.publishTrack(sound, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: AudioPresets.musicHighQualityStereo,
          forceStereo: true,
          dtx: false,
        });
        audio = "shared";
      } catch (error) {
        await this.stopSystemAudio();
        sound.stop();
        audio = "failed";
        console.warn("[aurora] a tela foi, mas o som do computador não", error);
      }
    }
    this.emitShares();
    return { audio, ownAudioExcluded };
  }

  private async unpublishScreenAudio(): Promise<void> {
    const track = this.room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track;
    if (track) await this.room?.localParticipant.unpublishTrack(track);
    await this.stopSystemAudio();
  }

  private async stopSystemAudio(): Promise<void> {
    const capture = this.systemAudio;
    this.systemAudio = null;
    await capture?.stop();
  }

  async stopScreenShare(): Promise<void> {
    await this.room?.localParticipant.setScreenShareEnabled(false);
    await this.stopSystemAudio();
    this.emitShares();
  }

  async setCameraEnabled(enabled: boolean, deviceId?: string): Promise<void> {
    const room = this.room;
    if (!room) throw new Error("Entre na sala para ligar a câmera.");
    await room.localParticipant.setCameraEnabled(enabled, enabled ? { deviceId: deviceId || undefined, resolution: { width: 1280, height: 720, frameRate: 30 } } : undefined);
    this.emitCameras();
    this.emitParticipants();
  }

  async sendChat(text: string): Promise<void> {
    const room = this.room;
    if (!room) throw new Error("Entre na sala para escrever no chat.");
    const clean = text.trim().slice(0, MEDIA_CHAT_MAX);
    if (!clean) return;
    const id = globalThis.crypto.randomUUID();
    await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ id, text: clean })), { reliable: true, topic: CHAT_TOPIC });
    const me = room.localParticipant;
    this.events?.onChatMessage?.({ id, identity: me.identity, name: me.name || me.identity, text: clean, at: Date.now(), local: true });
  }

  async sendSound(sound: string): Promise<void> {
    const room = this.room;
    if (!room) throw new Error("Entre na sala para tocar um som.");
    if (!MEDIA_SOUND_PATTERN.test(sound)) throw new Error("Som desconhecido.");
    await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ sound })), { reliable: true, topic: SOUND_TOPIC });
    const me = room.localParticipant;
    this.events?.onSound?.({ sound, identity: me.identity, name: me.name || me.identity, local: true });
  }

  private emitCameras(): void {
    const room = this.room;
    if (!room || !this.events?.onCamerasChange) return;
    const feeds: CameraFeed[] = [];
    const local = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    if (local && !local.isMuted) feeds.push(feedOf(room.localParticipant.identity, true, local));
    for (const [identity, track] of this.remoteCameras) feeds.push(feedOf(identity, false, track));
    this.events.onCamerasChange(feeds);
  }

  private emitParticipants(): void {
    const room = this.room;
    if (!room || !this.events?.onParticipantsChange) return;
    this.events.onParticipantsChange([participantOf(room.localParticipant, true), ...[...room.remoteParticipants.values()].map((p) => participantOf(p, false))]);
  }

  private emitShares(): void {
    const room = this.room;
    if (!room || !this.events) return;
    const shares: ScreenShare[] = [];
    const local = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track;
    if (local) shares.push(shareOf(room.localParticipant.identity, true, local));
    for (const [identity, track] of this.remoteShares) shares.push(shareOf(identity, false, track));
    this.events.onScreenSharesChange(shares);
  }

  private attachAudio(track: RemoteTrack): void {
    const element = track.attach();
    element.muted = this.deafened;
    element.volume = this.voice.outputVolume / 100;
    element.hidden = true;
    element.dataset.auroraVoice = "remote-audio";
    document.body.appendChild(element);
    this.audioElements.add(element);
  }

  private detachAudio(track: RemoteTrack): void {
    for (const element of track.detach()) {
      element.remove();
      this.audioElements.delete(element);
    }
  }
}

/** Som da mesa vindo de outra pessoa: só `{ sound }` com um identificador curto; o resto é ignorado. */
export function parseSoundPayload(payload: Uint8Array): string | null {
  if (payload.byteLength > 200) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(payload)) as { sound?: unknown };
    return typeof data?.sound === "string" && MEDIA_SOUND_PATTERN.test(data.sound) ? data.sound : null;
  } catch {
    return null;
  }
}
