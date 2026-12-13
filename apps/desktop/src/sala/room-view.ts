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
  /** Tela em destaque (a primeira compartilhada; as outras viram blocos na faixa). */
  focus: ScreenShare | null;
  otherShares: ScreenShare[];
  tiles: Tile[];
}

/** Como montar o palco: tela compartilhada em destaque; pessoas em grade (eu primeiro, depois na ordem de chegada). */
export function stageLayout(participants: readonly MediaParticipant[], cameras: readonly CameraFeed[], shares: readonly ScreenShare[], speaking: ReadonlySet<string>, pinned: string | null = null): StageLayout {
  const ordered = [...participants].sort((a, b) => Number(b.local) - Number(a.local));
  const tiles = ordered.map((participant) => ({
    participant,
    camera: cameras.find((c) => c.identity === participant.identity) ?? null,
    speaking: speaking.has(participant.identity),
  }));
  // a tela de outra pessoa vem antes da minha (a minha eu já estou vendo)
  const sorted = [...shares].sort((a, b) => Number(a.local) - Number(b.local));
  const focus = sorted.find((s) => s.identity === pinned) ?? sorted[0] ?? null;
  return { focus, otherShares: sorted.filter((s) => s !== focus), tiles };
}

/** Grade com colunas suficientes para ficar o mais quadrada possível (1 → 1, 2 → 2, 5 → 3, 10 → 4). */
export function gridColumns(count: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(count)));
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
