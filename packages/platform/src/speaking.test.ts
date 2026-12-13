import { describe, expect, it } from "vitest";
import { QUIET, SPEAKING_HOLD_MS, nextSpeaking, receiverLevel, sameSet } from "./speaking";

describe("quem está falando (no aparelho)", () => {
  it("acende na primeira leitura alta e apaga só depois da folga", () => {
    let state = nextSpeaking(QUIET, 0.1, 1000);
    expect(state.speaking).toBe(true);
    state = nextSpeaking(state, 0.001, 1000 + SPEAKING_HOLD_MS - 50);
    expect(state.speaking).toBe(true); // pausa entre sílabas não apaga
    state = nextSpeaking(state, 0.001, 1000 + SPEAKING_HOLD_MS + 10);
    expect(state.speaking).toBe(false);
  });

  it("ruído baixo não acende; voz que baixa um pouco mantém aceso", () => {
    expect(nextSpeaking(QUIET, 0.015, 0).speaking).toBe(false);
    const on = nextSpeaking(QUIET, 0.05, 0);
    expect(nextSpeaking(on, 0.015, 2000).speaking).toBe(true);
  });

  it("lê o nível do receptor e ignora pacote velho, nos dois relógios", () => {
    const at = (timestamp: number, audioLevel: number) => ({ getSynchronizationSources: () => [{ timestamp, audioLevel, source: 1, rtpTimestamp: 0 }] });
    const clock = { perf: 5000, epoch: 1_700_000_005_000 };
    expect(receiverLevel(at(4950, 0.3), clock)).toBe(0.3);
    expect(receiverLevel(at(4000, 0.3), clock)).toBe(0);
    expect(receiverLevel(at(1_700_000_004_900, 0.2), clock)).toBe(0.2);
    expect(receiverLevel(undefined, clock)).toBeNull();
    expect(receiverLevel({ getSynchronizationSources: () => [{ timestamp: 4990, source: 1, rtpTimestamp: 0 }] }, clock)).toBeNull();
  });

  it("compara conjuntos", () => {
    expect(sameSet(new Set(["a"]), new Set(["a"]))).toBe(true);
    expect(sameSet(new Set(["a"]), new Set(["b"]))).toBe(false);
  });
});
