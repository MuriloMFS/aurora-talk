import { describe, expect, it } from "vitest";
import type { CameraFeed, MediaChatMessage, MediaParticipant, ScreenShare } from "@aurora/platform";
import { appendChat, codeFromDeepLink, joinSound, codeFromPath, durationText, endedText, gridColumns, hostKeyFromHash, remainingText, stageLayout } from "./room-view";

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
    expect(stageLayout([person("eu", true)], [], [feed("eu", true), feed("b")], new Set(), "eu").focus?.identity).toBe("eu"); // fixada
    expect(stageLayout([], [], [], new Set()).focus).toBeNull();
  });

  it("grade quase quadrada", () => {
    expect([1, 2, 4, 5, 9, 10, 25].map(gridColumns)).toEqual([1, 2, 2, 3, 3, 4, 5]);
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
