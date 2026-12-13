import { describe, expect, it } from "vitest";
import type { CameraFeed, MediaChatMessage, MediaParticipant, ScreenShare } from "@aurora/platform";
import { fitGrid, livePin, roomMemory, appendChat, codeFromDeepLink, joinSound, codeFromPath, durationText, endedText, hostKeyFromHash, remainingText, stageLayout } from "./room-view";

const person = (identity: string, local = false): MediaParticipant => ({ identity, name: identity, local, host: false, microphone: true, camera: false, screen: false });
const feed = (identity: string, local = false) => ({ identity, local, attach: () => () => undefined }) as CameraFeed & ScreenShare;

describe("sala temporária: lógica da página", () => {
  it("lê o código do caminho e o segredo do anfitrião do fragmento", () => {
    expect(codeFromPath("/s/AbCdEfGhIjKlMnOpQrSt_-")).toBe("AbCdEfGhIjKlMnOpQrSt_-");
    expect(codeFromPath("/s/AbCdEfGhIjKlMnOpQrSt_-/")).toBe("AbCdEfGhIjKlMnOpQrSt_-");
    expect(codeFromPath("/s/curto")).toBeNull();
    expect(codeFromPath("/s/../../etc/passwd")).toBeNull();
    expect(hostKeyFromHash("#anfitriao=abcdefghijklmnopqrstuvwx")).toBe("abcdefghijklmnopqrstuvwx");
    expect(hostKeyFromHash("#outra=coisa")).toBeNull();
    expect(hostKeyFromHash("")).toBeNull();
    expect(codeFromDeepLink("aurora://s/AbCdEfGhIjKlMnOpQrSt_-")).toBe("AbCdEfGhIjKlMnOpQrSt_-");
    expect(codeFromDeepLink("aurora://s/AbCdEfGhIjKlMnOpQrSt_-/?x=1")).toBe("AbCdEfGhIjKlMnOpQrSt_-");
    expect(codeFromDeepLink("aurora://outra/AbCdEfGhIjKlMnOpQrSt_-")).toBeNull();
    expect(codeFromDeepLink("https://s/AbCdEfGhIjKlMnOpQrSt_-")).toBeNull();
  });

  it("tempo restante e duração em português", () => {
    const now = 1_000_000;
    expect(remainingText(now + 30_000, now)).toBe("termina em instantes");
    expect(remainingText(now + 4 * 60_000, now)).toBe("termina em 4 min");
    expect(remainingText(now + 65 * 60_000, now)).toBe("termina em 1 h 05 min");
    expect(remainingText(now + 120 * 60_000, now)).toBe("termina em 2 h");
    expect(durationText(72 * 60_000)).toBe("1 h 12 min");
    expect(durationText(10_000)).toBe("1 min");
  });

  it("todo motivo de saída diz o que houve e o que fazer", () => {
    for (const reason of ["left", "removed", "expired", "empty", "host", "bot", "lost", "room_closed", null] as const) {
      const { title, text } = endedText(reason);
      expect(title.length).toBeGreaterThan(0);
      expect(text.length).toBeGreaterThan(20);
    }
  });

  it("chat sem repetidas e com limite", () => {
    const msg = (id: string): MediaChatMessage => ({ id, identity: "a", name: "A", text: id, at: 0, local: false });
    const one = appendChat([], msg("1"));
    expect(appendChat(one, msg("1"))).toBe(one);
    let list: MediaChatMessage[] = [];
    for (let i = 0; i < 10; i++) list = appendChat(list, msg(String(i)), 5);
    expect(list.map((m) => m.id)).toEqual(["5", "6", "7", "8", "9"]);
  });

  it("palco: eu primeiro, câmera de cada um, tela de outra pessoa em destaque", () => {
    const layout = stageLayout([person("b"), person("eu", true), person("c")], [feed("c")], [feed("eu", true), feed("b")], new Set(["c"]));
    expect(layout.tiles.map((t) => t.participant.identity)).toEqual(["eu", "b", "c"]);
    expect(layout.tiles[2]).toMatchObject({ speaking: true });
    expect(layout.tiles[2]!.camera?.identity).toBe("c");
    expect(layout.focus?.identity).toBe("b");
    expect(layout.otherShares.map((s) => s.identity)).toEqual(["eu"]);
    expect(stageLayout([person("eu", true)], [], [feed("eu", true), feed("b")], new Set(), { kind: "share", identity: "eu" }).focus?.identity).toBe("eu"); // fixada
    expect(stageLayout([], [], [], new Set()).focus).toBeNull();
  });


  it("som de entrada: toca para mim ao entrar e para todos quando chega alguém; saída dos outros fica muda", () => {
    expect(joinSound(null, [person("eu", true), person("ana")])).toBe("self");
    expect(joinSound(null, [])).toBeNull();
    const here = new Set(["eu", "ana"]);
    expect(joinSound(here, [person("eu", true), person("ana"), person("beto")])).toBe("other");
    expect(joinSound(here, [person("eu", true)])).toBeNull();
    expect(joinSound(here, [person("eu", true), person("ana")])).toBeNull();
  });
});

describe("fitGrid", () => {
  it("3 pessoas numa área larga cabem sem passar da altura", () => {
    const fit = fitGrid(3, 1500, 760, 16, 16 / 9);
    const rows = Math.ceil(3 / fit.columns);
    expect(rows * fit.tileHeight + (rows - 1) * 16).toBeLessThanOrEqual(760);
    expect(fit.columns * fit.tileWidth + (fit.columns - 1) * 16).toBeLessThanOrEqual(1500);
    expect(fit.columns).toBe(2);
  });
  it("nunca estoura a área, de 1 a 25 pessoas, em várias telas", () => {
    for (const [w, h] of [[1900, 800], [1280, 600], [800, 900], [390, 640], [600, 300]] as const) {
      for (let n = 1; n <= 25; n++) {
        for (const aspect of [16 / 9, 3 / 4]) {
          const fit = fitGrid(n, w, h, 8, aspect);
          const rows = Math.ceil(n / fit.columns);
          expect(fit.columns * fit.tileWidth + (fit.columns - 1) * 8).toBeLessThanOrEqual(w);
          expect(rows * fit.tileHeight + (rows - 1) * 8).toBeLessThanOrEqual(h);
          expect(fit.tileWidth).toBeGreaterThan(0);
        }
      }
    }
  });
  it("1 pessoa ocupa o que der", () => {
    expect(fitGrid(1, 1600, 900, 16, 16 / 9)).toEqual({ columns: 1, tileWidth: 1600, tileHeight: 900 });
  });
});

describe("fixar", () => {
  const p = (identity: string, local = false) => ({ identity, name: identity, local, microphone: true, host: false }) as never;
  const share = (identity: string, local = false) => ({ identity, local }) as never;
  it("pessoa fixada vai para o destaque e a tela vira bloco", () => {
    const layout = stageLayout([p("eu", true), p("ana"), p("beto")], [], [share("beto")], new Set(), { kind: "person", identity: "ana" });
    expect(layout.focusTile?.participant.identity).toBe("ana");
    expect(layout.focus).toBeNull();
    expect(layout.otherShares).toHaveLength(1);
    expect(layout.tiles.map((t) => t.participant.identity)).toEqual(["eu", "beto"]);
  });
  it("fixação some quando a pessoa sai ou a tela para", () => {
    expect(livePin({ kind: "person", identity: "ana" }, [p("eu", true)], [])).toBeNull();
    expect(livePin({ kind: "share", identity: "ana" }, [p("ana")], [])).toBeNull();
    expect(livePin({ kind: "share", identity: "ana" }, [p("ana")], [share("ana")])).toEqual({ kind: "share", identity: "ana" });
  });
});

describe("roomMemory", () => {
  const fakeStorage = () => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    };
  };
  const seat = () => "vaga-nova-0123456789abcd";
  it("guarda a vaga e o segredo; volta igual sem o segredo no link", () => {
    const store = fakeStorage();
    const first = roomMemory(store, "SALA", 1000, seat, "segredo-do-anfitriao-123");
    const again = roomMemory(store, "SALA", 2000, () => "outra-vaga-0123456789abcd");
    expect(again.seat).toBe(first.seat);
    expect(again.hostKey).toBe("segredo-do-anfitriao-123");
  });
  it("apaga lembranças vencidas de outras salas e ignora lixo", () => {
    const store = fakeStorage();
    store.setItem("aurora.sala.memoria.VELHA", JSON.stringify({ seat: "x".repeat(20), until: 5 }));
    store.setItem("aurora.sala.memoria.SALA", "{lixo");
    const memory = roomMemory(store, "SALA", 1000, seat);
    expect(store.map.has("aurora.sala.memoria.VELHA")).toBe(false);
    expect(memory.seat).toBe(seat());
    expect(memory.hostKey).toBeUndefined();
  });
});
