import type { TempRoomEndReason } from "@aurora/schema";
import type { CameraFeed, MediaChatMessage, MediaEndReason, MediaParticipant, ScreenShare } from "@aurora/platform";

/** Código da sala no caminho `/s/<código>` (22 caracteres base64url). */
export function codeFromPath(pathname: string): string | null {
  const match = /^\/s\/([A-Za-z0-9_-]{22})\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

/** Código da sala num link `aurora://s/<código>` (botão "Abrir no app"). */
export function codeFromDeepLink(url: string): string | null {
  const match = /^aurora:\/\/s\/([A-Za-z0-9_-]{22})\/?(?:[?#].*)?$/i.exec(url.trim());
  return match?.[1] ?? null;
}

/** Segredo do anfitrião no fragmento `#anfitriao=<segredo>` (o fragmento não vai ao servidor). */
export function hostKeyFromHash(hash: string): string | null {
  const match = /^#anfitriao=([A-Za-z0-9_-]{16,100})$/.exec(hash);
  return match?.[1] ?? null;
}

/** O que este navegador lembra de uma sala: a vaga (mesma pessoa ao recarregar) e o segredo do anfitrião. */
export interface RoomMemory {
  seat: string;
  hostKey?: string;
  /** Depois disto (ms) a lembrança é jogada fora: nenhuma sala dura mais que 8 h. */
  until: number;
}

const MEMORY_PREFIX = "aurora.sala.memoria.";
const MEMORY_MS = 9 * 60 * 60_000;

/** Lê (e cria se faltar) a lembrança da sala; apaga as vencidas de outras salas. */
export function roomMemory(store: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">, code: string, now: number, randomSeat: () => string, hostKey?: string | null): RoomMemory {
  for (let i = store.length - 1; i >= 0; i--) {
    const key = store.key(i);
    if (!key?.startsWith(MEMORY_PREFIX) || key === MEMORY_PREFIX + code) continue;
    let until = 0;
    try {
      until = (JSON.parse(store.getItem(key) ?? "null") as RoomMemory | null)?.until ?? 0;
    } catch {
      /* lixo: apaga */
    }
    if (until < now) store.removeItem(key);
  }
  let saved: RoomMemory | null = null;
  try {
    saved = JSON.parse(store.getItem(MEMORY_PREFIX + code) ?? "null") as RoomMemory | null;
  } catch {
    saved = null;
  }
  const valid = saved && typeof saved.seat === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(saved.seat) && saved.until >= now ? saved : null;
  const memory: RoomMemory = { seat: valid?.seat ?? randomSeat(), until: valid?.until ?? now + MEMORY_MS };
  const key = hostKey ?? valid?.hostKey;
  if (key) memory.hostKey = key;
  store.setItem(MEMORY_PREFIX + code, JSON.stringify(memory));
  return memory;
}

/** "termina em 1 h 05 min", "termina em 4 min", "termina em instantes". */
export function remainingText(expiresAt: number, now: number): string {
  const minutes = Math.ceil((expiresAt - now) / 60_000);
  if (minutes <= 1) return "termina em instantes";
  if (minutes < 60) return `termina em ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `termina em ${h} h` : `termina em ${h} h ${String(m).padStart(2, "0")} min`;
}

/** Duração em "1 h 12 min" / "8 min" (cartão de "sala encerrada"). */
export function durationText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Por que a pessoa está fora da sala, dito com o que fazer. */
export function endedText(reason: TempRoomEndReason | MediaEndReason | "left" | null): { title: string; text: string } {
  switch (reason) {
    case "left":
      return { title: "Você saiu da sala", text: "Dá para voltar pelo mesmo link enquanto a sala estiver aberta." };
    case "removed":
      return { title: "Você foi tirado da sala", text: "Quem criou a sala tirou você. Se foi engano, peça para te deixarem voltar." };
    case "expired":
      return { title: "A sala acabou", text: "O tempo da sala terminou. Peça um link novo no Discord com o /aurora." };
    case "empty":
      return { title: "A sala acabou", text: "Ela ficou vazia por um tempo e fechou sozinha. Peça um link novo no Discord com o /aurora." };
    case "replaced":
      return { title: "Você abriu a sala em outro lugar", text: "A sala continua na outra aba ou no app. Para voltar aqui, entre de novo pelo mesmo link." };
    case "lost":
      return { title: "A conexão caiu", text: "Confira a sua internet e entre de novo pelo mesmo link." };
    default:
      return { title: "A sala acabou", text: "Quem criou a sala encerrou a chamada. Peça um link novo no Discord com o /aurora." };
  }
}

/** Mensagens do chat sem repetir (a mesma pode chegar duas vezes) e com no máximo 300 guardadas. */
export function appendChat(list: readonly MediaChatMessage[], message: MediaChatMessage, max = 300): MediaChatMessage[] {
  if (list.some((m) => m.id === message.id && m.identity === message.identity)) return list as MediaChatMessage[];
  const next = [...list, message];
  return next.length > max ? next.slice(next.length - max) : next;
}

export interface Tile {
  participant: MediaParticipant;
  camera: CameraFeed | null;
  speaking: boolean;
}

export interface StageLayout {
  /** Tela em destaque (a fixada, ou a primeira compartilhada; as outras viram blocos na faixa). */
  focus: ScreenShare | null;
  /** Pessoa fixada em destaque (no lugar da tela). */
  focusTile: Tile | null;
  otherShares: ScreenShare[];
  tiles: Tile[];
}

/** O que está fixado: a tela de alguém ou a própria pessoa. */
export type Pin = { kind: "share" | "person"; identity: string } | null;

/**
 * Como montar o palco: pessoa fixada em destaque; senão tela compartilhada em destaque;
 * senão todo mundo em grade (eu primeiro, depois na ordem de chegada).
 */
export function stageLayout(participants: readonly MediaParticipant[], cameras: readonly CameraFeed[], shares: readonly ScreenShare[], speaking: ReadonlySet<string>, pin: Pin = null): StageLayout {
  const ordered = [...participants].sort((a, b) => Number(b.local) - Number(a.local));
  const all = ordered.map((participant) => ({
    participant,
    camera: cameras.find((c) => c.identity === participant.identity) ?? null,
    speaking: speaking.has(participant.identity),
  }));
  // a tela de outra pessoa vem antes da minha (a minha eu já estou vendo)
  const sorted = [...shares].sort((a, b) => Number(a.local) - Number(b.local));
  const pinnedTile = pin?.kind === "person" ? all.find((t) => t.participant.identity === pin.identity) ?? null : null;
  if (pinnedTile) return { focus: null, focusTile: pinnedTile, otherShares: sorted, tiles: all.filter((t) => t !== pinnedTile) };
  const focus = (pin?.kind === "share" ? sorted.find((s) => s.identity === pin.identity) : undefined) ?? sorted[0] ?? null;
  return { focus, focusTile: null, otherShares: sorted.filter((s) => s !== focus), tiles: all };
}

/** Fixação que ainda vale: some quando a pessoa sai ou a tela fixada para. */
export function livePin(pin: Pin, participants: readonly MediaParticipant[], shares: readonly ScreenShare[]): Pin {
  if (!pin) return null;
  const alive = pin.kind === "person" ? participants.some((p) => p.identity === pin.identity) : shares.some((s) => s.identity === pin.identity);
  return alive ? pin : null;
}

export interface GridFit {
  columns: number;
  tileWidth: number;
  tileHeight: number;
}

/**
 * Maior bloco que cabe na área: testa cada número de colunas e fica com o de maior área,
 * mantendo a proporção (16:9, ou 3:4 em tela de pé). Assim a grade nunca passa por baixo dos botões.
 */
export function fitGrid(count: number, width: number, height: number, gap: number, aspect: number): GridFit {
  const n = Math.max(1, count);
  let best: GridFit = { columns: 1, tileWidth: 0, tileHeight: 0 };
  for (let columns = 1; columns <= n; columns++) {
    const rows = Math.ceil(n / columns);
    let w = (width - gap * (columns - 1)) / columns;
    let h = w / aspect;
    const maxH = (height - gap * (rows - 1)) / rows;
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }
    if (w <= 0 || h <= 0) continue;
    if (w * h > best.tileWidth * best.tileHeight) best = { columns, tileWidth: Math.floor(w), tileHeight: Math.floor(h) };
  }
  return best;
}

/**
 * Som de entrada da sala: "self" quando eu acabei de entrar, "other" quando chegou mais alguém.
 * `previous` null = primeira lista depois de conectar (quem já estava lá não conta como chegada).
 * Saídas dos outros não tocam nada; a minha saída toca só para mim, fora daqui.
 */
export function joinSound(previous: ReadonlySet<string> | null, next: readonly MediaParticipant[]): "self" | "other" | null {
  if (previous === null) return next.some((p) => p.local) ? "self" : null;
  return next.some((p) => !p.local && !previous.has(p.identity)) ? "other" : null;
}
