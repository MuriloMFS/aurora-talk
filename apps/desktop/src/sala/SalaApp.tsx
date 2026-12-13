import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  AudioWaveform,
  Check,
  CircleAlert,
  Clock,
  Copy,
  Crown,
  Globe,
  Lock,
  LockOpen,
  LogOut,
  Maximize2,
  MessageSquare,
  Minimize2,
  Mic,
  MicOff,
  MonitorUp,
  MoreVertical,
  Music,
  PhoneOff,
  Pin as PinIcon,
  PinOff,
  ScreenShareOff,
  Send,
  Settings2,
  Volume2,
  UserMinus,
  Users,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { LIMITS, type TempRoomEndReason, type TempRoomInfo, type TempRoomJoinResponse } from "@aurora/schema";
import {
  DEFAULT_VOICE_SETTINGS,
  MEDIA_CHAT_MAX,
  canShareScreen,
  createMediaEngine,
  createPlatform,
  listAudioDevices,
  listCameras,
  startCameraPreview,
  startMicrophoneTest,
  supportsNoiseFilter,
  supportsOutputSelection,
  type AudioDevice,
  type CameraDevice,
  type CameraFeed,
  type CameraPreview,
  type MediaChatMessage,
  type MediaEndReason,
  type MediaEngine,
  type MediaParticipant,
  type MicrophoneTest,
  type PlatformInfo,
  type ScreenShare,
  type VoiceConnectionState,
  type VoiceSettings,
} from "@aurora/platform";
import { ScreenShareDialog, type ShareEnvironment } from "../ui/ScreenShareDialog";
import { SoundPlayer } from "../sounds";
import { SOUNDBOARD, SOUNDBOARD_COOLDOWN_MS, SOUNDBOARD_VOLUME_DEFAULT, isSoundboardId, playSoundboard, setSoundboardOutput, soundboardGate } from "../soundboard";
import { ApiClient, ApiError } from "../net/api";
import { avatarIndex, initials } from "../messages";
import { appendChat, codeFromPath, fitGrid, joinSound, livePin, roomMemory, durationText, endedText, hostKeyFromHash, remainingText, stageLayout, type Pin } from "./room-view";

const ICON = { size: 20, strokeWidth: 1.75, "aria-hidden": true } as const;
const ICON_SM = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;
/** Ícones da barra da chamada: um pouco maiores e com traço firme, para não serrilhar em tela a 100%. */
const ICON_CONTROL = { size: 22, strokeWidth: 2, "aria-hidden": true } as const;

/** Sons da sala (sintetizados, originais): entrada para todos, saída só para quem sai. */
const roomSounds = new SoundPlayer();
const NAME_KEY = "aurora.sala.nome";
const NOISE_KEY = "aurora.sala.ruido";
const SOUNDBOARD_KEY = "aurora.sala.mesa";
const SPEAKER_KEY = "aurora.sala.saida";

/** Voz na sala: o microfone escolhido e, ligada, a supressão de ruído inteligente (senão, a básica do navegador). */
const roomVoice = (micId: string, noise: boolean, speakerId = "default"): VoiceSettings => ({
  ...DEFAULT_VOICE_SETTINGS,
  inputDeviceId: micId,
  outputDeviceId: speakerId,
  noiseSuppression: noise && supportsNoiseFilter() ? "ai" : "standard",
});
/** Servidor da sala: o próprio endereço da página (navegador) ou o servidor do app (dentro do Aurora). */
const ApiContext = createContext<ApiClient>(new ApiClient(window.location.origin));

const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* armazenamento bloqueado: só não lembra */
    }
  },
  session(key: string, value?: string): string | null {
    try {
      if (value !== undefined) window.sessionStorage.setItem(key, value);
      return window.sessionStorage.getItem(key);
    } catch {
      return value ?? null;
    }
  },
};

/** Erro de microfone/câmera do navegador em linguagem de gente (o que houve + o que fazer). */
function deviceErrorText(error: unknown, what: "microfone" | "câmera"): string {
  const name = (error as { name?: string } | null)?.name;
  const camera = what === "câmera";
  if (name === "NotAllowedError")
    return camera ? "O navegador bloqueou a câmera. Libere no cadeado da barra de endereço e tente de novo." : "O navegador bloqueou o microfone. Libere no cadeado da barra de endereço e tente de novo.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return camera ? "Nenhuma câmera encontrada. Conecte uma e tente de novo." : "Nenhum microfone encontrado. Conecte um e tente de novo.";
  if (name === "NotReadableError") return camera ? "A câmera está em uso por outro programa. Feche-o e tente de novo." : "O microfone está em uso por outro programa. Feche-o e tente de novo.";
  return camera ? "Não deu para abrir a câmera. Tente de novo." : "Não deu para abrir o microfone. Tente de novo.";
}

/** "Criada por Murilo em Servidor X" (sem o servidor quando o bot não mandou). */
function originText(room: TempRoomInfo): string {
  return room.guildName ? `${room.creatorName} · ${room.guildName}` : `Criada por ${room.creatorName}`;
}

/** Vaga aleatória deste navegador (128 bits). */
function newSeat(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function joinErrorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  const name = (error as { name?: string } | null)?.name;
  if (name === "NotAllowedError") return "O navegador bloqueou o microfone. Libere no cadeado da barra de endereço, ou entre com o microfone desligado.";
  return "Não deu para conectar à chamada. Confira a sua internet e tente de novo.";
}

/** Iniciais em círculo com a cor derivada da identidade (mesma regra do app). */
function Initials({ id, name, size = "lg", speaking = false }: { id: string; name: string; size?: "md" | "lg" | "xl"; speaking?: boolean }) {
  return (
    <span className={`avatar avatar--${size}${speaking ? " avatar--speaking" : ""}`} data-avatar={avatarIndex(id)} aria-hidden="true">
      <span>{initials(name || "?")}</span>
    </span>
  );
}

/** Liga um vídeo (câmera ou tela) a um <video> enquanto o componente existir. */
function MediaVideo({ source, className, label, mirrored = false }: { source: { attach(el: HTMLVideoElement): () => void }; className: string; label: string; mirrored?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return source.attach(element);
  }, [source]);
  return <video ref={ref} className={`${className}${mirrored ? " sala-video--mirrored" : ""}`} autoPlay playsInline muted aria-label={label} />;
}

type Phase =
  | { kind: "loading" }
  | { kind: "missing"; message: string }
  | { kind: "lobby"; room: TempRoomInfo }
  | { kind: "room"; room: TempRoomInfo; join: TempRoomJoinResponse }
  | { kind: "ended"; room: TempRoomInfo | null; reason: TempRoomEndReason | MediaEndReason | "left" | null };

export interface SalaAppProps {
  /** Código da sala (padrão: o do endereço `/s/<código>`). */
  code?: string;
  /** Endereço do servidor (padrão: o da página). */
  apiBase?: string;
  /** Nome já sabido (dentro do app: o nome da conta). */
  defaultName?: string;
  /** Dentro do app: voltar para o Aurora. */
  onClose?: () => void;
}

export function SalaApp({ code: codeProp, apiBase, defaultName, onClose }: SalaAppProps = {}) {
  const code = useMemo(() => codeProp ?? codeFromPath(window.location.pathname), [codeProp]);
  const api = useMemo(() => new ApiClient(apiBase ?? window.location.origin), [apiBase]);
  // vaga e segredo do anfitrião ficam no navegador até a sala acabar: recarregar ou reabrir o link
  // volta como a mesma pessoa (e como anfitrião, se for)
  const memory = useMemo(() => {
    if (!code) return null;
    const fromHash = codeProp ? null : hostKeyFromHash(window.location.hash);
    // tira o segredo da barra de endereço (captura de tela, histórico compartilhado)
    if (fromHash) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    try {
      return roomMemory(window.localStorage, code, Date.now(), newSeat, fromHash);
    } catch {
      return { seat: newSeat(), until: 0, ...(fromHash && { hostKey: fromHash }) };
    }
  }, [code, codeProp]);
  const hostKey = memory?.hostKey ?? null;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  // "Abrir no app" do cartão do Discord chega como ?app=1: tenta o app instalado antes de seguir no navegador
  const [handoff, setHandoff] = useState(() => !codeProp && new URLSearchParams(window.location.search).get("app") === "1");

  const load = useCallback(async () => {
    if (!code) {
      setPhase({ kind: "missing", message: "O link está incompleto. Copie o link inteiro do Discord e tente de novo." });
      return;
    }
    try {
      const room = await api.room(code);
      setPhase(room.endedAt !== null ? { kind: "ended", room, reason: room.endReason } : { kind: "lobby", room });
    } catch (error) {
      setPhase({ kind: "missing", message: error instanceof ApiError ? error.message : "Não deu para falar com o Aurora. Confira a sua internet e recarregue a página." });
    }
  }, [code, api]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (onClose) return; // dentro do app o título da janela é do app
    const title = phase.kind === "lobby" || phase.kind === "room" ? phase.room.title : "Sala";
    document.title = `${title} · Aurora`;
  }, [phase, onClose]);

  return <ApiContext.Provider value={api}>{render()}</ApiContext.Provider>;

  function render() {
  if (handoff && code && (phase.kind === "lobby" || phase.kind === "loading")) {
    return (
      <AppHandoff
        code={code}
        onBrowser={() => {
          window.history.replaceState(null, "", window.location.pathname);
          setHandoff(false);
        }}
      />
    );
  }
  switch (phase.kind) {
    case "loading":
      return (
        <main className="sala-center" aria-busy="true">
          <p className="sala-muted">Abrindo a sala…</p>
        </main>
      );
    case "missing":
      return <CenterCard title="Sala não encontrada" text={phase.message} onClose={onClose} />;
    case "ended": {
      const { title, text } = endedText(phase.reason);
      const canReturn = phase.reason === "left" || phase.reason === "lost";
      return (
        <CenterCard
          title={title}
          text={text}
          extra={phase.room?.endedAt ? `${phase.room.title} · durou ${durationText(phase.room.endedAt - phase.room.createdAt)}` : undefined}
          action={canReturn ? { label: "Voltar para a sala", onClick: () => void load() } : undefined}
          onClose={onClose}
        />
      );
    }
    case "lobby":
      return <Lobby room={phase.room} code={code!} hostKey={hostKey} seat={memory?.seat} defaultName={defaultName} onClose={onClose} onJoined={(join) => setPhase({ kind: "room", room: join.room, join })} />;
    case "room":
      return (
        <RoomView
          code={code!}
          hostKey={hostKey}
          inApp={Boolean(codeProp)}
          initial={phase.room}
          join={phase.join}
          onEnd={async (reason) => {
            let room: TempRoomInfo | null = null;
            try {
              room = await api.room(code!);
            } catch {
              /* sem rede: mostra pelo motivo da conexão */
            }
            setPhase({ kind: "ended", room, reason: reason === "room_closed" && room?.endReason ? room.endReason : reason });
          }}
        />
      );
  }
  }
}

function CenterCard({ title, text, extra, action, onClose }: { title: string; text: string; extra?: string; action?: { label: string; onClick: () => void }; onClose?: () => void }) {
  return (
    <main className="sala-center">
      <section className="sala-card sala-card--narrow" aria-labelledby="sala-center-title">
        <span className="auth__logo" aria-hidden="true" />
        <h1 id="sala-center-title" className="sala-card__title">
          {title}
        </h1>
        <p className="sala-muted">{text}</p>
        {extra && <p className="sala-muted sala-small">{extra}</p>}
        {action && (
          <button type="button" className="button button--primary" onClick={action.onClick}>
            {action.label}
          </button>
        )}
        {onClose ? (
          <button type="button" className="button button--ghost" onClick={onClose}>
            Voltar para o Aurora
          </button>
        ) : (
          <p className="sala-muted sala-small">
            Gostou? No Aurora você tem servidores e canais fixos com os seus amigos.{" "}
            <a className="sala-link" href="/">
              Conheça e baixe
            </a>
          </p>
        )}
      </section>
    </main>
  );
}

/** Tenta abrir a sala no app instalado (aurora://); sem app, oferece baixar ou seguir no navegador. */
function AppHandoff({ code, onBrowser }: { code: string; onBrowser: () => void }) {
  const [opened, setOpened] = useState(false);
  const tryApp = useCallback(() => {
    window.location.href = `aurora://s/${code}`;
  }, [code]);
  useEffect(() => {
    // se o app abriu, o navegador perde o foco ou a aba fica escondida
    const mark = () => setOpened(true);
    const onVisibility = () => document.visibilityState === "hidden" && mark();
    window.addEventListener("blur", mark);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setTimeout(tryApp, 150);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", mark);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [tryApp]);
  return (
    <main className="sala-center">
      <section className="sala-card sala-card--narrow" aria-labelledby="sala-handoff-title" aria-live="polite">
        <span className="auth__logo" aria-hidden="true" />
        <h1 id="sala-handoff-title" className="sala-card__title">
          {opened ? "A sala abriu no app" : "Abrindo no app do Aurora…"}
        </h1>
        <p className="sala-muted">
          {opened
            ? "Pode fechar esta aba. Se o app não apareceu, tente de novo ou siga por aqui."
            : "Se o navegador perguntar, deixe abrir o Aurora. Não tem o app? Dá para entrar por aqui mesmo, sem instalar nada."}
        </p>
        <button type="button" className="button button--primary button--block" onClick={onBrowser}>
          Continuar no navegador
        </button>
        <button type="button" className="button button--secondary button--block" onClick={tryApp}>
          Tentar abrir o app de novo
        </button>
        <a className="sala-link" href="/">
          Baixar o Aurora
        </a>
      </section>
    </main>
  );
}

/* ---------------- antessala ---------------- */

/** Escolhas da antessala que seguem para a chamada. */
interface Devices {
  micOn: boolean;
  camOn: boolean;
  micId: string;
  camId: string;
  noise: boolean;
  speakerId: string;
}

/** Saída de som para os sons da sala e da mesa (a chamada usa a mesma, pelo motor). */
function routeSounds(speakerId: string) {
  void roomSounds.setOutputDevice(speakerId);
  setSoundboardOutput(speakerId);
}

/** Lista de saídas com o "padrão" escrito para qualquer sistema. */
const systemLabels = (list: AudioDevice[]) => list.map((d) => ({ ...d, label: d.label.replace(/ do Windows/, " do sistema") }));

/** O motor da chamada é criado na antessala (no clique) e entregue à sala pelo módulo. */
let pendingEngine: { engine: MediaEngine; devices: Devices } | null = null;

function Lobby({ room, code, hostKey, seat, defaultName, onClose, onJoined }: { room: TempRoomInfo; code: string; hostKey: string | null; seat?: string; defaultName?: string; onClose?: () => void; onJoined: (join: TempRoomJoinResponse) => void }) {
  const api = useContext(ApiContext);
  const [name, setName] = useState(() => defaultName ?? storage.get(NAME_KEY) ?? "");
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [mics, setMics] = useState<AudioDevice[]>([]);
  const [cams, setCams] = useState<CameraDevice[]>([]);
  const [micId, setMicId] = useState("default");
  const [speakers, setSpeakers] = useState<AudioDevice[]>([]);
  const [speakerId, setSpeakerId] = useState(() => storage.get(SPEAKER_KEY) ?? "default");
  const [camId, setCamId] = useState("");
  const [noise, setNoise] = useState(() => storage.get(NOISE_KEY) !== "0");
  const noiseHintId = useId();
  const [level, setLevel] = useState(0);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const previewRef = useRef<HTMLVideoElement>(null);
  const nameId = useId();
  const micSelectId = useId();
  const camSelectId = useId();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // medidor do microfone (pede permissão; sem ela, dá para entrar mudo)
  useEffect(() => {
    if (!micOn) {
      setLevel(0);
      return;
    }
    let test: MicrophoneTest | null = null;
    let frame = 0;
    let cancelled = false;
    void startMicrophoneTest(roomVoice(micId, noise))
      .then(async (started) => {
        if (cancelled) return started.stop();
        test = started;
        setDeviceError(null);
        const tick = () => {
          setLevel(started.level());
          frame = requestAnimationFrame(tick);
        };
        tick();
        const devices = await listAudioDevices().catch(() => null);
        // no navegador, a pessoa pode estar no Mac ou no celular: "Padrão do sistema"
        if (!cancelled && devices) {
          setMics(systemLabels(devices.inputs));
          setSpeakers(systemLabels(devices.outputs));
        }
      })
      .catch((caught) => {
        if (cancelled) return;
        setDeviceError(deviceErrorText(caught, "microfone"));
        setMicOn(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      test?.stop();
    };
  }, [micOn, micId, noise]);

  // prévia da câmera
  useEffect(() => {
    if (!camOn) return;
    let preview: CameraPreview | null = null;
    let cancelled = false;
    void startCameraPreview(camId || undefined)
      .then(async (started) => {
        if (cancelled) return started.stop();
        preview = started;
        if (previewRef.current) started.attach(previewRef.current);
        setDeviceError(null);
        const list = await listCameras().catch(() => []);
        if (!cancelled) setCams(list);
      })
      .catch((caught) => {
        if (cancelled) return;
        setDeviceError(deviceErrorText(caught, "câmera"));
        setCamOn(false);
      });
    return () => {
      cancelled = true;
      preview?.stop();
    };
  }, [camOn, camId]);

  const others = room.participants;
  const whoIsHere =
    others.length === 0
      ? "Ninguém entrou ainda."
      : others.length === 1
        ? `${others[0]!.name} já está na sala.`
        : others.length <= 3
          ? `${others.slice(0, -1).map((p) => p.name).join(", ")} e ${others[others.length - 1]!.name} já estão na sala.`
          : `${others.slice(0, 2).map((p) => p.name).join(", ")} e mais ${others.length - 2} pessoas já estão na sala.`;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    setBusy(true);
    setError(null);
    storage.set(NAME_KEY, clean);
    try {
      const join = await api.joinRoom(code, clean, hostKey ?? undefined, seat);
      const engine = await createMediaEngine();
      storage.set(NOISE_KEY, noise ? "1" : "0");
      storage.set(SPEAKER_KEY, speakerId);
      pendingEngine = { engine, devices: { micOn, camOn, micId, camId, noise, speakerId } };
      onJoined(join);
    } catch (caught) {
      setError(joinErrorText(caught));
      setBusy(false);
    }
  };

  const isMobile = !canShareScreen();
  return (
    <main className="sala-lobby">
      <div className="sala-lobby__grid">
        <section className="sala-preview" aria-label="Prévia">
          <div className="sala-preview__frame">
            {camOn ? (
              <video ref={previewRef} className="sala-preview__video sala-video--mirrored" autoPlay playsInline muted aria-label="Prévia da sua câmera" />
            ) : (
              <div className="sala-preview__empty">
                <Initials id={name || "voce"} name={name || "Você"} size="xl" />
                <span className="sala-muted">Câmera desligada</span>
              </div>
            )}
            <div className="sala-preview__controls">
              <button
                type="button"
                className={`sala-control${micOn ? "" : " sala-control--off"}`}
                aria-pressed={!micOn}
                aria-label={micOn ? "Desligar microfone" : "Ligar microfone"}
                title={micOn ? "Desligar microfone" : "Ligar microfone"}
                onClick={() => setMicOn((v) => !v)}
              >
                {micOn ? <Mic {...ICON} /> : <MicOff {...ICON} />}
              </button>
              <button
                type="button"
                className={`sala-control${camOn ? "" : " sala-control--off"}`}
                aria-pressed={!camOn}
                aria-label={camOn ? "Desligar câmera" : "Ligar câmera"}
                title={camOn ? "Desligar câmera" : "Ligar câmera"}
                onClick={() => setCamOn((v) => !v)}
              >
                {camOn ? <Video {...ICON} /> : <VideoOff {...ICON} />}
              </button>
            </div>
          </div>
          <div className="sala-meter" role="meter" aria-label="Nível do microfone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
            <span className="sala-meter__fill" style={{ inlineSize: `${Math.round(level * 100)}%` }} />
          </div>
          <p className="sala-muted sala-small">{micOn ? "Fale algo: a barra mexe quando o microfone ouve você." : "Microfone desligado: você entra mudo e pode ligar depois."}</p>
          {deviceError && (
            <p className="form-error" role="alert">
              {deviceError}
            </p>
          )}
        </section>

        <section className="sala-card" aria-labelledby="sala-title">
          <p className="sala-eyebrow">Sala temporária</p>
          <h1 id="sala-title" className="sala-card__title">
            {room.title}
          </h1>
          <p className="sala-muted">
            {originText(room)} · {remainingText(room.expiresAt, now)}
          </p>
          <p className="sala-muted">{whoIsHere}</p>
          {hostKey && (
            <p className="notice">
              <Crown {...ICON_SM} /> Você é quem criou a sala: dá para trancar, tirar alguém e encerrar para todos.
            </p>
          )}
          {room.locked && !hostKey && <p className="notice">A sala está trancada agora: só entra quem já estava dentro.</p>}
          <form className="form" onSubmit={submit}>
            <div className="field">
              <label className="field__label" htmlFor={nameId}>
                Seu nome
              </label>
              <input
                id={nameId}
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={LIMITS.tempRoomGuestNameMax}
                autoComplete="name"
                placeholder="Como as pessoas vão te ver"
                required
                autoFocus
              />
            </div>
            {mics.length > 1 && (
              <div className="field">
                <label className="field__label" htmlFor={micSelectId}>
                  Microfone
                </label>
                <select id={micSelectId} className="input" value={micId} onChange={(e) => setMicId(e.target.value)}>
                  {mics.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {supportsOutputSelection() && speakers.length > 1 && (
              <OutputPicker speakers={speakers} value={speakers.some((s) => s.id === speakerId) ? speakerId : "default"} onChange={setSpeakerId} />
            )}
            {cams.length > 1 && (
              <div className="field">
                <label className="field__label" htmlFor={camSelectId}>
                  Câmera
                </label>
                <select id={camSelectId} className="input" value={camId} onChange={(e) => setCamId(e.target.value)}>
                  {cams.map((c) => (
                    <option key={c.deviceId} value={c.deviceId}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {supportsNoiseFilter() && (
              <label className="switch-row">
                <span className="switch-row__icon" aria-hidden="true">
                  <AudioWaveform {...ICON} />
                </span>
                <span className="choice__text">
                  <span className="choice__title">Supressão de ruído</span>
                  <span id={noiseHintId} className="choice__hint">
                    {noise ? "Tira teclado, ventilador e barulhos de fundo da sua voz." : "Desligada: só o filtro básico do navegador."}
                  </span>
                </span>
                <input type="checkbox" role="switch" className="switch" aria-describedby={noiseHintId} checked={noise} onChange={(e) => setNoise(e.target.checked)} />
              </label>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="button button--primary button--block" disabled={busy || !name.trim()}>
              {busy ? "Entrando…" : "Entrar na sala"}
            </button>
          </form>
          {isMobile && <p className="sala-muted sala-small">Neste aparelho dá para falar e ligar a câmera. Compartilhar a tela só pelo computador.</p>}
          <p className="sala-muted sala-small">Nada é gravado. A sala e o chat somem quando ela acaba.</p>
          {onClose && (
            <button type="button" className="button button--ghost" onClick={onClose}>
              Voltar para o Aurora
            </button>
          )}
        </section>
      </div>
    </main>
  );
}

/* ---------------- na sala ---------------- */

type Panel = "chat" | "people" | null;

function RoomView({ code, hostKey, inApp = false, initial, join, onEnd }: { code: string; hostKey: string | null; inApp?: boolean; initial: TempRoomInfo; join: TempRoomJoinResponse; onEnd: (reason: MediaEndReason | "left") => void }) {
  const api = useContext(ApiContext);
  const [room, setRoom] = useState(initial);
  const [state, setState] = useState<VoiceConnectionState>("connecting");
  const [participants, setParticipants] = useState<MediaParticipant[]>([]);
  const [cameras, setCameras] = useState<CameraFeed[]>([]);
  const [shares, setShares] = useState<ScreenShare[]>([]);
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const seenRef = useRef<ReadonlySet<string> | null>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === focusRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = () => {
    const element = focusRef.current;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void element.requestFullscreen?.().catch(() => setNotice("Este navegador não deixou maximizar. Tente de novo ou use a tecla F11.", true));
  };
  const [chat, setChat] = useState<MediaChatMessage[]>([]);
  const [unread, setUnread] = useState(0);
  const [panel, setPanel] = useState<Panel>(() => (window.matchMedia?.("(min-width: 1100px)").matches ? "chat" : null));
  const [micOn, setMicOn] = useState(pendingEngine?.devices.micOn ?? false);
  const [camOn, setCamOn] = useState(false);
  const [micId, setRoomMicId] = useState(pendingEngine?.devices.micId ?? "default");
  const [speakerId, setRoomSpeakerId] = useState(pendingEngine?.devices.speakerId ?? storage.get(SPEAKER_KEY) ?? "default");
  const [audioOpen, setAudioOpen] = useState(false);
  const [noiseOn, setNoiseOn] = useState(pendingEngine?.devices.noise ?? storage.get(NOISE_KEY) !== "0");
  const [shareDialog, setShareDialog] = useState(false);
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const [soundVolume, setSoundVolume] = useState(() => {
    const saved = Number(storage.get(SOUNDBOARD_KEY));
    return Number.isFinite(saved) && storage.get(SOUNDBOARD_KEY) !== null ? Math.min(100, Math.max(0, saved)) : SOUNDBOARD_VOLUME_DEFAULT;
  });
  const soundVolumeRef = useRef(soundVolume);
  soundVolumeRef.current = soundVolume;
  /** Quem tocou o quê agora (o emoji aparece no bloco da pessoa enquanto o som toca). */
  const [soundBadges, setSoundBadges] = useState<ReadonlyMap<string, string>>(new Map());
  const heardSounds = useRef(new Map<string, number>());
  /** Microfone que a chamada diz que eu tenho, e se fui eu que mexi nele agora (para notar o "silenciado pelo anfitrião"). */
  const localMicRef = useRef<boolean | null>(null);
  const micIntent = useRef(micOn);
  /** Até quando um ajuste meu no microfone (ligar/desligar, filtro) ainda pode gerar eventos. */
  const micBusyUntil = useRef(0);
  const markMicBusy = () => (micBusyUntil.current = Date.now() + 2000);
  const sentSounds = useRef(new Map<string, number>());
  const [shareSetup, setShareSetup] = useState<{ environment: ShareEnvironment; systemAudio: PlatformInfo["systemAudio"] }>({ environment: "browser", systemAudio: "picker" });
  const [notice, setNoticeState] = useState<{ text: string; error: boolean; id: number } | null>(null);
  /** Aviso discreto acima dos botões: some sozinho (erro fica mais tempo, e dá para fechar antes). */
  const setNotice = useCallback((text: string | null, error = false) => setNoticeState(text ? { text, error, id: Date.now() } : null), []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNoticeState(null), notice.error ? 9000 : 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  const [pinState, setPin] = useState<Pin>(null);
  const [gridArea, setGridArea] = useState<{ width: number; height: number; gap: number } | null>(null);
  const gridObserver = useRef<ResizeObserver | null>(null);
  // a área da grade é medida (não o conteúdo): os blocos sempre cabem acima dos botões
  const gridAreaRef = useCallback((element: HTMLDivElement | null) => {
    gridObserver.current?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") return;
    gridObserver.current = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const gap = parseFloat(getComputedStyle(element).getPropertyValue("--sala-gap")) || 0;
      setGridArea({ width: entry.contentRect.width, height: entry.contentRect.height, gap });
    });
    gridObserver.current.observe(element);
  }, []);
  const [now, setNow] = useState(Date.now);
  const engineRef = useRef<MediaEngine | null>(null);
  const panelRef = useRef<Panel>(panel);
  panelRef.current = panel;
  const host = join.me.host;

  // dentro do app instalado o diálogo fala do Windows e o som vem pelo app; no navegador, pelo seletor dele
  useEffect(() => {
    let alive = true;
    void createPlatform()
      .then((platform) => platform.getInfo())
      .then((info) => alive && setShareSetup({ environment: info.kind === "browser" ? "browser" : "app", systemAudio: info.systemAudio }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const pending = pendingEngine;
    pendingEngine = null;
    let alive = true;
    const connect = async () => {
      const engine = pending?.engine ?? (await createMediaEngine());
      engineRef.current = engine;
      const devices = pending?.devices;
      try {
        await engine.join(
          { url: join.voice.url, token: join.voice.token, iceServers: join.voice.iceServers },
          {
            onStateChange: (next) => alive && setState(next),
            onSpeakingChange: (next) => alive && setSpeaking(next),
            onScreenSharesChange: (next) => alive && setShares(next),
            onParticipantsChange: (next) => {
              if (!alive) return;
              const sound = joinSound(seenRef.current, next);
              if (sound) roomSounds.play(sound === "self" ? "voiceConnect" : "userJoin");
              seenRef.current = new Set(next.map((p) => p.identity));
              const me = next.find((p) => p.local);
              if (me) {
                // ligado → desligado sem eu ter mexido: o anfitrião me silenciou
                if (localMicRef.current === true && !me.microphone && micIntent.current && Date.now() > micBusyUntil.current) {
                  micIntent.current = false;
                  setMicOn(false);
                  setNotice("Quem criou a sala silenciou você. Ligue o microfone quando quiser falar.");
                }
                localMicRef.current = me.microphone;
              }
              setParticipants(next);
            },
            onCamerasChange: (next) => alive && setCameras(next),
            onSound: ({ sound, identity, local }) => {
              if (!alive || !isSoundboardId(sound)) return;
              // quem ouve também segura o excesso (alguém mandando sem parar)
              if (!local && !soundboardGate(heardSounds.current, identity, Date.now(), SOUNDBOARD_COOLDOWN_MS - 300)) return;
              playSoundboard(sound, soundVolumeRef.current);
              const item = SOUNDBOARD.find((s) => s.id === sound)!;
              setSoundBadges((current) => new Map(current).set(identity, item.emoji));
              window.setTimeout(() => setSoundBadges((current) => {
                if (current.get(identity) !== item.emoji) return current;
                const next = new Map(current);
                next.delete(identity);
                return next;
              }), item.seconds * 1000);
            },
            onChatMessage: (message) => {
              if (!alive) return;
              setChat((list) => appendChat(list, message));
              if (!message.local && panelRef.current !== "chat") setUnread((n) => n + 1);
            },
            onEnded: (reason) => {
              if (!alive) return;
              roomSounds.play("voiceDisconnect");
              onEnd(reason);
            },
          },
          { muted: !(devices?.micOn ?? false), deafened: false, voice: roomVoice(devices?.micId ?? "default", devices?.noise ?? noiseOn, devices?.speakerId ?? speakerId) },
        );
        routeSounds(devices?.speakerId ?? speakerId);
        if (devices?.camOn) {
          await engine.setCameraEnabled(true, devices.camId);
          if (alive) setCamOn(true);
        }
      } catch (error) {
        if (!alive) return;
        setNotice(joinErrorText(error), true);
        setMicOn(false);
        micIntent.current = false;
      }
    };
    void connect();
    const leaveOnClose = () => void engineRef.current?.leave();
    window.addEventListener("pagehide", leaveOnClose);
    return () => {
      alive = false;
      window.removeEventListener("pagehide", leaveOnClose);
      void engineRef.current?.leave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // o anfitrião pode dar mais tempo ou trancar: todo mundo confere a sala de tempos em tempos
  useEffect(() => {
    const timer = window.setInterval(() => {
      void api
        .room(code)
        .then((fresh) => setRoom((current) => (current.expiresAt === fresh.expiresAt && current.locked === fresh.locked ? current : { ...current, expiresAt: fresh.expiresAt, locked: fresh.locked })))
        .catch(() => undefined);
    }, 30_000);
    return () => clearInterval(timer);
  }, [api, code]);

  const act = async (task: () => Promise<void>, failure: string) => {
    setNotice(null);
    try {
      await task();
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      setNotice(error instanceof ApiError || name === "MediaUnavailableError" ? (error as Error).message : failure, true);
    }
  };
  const engine = () => engineRef.current;
  const toggleMic = () =>
    act(async () => {
      markMicBusy();
      micIntent.current = !micOn;
      try {
        await engine()?.setMuted(micOn);
        setMicOn(!micOn);
      } catch (error) {
        micIntent.current = micOn;
        throw error;
      } finally {
        markMicBusy();
      }
    }, "Não deu para mexer no microfone. Confira se o navegador deixou usar e tente de novo.");
  const toggleCam = () =>
    act(async () => {
      try {
        await engine()?.setCameraEnabled(!camOn);
        setCamOn(!camOn);
      } catch (error) {
        throw Object.assign(new Error(deviceErrorText(error, "câmera")), { name: "MediaUnavailableError" });
      }
    }, "Não deu para ligar a câmera.");
  const sharing = shares.some((s) => s.local);
  // Compartilhar: primeiro o nosso diálogo (o que mostrar, qualidade, som), depois o seletor do navegador
  const toggleShare = () => {
    if (sharing) return void act(async () => engine()?.stopScreenShare(), "Não deu para parar de compartilhar. Tente de novo.");
    setShareDialog(true);
  };
  const startShare = async (options: Parameters<MediaEngine["startScreenShare"]>[0]) => {
    const current = engine();
    if (!current) throw Object.assign(new Error("A chamada ainda está conectando."), { name: "NotSupportedError" });
    return current.startScreenShare(options);
  };
  const toggleNoise = () =>
    act(async () => {
      const next = !noiseOn;
      markMicBusy();
      await engine()?.applyVoiceSettings(roomVoice(micId, next, speakerId));
      markMicBusy();
      setNoiseOn(next);
      storage.set(NOISE_KEY, next ? "1" : "0");
      setNotice(next ? "Supressão de ruído ligada." : "Supressão de ruído desligada: só o filtro básico do navegador.");
    }, "Não deu para mudar a supressão de ruído. Tente de novo.");
  const leave = async () => {
    roomSounds.play("voiceDisconnect");
    await engine()?.leave();
    onEnd("left");
  };
  const hostAction = (task: (key: string) => Promise<unknown>, failure: string) => act(async () => void (hostKey && (await task(hostKey))), failure);
  const extendRoom = (minutes: number) =>
    hostAction(async (key) => {
      const fresh = await api.extendRoom(code, key, minutes);
      setRoom(fresh);
      setNotice(`Mais tempo: a sala agora ${remainingText(fresh.expiresAt, Date.now())}.`);
    }, "Não deu para dar mais tempo à sala. Tente de novo.");
  const endsSoon = room.expiresAt - now < 15 * 60_000;
  const toggleLock = () => hostAction(async (key) => setRoom(await api.lockRoom(code, key, !room.locked)), "Não deu para trancar a sala. Tente de novo.");
  const endForAll = () => {
    if (!window.confirm("Encerrar a sala para todo mundo? Ninguém mais consegue entrar por este link.")) return;
    void hostAction((key) => api.endRoom(code, key), "Não deu para encerrar a sala. Tente de novo.");
  };
  /** Troca microfone ou saída de som no meio da chamada. */
  const changeAudio = (next: { micId?: string; speakerId?: string }) =>
    act(async () => {
      const mic = next.micId ?? micId;
      const speaker = next.speakerId ?? speakerId;
      markMicBusy();
      await engine()?.applyVoiceSettings(roomVoice(mic, noiseOn, speaker));
      markMicBusy();
      setRoomMicId(mic);
      setRoomSpeakerId(speaker);
      storage.set(SPEAKER_KEY, speaker);
      routeSounds(speaker);
    }, "Não deu para trocar o aparelho de som. Confira se ele está ligado e tente de novo.");
  const playSound = (id: (typeof SOUNDBOARD)[number]["id"]) => {
    if (!soundboardGate(sentSounds.current, "eu", Date.now())) return setNotice("Calma: espere um instante para tocar outro som.");
    void act(async () => engine()?.sendSound(id), "O som não foi. Tente de novo.");
  };
  const changeSoundVolume = (value: number) => {
    setSoundVolume(value);
    storage.set(SOUNDBOARD_KEY, String(value));
  };
  const copyLink = () =>
    act(async () => {
      await navigator.clipboard.writeText(`${api.baseUrl}/s/${code}`);
      setNotice("Link copiado");
    }, "Não deu para copiar. Copie o endereço da barra do navegador.");

  const pin = livePin(pinState, participants, shares);
  const layout = stageLayout(participants, cameras, shares, speaking, pin);
  const pinnedPerson = pin?.kind === "person" ? pin.identity : null;
  const togglePin = (identity: string) => setPin(pinnedPerson === identity ? null : { kind: "person", identity });
  const muteForAll = (p: MediaParticipant) => void hostAction((key) => api.roomParticipant(code, key, p.identity, "mute"), "Não deu para silenciar. Tente de novo.");
  const removeFromRoom = (p: MediaParticipant) => {
    if (!window.confirm(`Tirar ${p.name} da sala?`)) return;
    void hostAction((key) => api.roomParticipant(code, key, p.identity, "remove"), "Não deu para tirar essa pessoa. Tente de novo.");
  };
  const menuFor = (p: MediaParticipant) => (
    <PersonMenu participant={p} pinned={pinnedPerson === p.identity} host={host} onPin={() => togglePin(p.identity)} onMute={() => muteForAll(p)} onRemove={() => removeFromRoom(p)} />
  );
  // grade de pé (celular) usa blocos 3:4; o resto, 16:9
  const fit = gridArea ? fitGrid(layout.tiles.length + layout.otherShares.length, gridArea.width, gridArea.height, gridArea.gap, gridArea.width < 600 && gridArea.height > gridArea.width ? 3 / 4 : 16 / 9) : null;
  const tileOf = ({ participant, camera, speaking: talking }: (typeof layout.tiles)[number]) => (
    <li key={participant.identity} className={`sala-tile${talking ? " sala-tile--speaking" : ""}`} aria-label={`${participant.name}${participant.local ? " (você)" : ""}${talking ? ", falando" : ""}${participant.microphone ? "" : ", microfone desligado"}`}>
      {camera ? (
        <MediaVideo source={camera} className="sala-tile__video" label={`Câmera de ${participant.name}`} mirrored={participant.local} />
      ) : (
        <Initials id={participant.identity} name={participant.name} size="xl" speaking={talking} />
      )}
      <span className="sala-tile__name">
        {!participant.microphone && <MicOff {...ICON_SM} className="sala-tile__muted" />}
        {participant.host && <Crown {...ICON_SM} />}
        {participant.name}
        {participant.local && " (você)"}
      </span>
      {soundBadges.has(participant.identity) && (
        <span className="sala-tile__sound" aria-hidden="true">
          {soundBadges.get(participant.identity)}
        </span>
      )}
      <span className="sala-tile__menu">{menuFor(participant)}</span>
    </li>
  );
  const nameOf = (identity: string) => participants.find((p) => p.identity === identity)?.name ?? "Alguém";
  const openPanel = (next: Panel) => {
    setPanel((current) => (current === next ? null : next));
    if (next === "chat") setUnread(0);
  };

  return (
    <div className="sala" data-panel={panel ?? "none"}>
      <header className="sala__header">
        <span className="auth__logo sala__logo" aria-hidden="true" />
        <div className="sala__heading">
          <h1 className="sala__title">{room.title}</h1>
          <p className="sala-muted sala-small sala__subtitle">
            {originText(room)} · {state === "connected" ? remainingText(room.expiresAt, now) : state === "reconnecting" ? "Reconectando…" : state === "connecting" ? "Conectando…" : "Desconectado"}
            {room.locked && " · trancada"}
          </p>
        </div>
        {host && endsSoon && (
          <button type="button" className="button button--primary button--small" onClick={() => void extendRoom(30)}>
            <Clock {...ICON_SM} /> Mais 30 min
          </button>
        )}
        {!inApp && (
          <a className="button button--secondary button--small sala__site" href={`${api.baseUrl}/`} target="_blank" rel="noopener">
            <Globe {...ICON_SM} /> Conhecer o Aurora
          </a>
        )}
        <button type="button" className="button button--secondary button--small" onClick={() => void copyLink()}>
          <Copy {...ICON_SM} /> Copiar link
        </button>
      </header>

      <div className="sala-toast-area" aria-live="polite">
        {notice && (
          <p key={notice.id} className={`sala-toast${notice.error ? " sala-toast--error" : ""}`} role={notice.error ? "alert" : "status"}>
            {notice.error ? <CircleAlert {...ICON_SM} /> : <Check {...ICON_SM} />}
            <span>{notice.text}</span>
            <button type="button" className="sala-toast__close" aria-label="Fechar aviso" onClick={() => setNotice(null)}>
              <X {...ICON_SM} />
            </button>
          </p>
        )}
      </div>

      <main className="sala__stage" aria-label="Chamada">
        {layout.focus ? (
          <div className="sala-focus" ref={focusRef} onDoubleClick={toggleFullscreen}>
            <MediaVideo source={layout.focus} className="sala-focus__video" label={`Tela de ${nameOf(layout.focus.identity)}`} />
            <button
              type="button"
              className="sala-focus__fullscreen"
              aria-label={fullscreen ? "Sair da tela cheia" : "Ver a tela compartilhada em tela cheia"}
              title={fullscreen ? "Sair da tela cheia (Esc)" : "Tela cheia"}
              onClick={toggleFullscreen}
            >
              {fullscreen ? <Minimize2 {...ICON} /> : <Maximize2 {...ICON} />}
            </button>
            <span className="sala-tile__name">
              <MonitorUp {...ICON_SM} /> {layout.focus.local ? "Sua tela" : `Tela de ${nameOf(layout.focus.identity)}`}
            </span>
          </div>
        ) : layout.focusTile ? (
          <div className={`sala-focus sala-focus--person${layout.focusTile.speaking ? " sala-tile--speaking" : ""}`}>
            {layout.focusTile.camera ? (
              <MediaVideo source={layout.focusTile.camera} className="sala-focus__video" label={`Câmera de ${layout.focusTile.participant.name}`} mirrored={layout.focusTile.participant.local} />
            ) : (
              <Initials id={layout.focusTile.participant.identity} name={layout.focusTile.participant.name} size="xl" speaking={layout.focusTile.speaking} />
            )}
            <span className="sala-tile__name">
              <PinIcon {...ICON_SM} />
              {!layout.focusTile.participant.microphone && <MicOff {...ICON_SM} className="sala-tile__muted" />}
              {layout.focusTile.participant.name}
              {layout.focusTile.participant.local && " (você)"}
            </span>
            <span className="sala-tile__menu sala-tile__menu--shown">{menuFor(layout.focusTile.participant)}</span>
          </div>
        ) : null}
        {layout.focus || layout.focusTile ? (
          <ul className="sala-strip" aria-label="Pessoas na chamada">
            {layout.otherShares.map((share) => (
              <li key={`tela-${share.identity}`} className="sala-tile">
                <button type="button" className="sala-tile__button" onClick={() => setPin({ kind: "share", identity: share.identity })} aria-label={`Ver em destaque a tela de ${share.local ? "você" : nameOf(share.identity)}`}>
                  <MediaVideo source={share} className="sala-tile__video" label={`Tela de ${nameOf(share.identity)}`} />
                </button>
                <span className="sala-tile__name">
                  <MonitorUp {...ICON_SM} /> {share.local ? "Sua tela" : nameOf(share.identity)}
                </span>
              </li>
            ))}
            {layout.tiles.map(tileOf)}
          </ul>
        ) : (
          <div className="sala-grid-area" ref={gridAreaRef}>
            <ul
              className="sala-grid"
              aria-label="Pessoas na chamada"
              style={fit ? ({ "--tile-w": `${fit.tileWidth}px`, "--tile-h": `${fit.tileHeight}px`, maxInlineSize: `${fit.columns * fit.tileWidth + (fit.columns - 1) * (gridArea?.gap ?? 0)}px` } as CSSProperties) : undefined}
            >
              {layout.tiles.map(tileOf)}
            </ul>
          </div>
        )}
      </main>

      {panel && (
        <aside className="sala__panel" aria-label={panel === "chat" ? "Chat da sala" : "Pessoas"}>
          <header className="sala__panel-header">
            <h2 className="sala__panel-title">{panel === "chat" ? "Chat da sala" : `Pessoas (${participants.length})`}</h2>
            <button type="button" className="icon-button" aria-label="Fechar painel" title="Fechar" onClick={() => setPanel(null)}>
              <X {...ICON} />
            </button>
          </header>
          {panel === "chat" ? (
            <ChatPanel messages={chat} canChat={engineRef.current?.supports.chat ?? true} onSend={(text) => act(async () => engine()?.sendChat(text), "A mensagem não foi. Tente de novo.")} />
          ) : (
            <PeoplePanel participants={participants} host={host} locked={room.locked} onToggleLock={() => void toggleLock()} onExtend={(m) => void extendRoom(m)} onEndForAll={endForAll} menuFor={menuFor} />
          )}
        </aside>
      )}

      <nav className="sala__controls" aria-label="Controles da chamada">
        <button type="button" className={`sala-control${micOn ? "" : " sala-control--off"}`} aria-pressed={!micOn} aria-label={micOn ? "Desligar microfone" : "Ligar microfone"} title={micOn ? "Desligar microfone" : "Ligar microfone"} onClick={() => void toggleMic()}>
          {micOn ? <Mic {...ICON_CONTROL} /> : <MicOff {...ICON_CONTROL} />}
        </button>
        <button type="button" className={`sala-control${camOn ? "" : " sala-control--off"}`} aria-pressed={!camOn} aria-label={camOn ? "Desligar câmera" : "Ligar câmera"} title={camOn ? "Desligar câmera" : "Ligar câmera"} onClick={() => void toggleCam()}>
          {camOn ? <Video {...ICON_CONTROL} /> : <VideoOff {...ICON_CONTROL} />}
        </button>
        {supportsNoiseFilter() && (
          <button type="button" className={`sala-control${noiseOn ? "" : " sala-control--off"}`} aria-pressed={noiseOn} aria-label={noiseOn ? "Desligar supressão de ruído" : "Ligar supressão de ruído"} title={noiseOn ? "Supressão de ruído ligada" : "Supressão de ruído desligada"} onClick={() => void toggleNoise()}>
            <AudioWaveform {...ICON_CONTROL} />
          </button>
        )}
        {canShareScreen() && (
          <button type="button" className={`sala-control${sharing ? " sala-control--active" : ""}`} aria-pressed={sharing} aria-label={sharing ? "Parar de compartilhar a tela" : "Compartilhar a tela"} title={sharing ? "Parar de compartilhar" : "Compartilhar a tela"} onClick={() => void toggleShare()}>
            {sharing ? <ScreenShareOff {...ICON_CONTROL} /> : <MonitorUp {...ICON_CONTROL} />}
          </button>
        )}
        <span className="sala-soundboard-anchor">
          <button
            type="button"
            className={`sala-control${audioOpen ? " sala-control--active" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={audioOpen}
            aria-label="Microfone e saída de som"
            title="Microfone e saída de som"
            onClick={() => setAudioOpen((v) => !v)}
          >
            <Settings2 {...ICON_CONTROL} />
          </button>
          {audioOpen && <AudioPanel micId={micId} speakerId={speakerId} onChange={(next) => void changeAudio(next)} onClose={() => setAudioOpen(false)} />}
        </span>
        {(engineRef.current?.supports.soundboard ?? true) && (
          <span className="sala-soundboard-anchor">
            <button
              type="button"
              className={`sala-control${soundboardOpen ? " sala-control--active" : ""}`}
              aria-haspopup="dialog"
              aria-expanded={soundboardOpen}
              aria-label="Mesa de sons"
              title="Mesa de sons"
              onClick={() => setSoundboardOpen((v) => !v)}
            >
              <Music {...ICON_CONTROL} />
            </button>
            {soundboardOpen && <SoundboardPanel volume={soundVolume} onVolume={changeSoundVolume} onPlay={playSound} onClose={() => setSoundboardOpen(false)} />}
          </span>
        )}
        <span className="sala__controls-gap" />
        <button type="button" className={`sala-control${panel === "chat" ? " sala-control--active" : ""}`} aria-pressed={panel === "chat"} aria-label={unread ? `Chat, ${unread} mensagens novas` : "Chat"} title="Chat" onClick={() => openPanel("chat")}>
          <MessageSquare {...ICON_CONTROL} />
          {unread > 0 && <span className="sala-control__badge">{unread > 9 ? "9+" : unread}</span>}
        </button>
        <button type="button" className={`sala-control${panel === "people" ? " sala-control--active" : ""}`} aria-pressed={panel === "people"} aria-label={`Pessoas (${participants.length})`} title="Pessoas" onClick={() => openPanel("people")}>
          <Users {...ICON_CONTROL} />
        </button>
        <button type="button" className="sala-control sala-control--leave" aria-label="Sair da sala" title="Sair da sala" onClick={() => void leave()}>
          <PhoneOff {...ICON_CONTROL} />
        </button>
      </nav>
      {shareDialog && (
        <ScreenShareDialog
          environment={shareSetup.environment}
          systemAudioMode={shareSetup.systemAudio}
          soundElsewhere={{
            appLink: `aurora://s/${code}`,
            // quem é anfitrião leva o segredo junto (só para a própria área de transferência)
            copyLink: () =>
              navigator.clipboard
                .writeText(`${api.baseUrl}/s/${code}${hostKey ? `#anfitriao=${hostKey}` : ""}`)
                .then(() => true, () => false),
          }}
          onStart={startShare}
          onStarted={(result) => result.audio === "failed" && setNotice("Sua tela está no ar, mas sem o som do computador.", true)}
          onClose={() => setShareDialog(false)}
        />
      )}
    </div>
  );
}

function ChatPanel({ messages, canChat, onSend }: { messages: MediaChatMessage[]; canChat: boolean; onSend: (text: string) => Promise<void> }) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLOListElement>(null);
  const inputId = useId();
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);
  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    await onSend(text);
  };
  const onKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };
  const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="sala-chat">
      <ol ref={listRef} className="sala-chat__list" role="log" aria-live="polite" aria-label="Mensagens">
        {messages.length === 0 ? (
          <li className="sala-muted sala-small sala-chat__empty">As mensagens aparecem só para quem está na sala agora e somem quando ela acaba.</li>
        ) : (
          messages.map((m) => (
            <li key={`${m.identity}-${m.id}`} className="sala-chat__message">
              <p className="sala-chat__meta">
                <strong>{m.local ? "Você" : m.name}</strong> <span className="sala-muted">{time.format(m.at)}</span>
              </p>
              <p className="sala-chat__text">{m.text}</p>
            </li>
          ))
        )}
      </ol>
      <form
        className="sala-chat__composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          Mensagem para a sala
        </label>
        <textarea
          id={inputId}
          className="input sala-chat__input"
          rows={1}
          value={draft}
          maxLength={MEDIA_CHAT_MAX}
          disabled={!canChat}
          placeholder={canChat ? "Mensagem para a sala" : "O chat não funciona neste aparelho"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
        />
        <button type="submit" className="icon-button" aria-label="Enviar mensagem" title="Enviar" disabled={!draft.trim() || !canChat}>
          <Send {...ICON} />
        </button>
      </form>
    </div>
  );
}

function PeoplePanel({
  participants,
  host,
  locked,
  onToggleLock,
  onExtend,
  onEndForAll,
  menuFor,
}: {
  participants: MediaParticipant[];
  host: boolean;
  locked: boolean;
  onToggleLock: () => void;
  onExtend: (minutes: number) => void;
  onEndForAll: () => void;
  menuFor: (p: MediaParticipant) => ReactNode;
}) {
  return (
    <div className="sala-people">
      {!host && <p className="sala-muted sala-small sala-people__hint">Para trancar a sala, silenciar ou tirar alguém, entre pelo link de anfitrião que o bot mandou em particular para quem criou a sala.</p>}
      <ul className="sala-people__list">
        {participants.map((p) => (
          <li key={p.identity} className="sala-people__item">
            <Initials id={p.identity} name={p.name} size="md" />
            <span className="sala-people__name">
              {p.name}
              {p.local && <span className="sala-muted"> (você)</span>}
              {p.host && <span className="sala-badge">anfitrião</span>}
            </span>
            {p.microphone ? <Mic {...ICON_SM} aria-hidden="true" className="sala-muted" /> : <MicOff {...ICON_SM} className="sala-tile__muted" aria-label="microfone desligado" aria-hidden={false} />}
            {menuFor(p)}
          </li>
        ))}
      </ul>
      {host && (
        <div className="sala-people__host">
          <p className="sala-people__label">Mais tempo para a sala</p>
          <div className="sala-people__extend">
            {LIMITS.tempRoomExtendOptions.map((m) => (
              <button key={m} type="button" className="button button--secondary button--small" onClick={() => onExtend(m)}>
                +{m < 60 ? `${m} min` : `${m / 60} h`}
              </button>
            ))}
          </div>
          <button type="button" className="button button--secondary button--block" onClick={onToggleLock}>
            {locked ? <LockOpen {...ICON_SM} /> : <Lock {...ICON_SM} />}
            {locked ? "Destrancar a sala" : "Trancar a sala"}
          </button>
          <p className="sala-muted sala-small">{locked ? "Ninguém novo entra até você destrancar." : "Trancada, a sala não deixa ninguém novo entrar."}</p>
          <button type="button" className="button button--danger button--block" onClick={onEndForAll}>
            <LogOut {...ICON_SM} /> Encerrar para todos
          </button>
        </div>
      )}
    </div>
  );
}

/** Menu "mais opções" de uma pessoa: fixar para mim; para o anfitrião, silenciar e tirar da sala. */
function PersonMenu({ participant, pinned, host, onPin, onMute, onRemove }: { participant: MediaParticipant; pinned: boolean; host: boolean; onPin: () => void; onMute: () => void; onRemove: () => void }) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = place !== null;
  const close = (focusTrigger = false) => {
    setPlace(null);
    if (focusTrigger) triggerRef.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!listRef.current?.contains(target) && !triggerRef.current?.contains(target)) setPlace(null);
    };
    const onScroll = () => setPlace(null);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);
  const toggle = () => {
    if (open) return close();
    const r = triggerRef.current!.getBoundingClientRect();
    // abre para baixo; perto do fim da tela, para cima. Sempre alinhado à direita do botão
    const below = window.innerHeight - r.bottom > r.top;
    setPlace({ right: `${Math.max(0, window.innerWidth - r.right)}px`, ...(below ? { top: `${r.bottom}px` } : { bottom: `${window.innerHeight - r.top}px` }) });
  };
  const choose = (action: () => void) => {
    close(true);
    action();
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const list = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      list[(index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (event.key === "Tab") close();
  };
  const name = participant.local ? "você" : participant.name;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="icon-button icon-button--small sala-person-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Mais opções para ${name}`}
        title="Mais opções"
        onClick={toggle}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <MoreVertical {...ICON_SM} />
      </button>
      {open && (
        <div ref={listRef} className="sala-menu" role="menu" aria-label={`Opções para ${name}`} style={place} onKeyDown={onKeyDown}>
          <button type="button" role="menuitem" className="sala-menu__item" onClick={() => choose(onPin)}>
            {pinned ? <PinOff {...ICON_SM} /> : <PinIcon {...ICON_SM} />}
            <span>{pinned ? "Desafixar" : "Fixar em destaque"}</span>
          </button>
          {host && !participant.local && (
            <>
              <button type="button" role="menuitem" className="sala-menu__item" disabled={!participant.microphone} onClick={() => choose(onMute)}>
                <MicOff {...ICON_SM} />
                <span>{participant.microphone ? "Silenciar para todos" : "Já está sem microfone"}</span>
              </button>
              <div className="sala-menu__divider" role="separator" />
              <button type="button" role="menuitem" className="sala-menu__item sala-menu__item--danger" onClick={() => choose(onRemove)}>
                <UserMinus {...ICON_SM} />
                <span>Tirar da sala</span>
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Mesa de sons: toca para todo mundo da sala; o volume é só deste aparelho. */
function SoundboardPanel({ volume, onVolume, onPlay, onClose }: { volume: number; onVolume: (value: number) => void; onPlay: (id: (typeof SOUNDBOARD)[number]["id"]) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const volumeId = useId();
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>(".sala-soundboard__sound")?.focus();
    const onPointer = (event: PointerEvent) => {
      const anchor = ref.current?.parentElement;
      if (anchor && !anchor.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
      ref.current?.parentElement?.querySelector<HTMLButtonElement>(".sala-control")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="sala-soundboard" role="dialog" aria-label="Mesa de sons">
      <p className="sala-soundboard__title">
        <Music {...ICON_SM} /> Mesa de sons
      </p>
      <div className="sala-soundboard__grid">
        {SOUNDBOARD.map((sound) => (
          <button key={sound.id} type="button" className="sala-soundboard__sound" title={`Tocar "${sound.label}" para todos`} onClick={() => onPlay(sound.id)}>
            <span className="sala-soundboard__emoji" aria-hidden="true">
              {sound.emoji}
            </span>
            <span className="sala-soundboard__label">{sound.label}</span>
          </button>
        ))}
      </div>
      <label className="sala-soundboard__volume" htmlFor={volumeId}>
        <span className="sala-muted sala-small">Volume para você: {volume}%</span>
        <input id={volumeId} type="range" min={0} max={100} step={5} value={volume} onChange={(e) => onVolume(Number(e.target.value))} />
      </label>
    </div>
  );
}

/** Escolha da saída de som com um botão para ouvir um toque nela. */
function OutputPicker({ speakers, value, onChange }: { speakers: AudioDevice[]; value: string; onChange: (id: string) => void }) {
  const id = useId();
  const test = () => {
    routeSounds(value);
    roomSounds.play("userJoin");
  };
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        Saída de som
      </label>
      <div className="sala-output">
        <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
          {speakers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <button type="button" className="button button--secondary" onClick={test}>
          <Volume2 {...ICON_SM} /> Testar
        </button>
      </div>
    </div>
  );
}

/** Na chamada: trocar microfone e saída de som sem sair da sala. */
function AudioPanel({ micId, speakerId, onChange, onClose }: { micId: string; speakerId: string; onChange: (next: { micId?: string; speakerId?: string }) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const micSelect = useId();
  const [devices, setDevices] = useState<{ inputs: AudioDevice[]; outputs: AudioDevice[] } | null>(null);
  useEffect(() => {
    let alive = true;
    void listAudioDevices()
      .then((found) => alive && setDevices({ inputs: systemLabels(found.inputs), outputs: systemLabels(found.outputs) }))
      .catch(() => alive && setDevices({ inputs: [], outputs: [] }));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("select, button")?.focus();
    const onPointer = (event: PointerEvent) => {
      const anchor = ref.current?.parentElement;
      if (anchor && !anchor.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
      ref.current?.parentElement?.querySelector<HTMLButtonElement>(".sala-control")?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, devices === null]);
  const canPickOutput = supportsOutputSelection() && (devices?.outputs.length ?? 0) > 1;
  return (
    <div ref={ref} className="sala-soundboard sala-audio" role="dialog" aria-label="Microfone e saída de som">
      <p className="sala-soundboard__title">
        <Settings2 {...ICON_SM} /> Microfone e saída de som
      </p>
      {devices === null ? (
        <p className="sala-muted sala-small">Procurando aparelhos…</p>
      ) : (
        <>
          {devices.inputs.length > 1 && (
            <div className="field">
              <label className="field__label" htmlFor={micSelect}>
                Microfone
              </label>
              <select id={micSelect} className="input" value={devices.inputs.some((d) => d.id === micId) ? micId : "default"} onChange={(e) => onChange({ micId: e.target.value })}>
                {devices.inputs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {canPickOutput ? (
            <OutputPicker speakers={devices.outputs} value={devices.outputs.some((d) => d.id === speakerId) ? speakerId : "default"} onChange={(id) => onChange({ speakerId: id })} />
          ) : (
            <p className="sala-muted sala-small">
              {supportsOutputSelection()
                ? "Só uma saída de som foi encontrada: o som sai nela. Ligue um fone ou caixa de som e abra de novo para escolher."
                : "Este navegador não deixa escolher a saída de som: ela segue a do sistema. No Chrome, no Edge ou no app do Aurora dá para escolher."}
            </p>
          )}
        </>
      )}
    </div>
  );
}
