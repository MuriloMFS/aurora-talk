import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { LIMITS, type TempRoomCreated, type TempRoomInfo, type TempRoomJoinResponse, type TempRoomParticipant } from "@aurora/schema";
import { buildApp } from "./http.ts";
import { Gateway } from "./gateway.ts";
import { Store } from "./store.ts";
import { cleanGuestName, type RoomMedia } from "./rooms.ts";

const BOT_KEY = "chave-do-bot-de-teste-com-mais-de-32-caracteres";

/** LiveKit falso: quem está em cada sala, o que foi fechado, tirado e silenciado. */
class FakeMedia implements RoomMedia {
  rooms = new Map<string, TempRoomParticipant[]>();
  closed: string[] = [];
  prepared: string[] = [];
  removed: string[] = [];
  muted: string[] = [];
  down = false;
  async participants(room: string) {
    if (this.down) throw new Error("LiveKit fora do ar");
    return this.rooms.get(room) ?? [];
  }
  async prepare(room: string) {
    this.prepared.push(room);
  }
  async close(room: string) {
    this.closed.push(room);
    this.rooms.delete(room);
  }
  async remove(room: string, identity: string) {
    const list = this.rooms.get(room) ?? [];
    if (!list.some((p) => p.identity === identity)) throw new Error("not found");
    this.removed.push(identity);
    this.rooms.set(room, list.filter((p) => p.identity !== identity));
  }
  async liveRooms(prefix: string) {
    return [...this.rooms.keys()].filter((name) => name.startsWith(prefix));
  }
  async mute(room: string, identity: string) {
    if (!(this.rooms.get(room) ?? []).some((p) => p.identity === identity)) throw new Error("not found");
    this.muted.push(identity);
  }
}

let clock = Date.UTC(2026, 11, 12, 15, 0);
const media = new FakeMedia();
let app: FastifyInstance;
let store: Store;
let base = "";

async function call<T = unknown>(method: string, path: string, opts: { bot?: string | null; host?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  const bot = opts.bot === undefined ? null : opts.bot;
  if (bot) headers.Authorization = `Bot ${bot}`;
  if (opts.host) headers["X-Room-Host-Key"] = opts.host;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T };
}
const create = (body: Record<string, unknown> = {}) =>
  call<TempRoomCreated>("POST", "/api/rooms", { bot: BOT_KEY, body: { creator: { discordId: "111", name: "Murilo" }, ...body } });
const join = (code: string, name: string, hostKey?: string) => call<TempRoomJoinResponse>("POST", `/api/rooms/${code}/join`, { body: { name, ...(hostKey && { hostKey }) } });
const join2 = (code: string, name: string, extra: { hostKey?: string; seat?: string }) => call<TempRoomJoinResponse>("POST", `/api/rooms/${code}/join`, { body: { name, ...extra } });
const decodeJwt = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8")) as Record<string, any>;
const sweep = () => (app as unknown as { sweepRooms: () => Promise<void> }).sweepRooms();
/** Põe alguém "dentro" da sala de mídia falsa. */
const occupy = (code: string, n = 1) =>
  media.rooms.set(`aurora-sala-${code}`, Array.from({ length: n }, (_, i) => ({ identity: `convidado-${i.toString(16).padStart(16, "0")}`, name: `P${i}` })));

beforeAll(async () => {
  store = new Store(":memory:");
  app = await buildApp({
    store,
    gateway: new Gateway(store),
    voice: { apiKey: "devkey", apiSecret: "secret" },
    roomMedia: media,
    botKey: BOT_KEY,
    now: () => clock,
    limits: { roomJoin: 100_000, roomHost: 100_000 },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  store.close();
});

describe("salas temporárias: bot", () => {
  it("só o bot cria: sem chave ou chave errada = 401", async () => {
    expect((await call("POST", "/api/rooms", { body: { creator: { discordId: "1", name: "x" } } })).status).toBe(401);
    expect((await call("POST", "/api/rooms", { bot: "errada", body: { creator: { discordId: "1", name: "x" } } })).status).toBe(401);
    expect((await call("GET", "/api/rooms", { bot: "errada" })).status).toBe(401);
  });

  it("servidor sem AURORA_BOT_KEY: salas desligadas (503), sem quebrar o resto", async () => {
    const other = new Store(":memory:");
    const off = await buildApp({ store: other, gateway: new Gateway(other) });
    const res = await off.inject({ method: "POST", url: "/api/rooms", headers: { authorization: `Bot ${BOT_KEY}` }, payload: {} });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("rooms_disabled");
    await off.close();
    other.close();
  });

  it("cria com código de 128 bits, links certos e duração dentro dos limites", async () => {
    const res = await create({ title: "Revisão\u0000 do  projeto", durationMinutes: 60, discord: { guildId: "222", channelId: "333" } });
    expect(res.status).toBe(201);
    const { room, url, appUrl, hostUrl, hostKey } = res.data;
    expect(room.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(url).toBe(`${base}/s/${room.code}`);
    expect(appUrl).toBe(`aurora://s/${room.code}`);
    expect(hostUrl).toBe(`${url}#anfitriao=${hostKey}`); // fragmento: não vai ao servidor
    expect(room.title).toBe("Revisão do projeto");
    expect(room.expiresAt - room.createdAt).toBe(60 * 60_000);
    expect(room.discord).toEqual({ guildId: "222", channelId: "333", messageId: null });
    expect((await create({ durationMinutes: 1, creator: { discordId: "112", name: "Ana" } })).data.room).toMatchObject({ title: "Sala de Ana" });
    const short = (await create({ durationMinutes: 1, creator: { discordId: "113", name: "a" } })).data.room;
    expect(short.expiresAt - short.createdAt).toBe(LIMITS.tempRoomMinutesMin * 60_000);
    const long = (await create({ durationMinutes: 99_999, creator: { discordId: "113", name: "a" } })).data.room;
    expect(long.expiresAt - long.createdAt).toBe(LIMITS.tempRoomMinutesMax * 60_000);
    const dflt = (await create({ creator: { discordId: "114", name: "a" } })).data.room;
    expect(dflt.expiresAt - dflt.createdAt).toBe(LIMITS.tempRoomMinutesDefault * 60_000);
    const codes = new Set([room.code, short.code, long.code, dflt.code]);
    expect(codes.size).toBe(4);
  });

  it("no máximo 3 salas abertas por pessoa do Discord", async () => {
    for (let i = 0; i < 3; i++) expect((await create({ creator: { discordId: "500", name: "Beto" } })).status).toBe(201);
    const fourth = await create({ creator: { discordId: "500", name: "Beto" } });
    expect(fourth.status).toBe(429);
    expect(fourth.data).toMatchObject({ error: { code: "too_many_rooms" } });
    expect((await create({ creator: { discordId: "501", name: "Caio" } })).status).toBe(201); // outra pessoa pode
  });

  it("valida o pedido: ID do Discord só com números", async () => {
    expect((await create({ creator: { discordId: "abc", name: "x" } })).status).toBe(400);
  });

  it("lista as abertas (para retomar depois de reiniciar) e guarda a mensagem do cartão", async () => {
    const { room } = (await create({ creator: { discordId: "600", name: "Dani" }, discord: { guildId: "1", channelId: "2" } })).data;
    const patched = await call<TempRoomInfo>("PATCH", `/api/rooms/${room.code}`, { bot: BOT_KEY, body: { discordMessageId: "999" } });
    expect(patched.data.discord).toEqual({ guildId: "1", channelId: "2", messageId: "999" });
    const list = (await call<TempRoomInfo[]>("GET", "/api/rooms", { bot: BOT_KEY })).data;
    expect(list.find((r) => r.code === room.code)?.discord?.messageId).toBe("999");
    // quem só tem o link não vê dados do Discord
    const pub = (await call<TempRoomInfo>("GET", `/api/rooms/${room.code}`)).data;
    expect(pub.discord).toBeUndefined();
    expect(pub.title).toBe("Sala de Dani");
  });
});

describe("salas temporárias: convidados e anfitrião", () => {
  let created: TempRoomCreated;
  beforeAll(async () => {
    created = (await create({ creator: { discordId: "700", name: "Eva" }, durationMinutes: 120 })).data;
  });

  it("código inválido ou inexistente: 404 igual", async () => {
    expect((await call("GET", "/api/rooms/nao-existe")).status).toBe(404);
    expect((await call("GET", "/api/rooms/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    expect((await join("AAAAAAAAAAAAAAAAAAAAAA", "x")).status).toBe(404);
  });

  it("convidado entra com o nome: credencial só daquela sala, com voz, câmera, tela e chat", async () => {
    const res = await join(created.room.code, "  Fulano​  de   Tal ");
    expect(res.status).toBe(200);
    expect(res.data.me).toMatchObject({ name: "Fulano de Tal", host: false });
    expect(res.data.me.identity).toMatch(/^convidado-[a-f0-9]{16}$/);
    const claims = decodeJwt(res.data.voice.token);
    expect(claims.video).toMatchObject({ room: `aurora-sala-${created.room.code}`, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    expect(claims.video.roomAdmin).toBeUndefined();
    expect(claims.video.canPublishSources.sort()).toEqual(["camera", "microphone", "screen_share", "screen_share_audio"]);
    expect(JSON.parse(claims.metadata)).toEqual({ host: false });
    expect(claims.exp - claims.nbf).toBeLessThanOrEqual(15 * 60);
    expect(media.prepared).toContain(`aurora-sala-${created.room.code}`);
    // a credencial de mídia não serve como sessão do Aurora
    const me = await fetch(`${base}/api/users/@me`, { headers: { Authorization: `Bearer ${res.data.voice.token}` } });
    expect(me.status).toBe(401);
  });

  it("nome vazio (ou só invisíveis) não entra", async () => {
    expect((await join(created.room.code, "   ")).status).toBe(400);
    expect((await join(created.room.code, "​\u0007")).status).toBe(400);
    expect(cleanGuestName("a".repeat(100))).toHaveLength(LIMITS.tempRoomGuestNameMax);
  });

  it("anfitrião entra pelo segredo; segredo errado é recusado", async () => {
    const host = await join(created.room.code, "Eva", created.hostKey);
    expect(host.data.me).toMatchObject({ host: true });
    expect(host.data.me.identity).toMatch(/^anfitriao-/);
    expect(JSON.parse(decodeJwt(host.data.voice.token).metadata)).toEqual({ host: true });
    expect((await join(created.room.code, "Eva", "segredo-errado")).status).toBe(403);
  });

  it("trancar: só o anfitrião; convidado novo fica de fora, anfitrião ainda entra", async () => {
    expect((await call("PUT", `/api/rooms/${created.room.code}/lock`, { body: { locked: true } })).status).toBe(403);
    expect((await call("PUT", `/api/rooms/${created.room.code}/lock`, { host: "errado", body: { locked: true } })).status).toBe(403);
    expect((await call<TempRoomInfo>("PUT", `/api/rooms/${created.room.code}/lock`, { host: created.hostKey, body: { locked: true } })).data.locked).toBe(true);
    expect((await join(created.room.code, "Gil")).data).toMatchObject({ error: { code: "room_locked" } });
    expect((await join(created.room.code, "Eva", created.hostKey)).status).toBe(200);
    await call("PUT", `/api/rooms/${created.room.code}/lock`, { host: created.hostKey, body: { locked: false } });
    expect((await join(created.room.code, "Gil")).status).toBe(200);
  });

  it("sala cheia (25) recusa mais um", async () => {
    occupy(created.room.code, LIMITS.tempRoomParticipantsMax);
    const res = await join(created.room.code, "Hugo");
    expect(res.status).toBe(403);
    expect(res.data).toMatchObject({ error: { code: "room_full" } });
    expect((await call<TempRoomInfo>("GET", `/api/rooms/${created.room.code}`)).data.participants).toHaveLength(LIMITS.tempRoomParticipantsMax);
  });

  it("tirar e silenciar: só o anfitrião e só quem está na sala", async () => {
    occupy(created.room.code, 2);
    const target = "convidado-0000000000000001";
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${target}/remove`)).status).toBe(403);
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${target}/mute`, { host: created.hostKey })).status).toBe(204);
    expect(media.muted).toContain(target);
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${target}/remove`, { host: created.hostKey })).status).toBe(204);
    expect(media.removed).toContain(target);
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${target}/remove`, { host: created.hostKey })).status).toBe(404);
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/..%2F..%2Fx/remove`, { host: created.hostKey })).status).toBe(404);
  });

  it("quem foi tirado e reconecta com a credencial antiga sai de novo na varredura", async () => {
    occupy(created.room.code, 2);
    const target = "convidado-0000000000000001";
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${target}/remove`, { host: created.hostKey })).status).toBe(204);
    // reconecta (a credencial ainda vale): o LiveKit deixaria entrar
    const room = `aurora-sala-${created.room.code}`;
    media.rooms.set(room, [...(media.rooms.get(room) ?? []), { identity: target, name: "Volta" }]);
    media.removed.length = 0;
    await sweep();
    expect(media.removed).toEqual([target]);
    expect((media.rooms.get(room) ?? []).map((p) => p.identity)).not.toContain(target);
  });

  it("mais tempo: só o anfitrião, só 30/60/120 min, e com teto", async () => {
    const res = await create({ creator: { discordId: "780", name: "Zé" }, durationMinutes: 120 });
    const { code } = res.data.room;
    const path = `/api/rooms/${code}/extend`;
    expect((await call("POST", path, { body: { minutes: 30 } })).status).toBe(403);
    expect((await call("POST", path, { host: res.data.hostKey, body: { minutes: 45 } })).status).toBe(400);
    const more = await call<TempRoomInfo>("POST", path, { host: res.data.hostKey, body: { minutes: 60 } });
    expect(more.status).toBe(200);
    expect(more.data.expiresAt).toBe(res.data.room.expiresAt + 60 * 60_000);
    expect((await call<TempRoomInfo>("GET", `/api/rooms/${code}`)).data.expiresAt).toBe(more.data.expiresAt);
  });

  it("teto do tempo: 8 h à frente e 24 h no total", async () => {
    const { extendedExpiry } = await import("./rooms.ts");
    const h = 60 * 60_000;
    expect(extendedExpiry({ createdAt: 0, expiresAt: 2 * h }, 120, 0)).toBe(4 * h);
    expect(extendedExpiry({ createdAt: 0, expiresAt: 7.5 * h }, 120, 0)).toBe(8 * h); // 8 h à frente
    expect(extendedExpiry({ createdAt: 0, expiresAt: 8 * h }, 60, 0)).toBeNull();
    expect(extendedExpiry({ createdAt: 0, expiresAt: 23.5 * h }, 120, 20 * h)).toBe(24 * h); // 24 h no total
    expect(extendedExpiry({ createdAt: 0, expiresAt: 24 * h }, 30, 23 * h)).toBeNull();
  });

  it("nome do servidor do Discord vai para a sala, limpo", async () => {
    const res = await create({ creator: { discordId: "778", name: "Zé" }, discord: { guildId: "1", guildName: " Servidor\u200b dos\n  Amigos " } });
    expect(res.data.room.guildName).toBe("Servidor dos Amigos");
    expect((await call<TempRoomInfo>("GET", `/api/rooms/${res.data.room.code}`)).data.guildName).toBe("Servidor dos Amigos");
    expect((await create({ creator: { discordId: "779", name: "Zé" } })).data.room.guildName).toBeNull();
  });

  it("mesma vaga = mesma identidade (recarregar não deixa fantasma); vagas diferentes não colidem", async () => {
    const seat = "vaga-do-navegador-0123456789";
    const a = await join2(created.room.code, "Ana", { seat });
    const b = await join2(created.room.code, "Ana de novo", { seat });
    const c = await join2(created.room.code, "Beto", { seat: "outra-vaga-0123456789abcdef" });
    expect(a.status).toBe(200);
    expect(b.data.me.identity).toBe(a.data.me.identity);
    expect(c.data.me.identity).not.toBe(a.data.me.identity);
    expect(a.data.me.identity).toMatch(/^convidado-[a-f0-9]{16}$/);
    // a mesma vaga em outra sala dá outra identidade (não dá para seguir alguém entre salas)
    const other = await create({ creator: { discordId: "777", name: "Zé" } });
    expect((await join2(other.data.room.code, "Ana", { seat })).data.me.identity).not.toBe(a.data.me.identity);
    // vaga com caracteres estranhos é recusada
    expect((await join2(created.room.code, "Ana", { seat: "../../x" })).status).toBe(400);
  });

  it("quem foi tirado não entra de novo pela mesma vaga", async () => {
    const seat = "vaga-de-quem-sai-0123456789";
    const first = await join2(created.room.code, "Caio", { seat });
    const room = `aurora-sala-${created.room.code}`;
    media.rooms.set(room, [{ identity: first.data.me.identity, name: "Caio" }]);
    expect((await call("POST", `/api/rooms/${created.room.code}/participants/${first.data.me.identity}/remove`, { host: created.hostKey })).status).toBe(204);
    const again = await join2(created.room.code, "Caio", { seat });
    expect(again.status).toBe(403);
    expect((again.data as unknown as { error: { code: string } }).error.code).toBe("removed_from_room");
  });

  it("link de anfitrião de novo: só o bot, só para quem criou, e abre como anfitrião", async () => {
    const path = `/api/rooms/${created.room.code}/host-link`;
    expect((await call("POST", path, { body: { discordId: "700" } })).status).toBe(401);
    expect((await call("POST", path, { bot: BOT_KEY, body: { discordId: "222" } })).status).toBe(403);
    const res = await call<{ hostUrl: string }>("POST", path, { bot: BOT_KEY, body: { discordId: "700" } });
    expect(res.status).toBe(200);
    expect(res.data.hostUrl).toBe(created.hostUrl);
    const key = res.data.hostUrl.split("#anfitriao=")[1]!;
    expect((await join(created.room.code, "Murilo", key)).data.me.host).toBe(true);
  });

  it("sala de mídia recriada depois do fim é fechada na varredura", async () => {
    expect((await call("POST", `/api/rooms/${created.room.code}/end`, { host: created.hostKey })).status).toBe(200);
    const room = `aurora-sala-${created.room.code}`;
    media.rooms.set(room, [{ identity: "convidado-00000000000000ff", name: "Fantasma" }]); // reconectou com credencial antiga
    media.rooms.set("canal-de-voz-qualquer", [{ identity: "u1", name: "Outro" }]); // salas de voz normais não são tocadas
    await sweep();
    expect(media.rooms.has(room)).toBe(false);
    expect(media.rooms.has("canal-de-voz-qualquer")).toBe(true);
    media.rooms.delete("canal-de-voz-qualquer");
  });

  it("anfitrião encerra: todos saem, ninguém mais entra, o bot vê 'encerrada'", async () => {
    occupy(created.room.code, 3);
    const res = await call<TempRoomInfo>("POST", `/api/rooms/${created.room.code}/end`, { host: created.hostKey });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ endedAt: clock, endReason: "host", participants: [] });
    expect(media.closed).toContain(`aurora-sala-${created.room.code}`);
    expect((await join(created.room.code, "Ivo")).status).toBe(410);
    expect((await join(created.room.code, "Eva", created.hostKey)).status).toBe(410);
    expect((await call<TempRoomInfo>("GET", `/api/rooms/${created.room.code}`, { bot: BOT_KEY })).data.endReason).toBe("host");
    // encerrar de novo não muda o motivo nem fecha a mídia outra vez
    const closes = media.closed.length;
    await call("DELETE", `/api/rooms/${created.room.code}`, { bot: BOT_KEY });
    expect(media.closed.length).toBe(closes);
    expect((await call<TempRoomInfo>("GET", `/api/rooms/${created.room.code}`)).data.endReason).toBe("host");
  });
});

describe("salas temporárias: fim automático", () => {
  it("acaba no prazo, ou depois de 10 min vazia; com gente dentro continua; LiveKit fora do ar não encerra", async () => {
    const start = clock;
    const timed = (await create({ creator: { discordId: "800", name: "Jo" }, durationMinutes: 15 })).data.room;
    const busy = (await create({ creator: { discordId: "801", name: "Ka" }, durationMinutes: 480 })).data.room;
    const empty = (await create({ creator: { discordId: "802", name: "Lu" }, durationMinutes: 480 })).data.room;
    occupy(busy.code, 2);
    occupy(timed.code, 1); // com gente: só o prazo encerra

    clock = start + 9 * 60_000;
    await sweep();
    expect(store.getTempRoom(empty.code)?.endedAt).toBeNull(); // 9 min vazia: ainda não

    media.down = true;
    clock = start + 11 * 60_000;
    await sweep();
    expect(store.getTempRoom(empty.code)?.endedAt).toBeNull(); // sem resposta do LiveKit: não dá para afirmar
    media.down = false;
    await sweep();
    expect(store.getTempRoom(empty.code)).toMatchObject({ endReason: "empty" });
    expect(store.getTempRoom(busy.code)?.endedAt).toBeNull();

    clock = start + 15 * 60_000;
    await sweep();
    expect(store.getTempRoom(timed.code)).toMatchObject({ endReason: "expired", endedAt: clock });
    expect(media.closed).toContain(`aurora-sala-${timed.code}`);

    // quem estava cheio esvazia: conta 10 min a partir da última vez com gente
    media.rooms.delete(`aurora-sala-${busy.code}`);
    clock = start + 24 * 60_000;
    await sweep();
    expect(store.getTempRoom(busy.code)?.endedAt).toBeNull();
    clock = start + 25 * 60_000;
    await sweep();
    expect(store.getTempRoom(busy.code)?.endReason).toBe("empty");

    // 24 h depois de encerrada, some do banco (sem rastro)
    clock = start + 25 * 60_000 + 24 * 3_600_000 + 1;
    await sweep();
    expect(store.getTempRoom(busy.code)).toBeUndefined();
    expect((await call("GET", `/api/rooms/${busy.code}`)).status).toBe(404);
  });
});

describe("salas temporárias: propriedade", () => {
  it("entrar dá certo se e só se a sala existe, está aberta, não está trancada (ou é o anfitrião) e há lugar", async () => {
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    type Model = { code: string; hostKey: string; ended: boolean; locked: boolean; people: number };
    const rooms: Model[] = [];
    for (let step = 0; step < 150; step++) {
      const op = rand(7);
      const room = rooms.length ? rooms[rand(rooms.length)]! : undefined;
      if (op === 0 || !room) {
        const res = await create({ creator: { discordId: String(9000 + step), name: `P${step}` } });
        expect(res.status).toBe(201);
        rooms.push({ code: res.data.room.code, hostKey: res.data.hostKey, ended: false, locked: false, people: 0 });
      } else if (op === 1) {
        const locked = rand(2) === 0;
        const res = await call("PUT", `/api/rooms/${room.code}/lock`, { host: room.hostKey, body: { locked } });
        expect(res.status).toBe(room.ended ? 410 : 200);
        if (!room.ended) room.locked = locked;
      } else if (op === 2) {
        await call("POST", `/api/rooms/${room.code}/end`, { host: room.hostKey });
        room.ended = true;
        room.people = 0;
      } else if (op === 3) {
        room.people = room.ended ? 0 : rand(2) ? LIMITS.tempRoomParticipantsMax : rand(5);
        occupy(room.code, room.people);
      } else {
        const asHost = rand(3) === 0;
        const wrongKey = !asHost && rand(4) === 0;
        const code = rand(10) === 0 ? "B".repeat(22) : room.code;
        const res = await join(code, rand(8) === 0 ? " " : `Pessoa ${step}`, asHost ? room.hostKey : wrongKey ? "x".repeat(32) : undefined);
        const blank = res.status === 400;
        const expectOk = code === room.code && !room.ended && !wrongKey && (!room.locked || asHost) && room.people < LIMITS.tempRoomParticipantsMax;
        if (blank) continue; // nome em branco: recusado antes de qualquer outra regra que não seja sala inexistente/encerrada
        expect(res.status === 200, `passo ${step}: status ${res.status}`).toBe(expectOk);
        if (res.status === 200) {
          const claims = decodeJwt((res.data as TempRoomJoinResponse).voice.token);
          expect(claims.video.room).toBe(`aurora-sala-${room.code}`); // nunca outra sala
          expect(JSON.parse(claims.metadata).host).toBe(asHost);
        }
      }
    }
  });
});

describe("salas temporárias: página", () => {
  it("/s/<código> entrega o HTML com CSP própria; /sala/* só arquivos da pasta", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join: joinPath } = await import("node:path");
    const dir = mkdtempSync(joinPath(tmpdir(), "aurora-sala-"));
    mkdirSync(joinPath(dir, "assets"));
    writeFileSync(joinPath(dir, "sala.html"), "<!doctype html><title>sala</title>");
    writeFileSync(joinPath(dir, "assets", "sala-abc.js"), "console.log(1)");
    writeFileSync(joinPath(dir, "assets", "gtcrn-abc.wasm"), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
    const other = new Store(":memory:");
    const page = await buildApp({ store: other, gateway: new Gateway(other), roomPageDir: dir, voice: { apiKey: "k", apiSecret: "s", url: "wss://voz.exemplo.dev" } });
    const html = await page.inject({ url: "/s/AbCdEfGhIjKlMnOpQrSt_-" });
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-type"]).toContain("text/html");
    expect(html.headers["cache-control"]).toBe("no-store");
    expect(html.headers["content-security-policy"]).toContain("connect-src 'self' wss://voz.exemplo.dev https://voz.exemplo.dev");
    expect(html.headers["permissions-policy"]).toContain("microphone=(self)");
    expect(html.headers["referrer-policy"]).toBe("no-referrer");
    // supressão de ruído: o filtro é WebAssembly (só compila WebAssembly; eval de JavaScript continua proibido)
    expect(html.headers["content-security-policy"]).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(html.headers["content-security-policy"]).not.toContain("'unsafe-eval'");
    const wasm = await page.inject({ url: "/sala/assets/gtcrn-abc.wasm" });
    expect(wasm.statusCode).toBe(200);
    expect(wasm.headers["content-type"]).toBe("application/wasm");
    expect(wasm.rawPayload.length).toBe(8);
    const asset = await page.inject({ url: "/sala/assets/sala-abc.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["cache-control"]).toContain("immutable");
    expect((await page.inject({ url: "/sala/../package.json" })).statusCode).toBe(404);
    expect((await page.inject({ url: "/sala/%2e%2e/%2e%2e/x" })).statusCode).toBe(404);
    expect((await page.inject({ url: "/sala/nada.js" })).statusCode).toBe(404);
    await page.close();
    other.close();
  });
});
