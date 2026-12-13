import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import {
  LIMITS,
  type IceServer,
  type TempRoomCreated,
  type TempRoomEndReason,
  type TempRoomHostLink,
  type TempRoomInfo,
  type TempRoomJoinResponse,
  type TempRoomParticipant,
} from "@aurora/schema";
import { HttpError } from "./errors.ts";
import { RateLimiter } from "./rate-limit.ts";
import type { Store, TempRoomRow } from "./store.ts";
import type { IceServerSource } from "./turn.ts";

/**
 * Salas temporárias (docs/16): o bot do Discord pede uma sala, quem tem o link entra com um nome.
 * Nada aqui toca em contas, servidores ou canais: a credencial de convidado só abre a sala de mídia
 * daquela sala, e o chat vai pelo canal de dados do LiveKit (some com a sala, o servidor não guarda).
 */

/** O que o servidor precisa do LiveKit para as salas (trocado por um falso nos testes). */
export interface RoomMedia {
  participants(room: string): Promise<TempRoomParticipant[]>;
  /** Cria a sala de mídia com o limite de pessoas (se já existir, nada muda). */
  prepare(room: string, maxParticipants: number): Promise<void>;
  /** Derruba todo mundo e apaga a sala de mídia. */
  close(room: string): Promise<void>;
  remove(room: string, identity: string): Promise<void>;
  /** Silencia o microfone publicado (a pessoa pode religar; para impedir, tire da sala). */
  mute(room: string, identity: string): Promise<void>;
  /** Nomes das salas de mídia que existem agora e começam com `prefix`. */
  liveRooms(prefix: string): Promise<string[]>;
}

export function livekitRoomMedia(apiUrl: string, apiKey: string, apiSecret: string): RoomMedia {
  const service = new RoomServiceClient(apiUrl, apiKey, apiSecret);
  return {
    async participants(room) {
      try {
        return (await service.listParticipants(room)).map((p) => ({ identity: p.identity, name: p.name || p.identity }));
      } catch (error) {
        // sala de mídia ainda não criada (ninguém entrou) = vazia; outro erro sobe (não dá para afirmar que está vazia)
        if (/not.?found|does not exist/i.test(String((error as Error)?.message))) return [];
        throw error;
      }
    },
    async prepare(room, maxParticipants) {
      await service.createRoom({ name: room, maxParticipants, emptyTimeout: LIMITS.tempRoomEmptyMinutes * 60, departureTimeout: 60 });
    },
    async close(room) {
      await service.deleteRoom(room).catch(() => undefined);
    },
    async remove(room, identity) {
      await service.removeParticipant(room, identity);
    },
    async liveRooms(prefix) {
      return (await service.listRooms()).map((room) => room.name).filter((name) => name.startsWith(prefix));
    },
    async mute(room, identity) {
      const participant = await service.getParticipant(room, identity);
      await Promise.all(
        participant.tracks
          .filter((track) => track.source === TrackSource.MICROPHONE)
          .map((track) => service.mutePublishedTrack(room, identity, track.sid, true)),
      );
    },
  };
}

export interface RoomDeps {
  store: Store;
  /** Credenciais do LiveKit (as mesmas da voz). Sem elas, entrar numa sala responde 503. */
  voice?: { apiKey: string; apiSecret: string; url?: string };
  media?: RoomMedia;
  turn?: IceServerSource;
  /** Chave do bot do Discord (`Authorization: Bot <chave>`). Sem ela, criar sala fica desligado. */
  botKey?: string;
  clientIp: (request: FastifyRequest) => string;
  /** Relógio (testes). */
  now?: () => number;
  /** Testes: entradas por minuto por IP (padrão 20). */
  joinLimit?: number;
  /** Testes: ações de anfitrião por minuto por IP (padrão 30). */
  hostLimit?: number;
}

const CODE = /^[A-Za-z0-9_-]{22}$/;
const IDENTITY = /^[a-z]+-[a-f0-9]{16}$/;
/** Salas encerradas ficam 24 h (para o cartão do bot mostrar "encerrada") e depois somem do banco. */
const KEEP_ENDED_MS = 24 * 3_600_000;
/** O LiveKit renova a credencial de quem já está dentro; esta só precisa valer para entrar. */
const JOIN_TOKEN_MAX_S = 15 * 60;
/** Salas abertas ao mesmo tempo por pessoa do Discord. */
const OPEN_ROOMS_PER_CREATOR = 3;
export const TEMP_ROOM_SWEEP_MS = 30_000;

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const sameSecret = (given: string, expectedHash: Buffer) => timingSafeEqual(sha256(given), expectedHash);
const MEDIA_PREFIX = "aurora-sala-";
const mediaRoom = (code: string) => `${MEDIA_PREFIX}${code}`;

/** Nome de convidado: sem caracteres de controle nem invisíveis, espaços juntados. */
export function cleanGuestName(raw: string, max: number = LIMITS.tempRoomGuestNameMax): string {
  return raw
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

const createBody = z.object({
  title: z.string().max(200).optional(),
  durationMinutes: z.number().int().optional(),
  creator: z.object({ discordId: z.string().regex(/^\d{1,20}$/, "ID do Discord inválido."), name: z.string().max(100) }),
  discord: z.object({ guildId: z.string().regex(/^\d{1,20}$/).optional(), guildName: z.string().max(200).optional(), channelId: z.string().regex(/^\d{1,20}$/).optional() }).optional(),
});
const patchBody = z.object({ discordMessageId: z.string().regex(/^\d{1,20}$/, "ID de mensagem inválido.") });
const joinBody = z.object({
  name: z.string().max(200),
  hostKey: z.string().max(100).optional(),
  seat: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Vaga inválida.").optional(),
});
const hostLinkBody = z.object({ discordId: z.string().regex(/^\d{1,20}$/, "ID do Discord inválido.") });
const lockBody = z.object({ locked: z.boolean() });
const extendBody = z.object({ minutes: z.number().int().refine((m) => (LIMITS.tempRoomExtendOptions as readonly number[]).includes(m), "Escolha 30 min, 1 h ou 2 h.") });

/** Novo fim da sala ao pedir mais `minutes`, ou null se já está no limite (8 h à frente, 24 h de vida). */
export function extendedExpiry(room: { createdAt: number; expiresAt: number }, minutes: number, now: number): number | null {
  const ceiling = Math.min(now + LIMITS.tempRoomMinutesMax * 60_000, room.createdAt + LIMITS.tempRoomLifetimeMaxMinutes * 60_000);
  const next = Math.min(room.expiresAt + minutes * 60_000, ceiling);
  return next > room.expiresAt ? next : null;
}

export function registerRoomRoutes(app: FastifyInstance, deps: RoomDeps): { sweep: () => Promise<void> } {
  const { store, voice, media, turn, clientIp } = deps;
  const now = deps.now ?? Date.now;
  const botKeyHash = deps.botKey ? sha256(deps.botKey) : null;
  const joinLimiter = new RateLimiter(deps.joinLimit ?? 20, 60_000);
  const lookupLimiter = new RateLimiter(60, 60_000);
  // o bot acompanha várias salas ao mesmo tempo (uma lista a cada 30 s + criações): folga maior
  const botLimiter = new RateLimiter(300, 60_000);
  const hostLimiter = new RateLimiter(deps.hostLimit ?? 30, 60_000);
  /**
   * Quem o anfitrião tirou, por sala. A credencial do LiveKit não tem como ser revogada: quem foi
   * tirado ainda poderia reconectar com ela, então a varredura tira de novo (identidade é fixa no token).
   */
  const kicked = new Map<string, Set<string>>();
  const limit = (limiter: RateLimiter, key: string) => {
    if (!limiter.allow(key)) throw new HttpError(429, "rate_limited", "Muitas tentativas seguidas. Espere um minuto e tente de novo.");
  };

  /* ---------- quem pode o quê ---------- */
  const requireBot = (request: FastifyRequest) => {
    if (!botKeyHash) throw new HttpError(503, "rooms_disabled", "As salas temporárias não estão ligadas neste servidor (falta AURORA_BOT_KEY).");
    const match = /^Bot (\S{1,200})$/.exec(request.headers.authorization ?? "");
    if (!match?.[1] || !sameSecret(match[1], botKeyHash)) throw new HttpError(401, "unauthorized", "Chave do bot inválida.");
    limit(botLimiter, "bot");
  };
  /** Sala pelo código (404 igual para código inválido e inexistente). */
  const findRoom = (code: string): TempRoomRow => {
    const room = CODE.test(code) ? store.getTempRoom(code) : undefined;
    if (!room) throw new HttpError(404, "room_not_found", "Sala não encontrada. Confira o link ou peça um novo a quem criou.");
    return room;
  };
  const isHost = (room: TempRoomRow, key: string | undefined) => typeof key === "string" && key.length > 0 && sameSecret(key, Buffer.from(room.hostKeyHash, "hex"));
  const requireHost = (request: FastifyRequest, room: TempRoomRow) => {
    limit(hostLimiter, `host:${clientIp(request)}`);
    const key = request.headers["x-room-host-key"];
    if (!isHost(room, typeof key === "string" ? key : undefined)) throw new HttpError(403, "not_host", "Só quem criou a sala pode fazer isso.");
  };
  const requireOpen = (room: TempRoomRow) => {
    if (room.endedAt !== null) throw new HttpError(410, "room_ended", "Essa sala já acabou. Peça um link novo a quem criou.");
  };

  /* ---------- estado ---------- */
  const participantsOf = async (room: TempRoomRow): Promise<TempRoomParticipant[]> => {
    if (room.endedAt !== null || !media) return [];
    try {
      return await media.participants(mediaRoom(room.code));
    } catch {
      return [];
    }
  };
  const info = async (room: TempRoomRow, forBot = false): Promise<TempRoomInfo> => ({
    code: room.code,
    title: room.title,
    creatorName: room.creatorName,
    guildName: room.discordGuildName,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    endedAt: room.endedAt,
    endReason: room.endReason as TempRoomEndReason | null,
    locked: room.locked,
    participants: await participantsOf(room),
    ...(forBot && { discord: { guildId: room.discordGuildId, channelId: room.discordChannelId, messageId: room.discordMessageId } }),
  });
  const end = async (room: TempRoomRow, reason: TempRoomEndReason) => {
    kicked.delete(room.code);
    if (store.endTempRoom(room.code, reason, now())) await media?.close(mediaRoom(room.code));
  };
  const publicBase = (request: FastifyRequest) => `${request.protocol}://${request.host}`;
  /**
   * Segredo do anfitrião derivado da chave do bot: o servidor guarda só o hash, mas consegue refazer
   * o link quando quem criou pede de novo pelo cartão (a mensagem particular do bot some ao recarregar).
   */
  const hostKeyFor = (code: string) => (deps.botKey ? createHmac("sha256", deps.botKey).update(`anfitriao:${code}`).digest("base64url") : randomBytes(24).toString("base64url"));

  /* ---------- bot ---------- */
  app.post("/api/rooms", async (request, reply): Promise<TempRoomCreated> => {
    requireBot(request);
    const body = createBody.parse(request.body);
    if (store.countOpenTempRoomsBy(body.creator.discordId) >= OPEN_ROOMS_PER_CREATOR) {
      throw new HttpError(429, "too_many_rooms", `Você já tem ${OPEN_ROOMS_PER_CREATOR} salas abertas. Encerre uma antes de criar outra.`);
    }
    const minutes = Math.min(LIMITS.tempRoomMinutesMax, Math.max(LIMITS.tempRoomMinutesMin, body.durationMinutes ?? LIMITS.tempRoomMinutesDefault));
    const creatorName = cleanGuestName(body.creator.name) || "Alguém do Discord";
    const title = cleanGuestName(body.title ?? "").slice(0, LIMITS.tempRoomTitleMax) || `Sala de ${creatorName}`;
    const code = randomBytes(16).toString("base64url"); // 128 bits: não dá para adivinhar
    const hostKey = hostKeyFor(code);
    const createdAt = now();
    store.createTempRoom({
      code,
      title,
      creatorDiscordId: body.creator.discordId,
      creatorName,
      discordGuildId: body.discord?.guildId ?? null,
      // mesmo filtro do nome de convidado: sem invisíveis nem quebras de linha
      discordGuildName: cleanGuestName(body.discord?.guildName ?? "", 100) || null,
      discordChannelId: body.discord?.channelId ?? null,
      hostKeyHash: sha256(hostKey).toString("hex"),
      createdAt,
      expiresAt: createdAt + minutes * 60_000,
    });
    const url = `${publicBase(request)}/s/${code}`;
    reply.status(201);
    return { room: await info(findRoom(code), true), url, appUrl: `aurora://s/${code}`, hostUrl: `${url}#anfitriao=${hostKey}`, hostKey };
  });

  app.post<{ Params: { code: string } }>("/api/rooms/:code/host-link", async (request): Promise<TempRoomHostLink> => {
    requireBot(request);
    const { discordId } = hostLinkBody.parse(request.body);
    const room = findRoom(request.params.code);
    requireOpen(room);
    if (room.creatorDiscordId !== discordId) throw new HttpError(403, "not_creator", "Só quem criou a sala recebe o link de anfitrião.");
    const hostKey = hostKeyFor(room.code);
    // salas criadas antes deste esquema (ou com outra chave do bot) não têm como refazer o link
    if (!isHost(room, hostKey)) throw new HttpError(409, "host_link_unavailable", "Não dá para refazer o link desta sala. Use o link que o bot mandou em particular quando ela foi criada.");
    return { hostUrl: `${publicBase(request)}/s/${room.code}#anfitriao=${hostKey}` };
  });

  app.get("/api/rooms", async (request) => {
    requireBot(request);
    return Promise.all(store.openTempRooms().map((room) => info(room, true)));
  });

  app.patch<{ Params: { code: string } }>("/api/rooms/:code", async (request) => {
    requireBot(request);
    const room = findRoom(request.params.code);
    store.setTempRoomDiscordMessage(room.code, patchBody.parse(request.body).discordMessageId);
    return info(findRoom(room.code), true);
  });

  app.delete<{ Params: { code: string } }>("/api/rooms/:code", async (request) => {
    requireBot(request);
    const room = findRoom(request.params.code);
    await end(room, "bot");
    return info(findRoom(room.code), true);
  });

  /* ---------- quem tem o link ---------- */
  app.get<{ Params: { code: string } }>("/api/rooms/:code", async (request) => {
    const isBot = /^Bot /.test(request.headers.authorization ?? "");
    if (isBot) requireBot(request);
    else limit(lookupLimiter, `room-lookup:${clientIp(request)}`);
    return info(findRoom(request.params.code), isBot);
  });

  app.post<{ Params: { code: string } }>("/api/rooms/:code/join", async (request): Promise<TempRoomJoinResponse> => {
    limit(joinLimiter, `room-join:${clientIp(request)}`);
    const body = joinBody.parse(request.body);
    const room = findRoom(request.params.code);
    requireOpen(room);
    const host = isHost(room, body.hostKey);
    if (body.hostKey && !host) throw new HttpError(403, "not_host", "O link de anfitrião não confere. Use o link que o bot te mandou em particular.");
    const name = cleanGuestName(body.name);
    if (!name) throw new HttpError(400, "invalid_request", "Digite um nome para entrar na sala.");
    if (room.locked && !host) throw new HttpError(403, "room_locked", "A sala está trancada: quem criou não está deixando ninguém novo entrar.");
    if (!voice || !media) throw new HttpError(503, "voice_unavailable", "A voz não está configurada neste servidor.");
    const participants = await participantsOf(room);
    if (participants.length >= LIMITS.tempRoomParticipantsMax) {
      throw new HttpError(403, "room_full", `A sala está cheia (${LIMITS.tempRoomParticipantsMax} pessoas). Tente de novo quando alguém sair.`);
    }
    await media.prepare(mediaRoom(room.code), LIMITS.tempRoomParticipantsMax).catch((error) => request.log.warn({ err: error }, "não deu para preparar a sala de mídia"));
    // a mesma vaga (mesmo navegador) volta com a mesma identidade: o LiveKit troca a conexão antiga
    const suffix = body.seat ? createHash("sha256").update(`${room.code}:${body.seat}`).digest("hex").slice(0, 16) : randomBytes(8).toString("hex");
    const identity = `${host ? "anfitriao" : "convidado"}-${suffix}`;
    if (kicked.get(room.code)?.has(identity)) throw new HttpError(403, "removed_from_room", "Quem criou a sala tirou você. Se foi engano, peça para te deixarem voltar.");
    const ttl = Math.max(60, Math.min(JOIN_TOKEN_MAX_S, Math.floor((room.expiresAt - now()) / 1000)));
    const token = new AccessToken(voice.apiKey, voice.apiSecret, { identity, name, ttl, metadata: JSON.stringify({ host }) });
    token.addGrant({
      room: mediaRoom(room.code),
      roomJoin: true,
      canPublish: true,
      canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
      canSubscribe: true,
      canPublishData: true, // chat da sala
    });
    const url = voice.url || `${request.protocol === "https" ? "wss" : "ws"}://${request.hostname}:7880`;
    let iceServers: IceServer[] | undefined;
    if (turn) {
      try {
        iceServers = await turn();
      } catch (error) {
        request.log.warn({ err: error }, "retransmissor TURN indisponível: entrada na sala só com conexão direta");
      }
    }
    store.touchTempRoom(room.code, now());
    return {
      room: await info(room),
      voice: { url, token: await token.toJwt(), room: mediaRoom(room.code), ...(iceServers && { iceServers }) },
      me: { identity, name, host },
    };
  });

  /* ---------- anfitrião (segredo no cabeçalho X-Room-Host-Key) ---------- */
  app.post<{ Params: { code: string } }>("/api/rooms/:code/end", async (request) => {
    const room = findRoom(request.params.code);
    requireHost(request, room);
    await end(room, "host");
    return info(findRoom(room.code));
  });

  app.put<{ Params: { code: string } }>("/api/rooms/:code/lock", async (request) => {
    const room = findRoom(request.params.code);
    requireHost(request, room);
    requireOpen(room);
    store.setTempRoomLocked(room.code, lockBody.parse(request.body).locked);
    return info(findRoom(room.code));
  });

  app.post<{ Params: { code: string } }>("/api/rooms/:code/extend", async (request) => {
    const room = findRoom(request.params.code);
    requireHost(request, room);
    requireOpen(room);
    const next = extendedExpiry(room, extendBody.parse(request.body).minutes, now());
    if (next === null) throw new HttpError(409, "room_time_limit", "A sala já está no tempo máximo: até 8 h à frente e 24 h no total. Para mais, crie outra com o /aurora.");
    store.setTempRoomExpiry(room.code, next);
    return info(findRoom(room.code));
  });

  const participantAction = (action: "remove" | "mute") =>
    async (request: FastifyRequest<{ Params: { code: string; identity: string } }>, reply: import("fastify").FastifyReply) => {
      const room = findRoom(request.params.code);
      requireHost(request, room);
      requireOpen(room);
      const { identity } = request.params;
      if (!IDENTITY.test(identity)) throw new HttpError(404, "participant_not_found", "Essa pessoa não está na sala.");
      if (!media) throw new HttpError(503, "voice_unavailable", "A voz não está configurada neste servidor.");
      try {
        await media[action](mediaRoom(room.code), identity);
      } catch {
        throw new HttpError(404, "participant_not_found", "Essa pessoa não está mais na sala.");
      }
      if (action === "remove") {
        const set = kicked.get(room.code) ?? new Set<string>();
        set.add(identity);
        kicked.set(room.code, set);
      }
      return reply.status(204).send();
    };
  app.post("/api/rooms/:code/participants/:identity/remove", participantAction("remove"));
  app.post("/api/rooms/:code/participants/:identity/mute", participantAction("mute"));

  /* ---------- fim automático: prazo ou sala vazia ---------- */
  let sweeping = false;
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const at = now();
      for (const room of store.openTempRooms()) {
        if (at >= room.expiresAt) {
          await end(room, "expired");
          continue;
        }
        if (!media) continue;
        let people: TempRoomParticipant[];
        try {
          people = await media.participants(mediaRoom(room.code));
        } catch {
          continue; // LiveKit fora do ar: não dá para afirmar que está vazia
        }
        const out = kicked.get(room.code);
        if (out) {
          for (const person of people.filter((p) => out.has(p.identity))) await media.remove(mediaRoom(room.code), person.identity).catch(() => undefined);
          people = people.filter((p) => !out.has(p.identity));
        }
        if (people.length > 0) store.touchTempRoom(room.code, at);
        else if (at - room.lastActiveAt >= LIMITS.tempRoomEmptyMinutes * 60_000) await end(room, "empty");
      }
      // Sala de mídia sem sala aberta: alguém reconectou com uma credencial ainda válida depois do fim
      // (o LiveKit recria a sala ao entrar). Fecha de novo.
      if (media) {
        const open = new Set(store.openTempRooms().map((room) => mediaRoom(room.code)));
        const live = await Promise.resolve().then(() => media.liveRooms(MEDIA_PREFIX)).catch(() => [] as string[]);
        for (const name of live) if (!open.has(name)) await media.close(name);
      }
      store.purgeTempRooms(at - KEEP_ENDED_MS);
    } finally {
      sweeping = false;
    }
  };
  const timer = setInterval(() => void sweep().catch((error) => app.log.error(error)), TEMP_ROOM_SWEEP_MS);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  return { sweep };
}
