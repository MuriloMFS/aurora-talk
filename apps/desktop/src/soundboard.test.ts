import { describe, expect, it } from "vitest";
import { MEDIA_SOUND_PATTERN } from "@aurora/platform";
import { SOUNDBOARD, SOUNDBOARD_IDS, hasRecipe, isSoundboardId, soundboardGate } from "./soundboard";

describe("mesa de sons", () => {
  it("cada som da lista tem receita, rótulo, emoji e identificador aceito pelo canal de dados", () => {
    expect(SOUNDBOARD.map((s) => s.id)).toEqual([...SOUNDBOARD_IDS]);
    for (const sound of SOUNDBOARD) {
      expect(hasRecipe(sound.id)).toBe(true);
      expect(MEDIA_SOUND_PATTERN.test(sound.id)).toBe(true);
      expect(sound.label.length).toBeGreaterThan(0);
      expect(sound.seconds).toBeLessThanOrEqual(3);
    }
  });
  it("só aceita sons conhecidos", () => {
    expect(isSoundboardId("pato")).toBe(true);
    expect(isSoundboardId("toString")).toBe(false);
    expect(isSoundboardId(undefined)).toBe(false);
  });
  it("segura sons seguidos da mesma pessoa, sem atrapalhar os outros", () => {
    const last = new Map<string, number>();
    expect(soundboardGate(last, "ana", 0)).toBe(true);
    expect(soundboardGate(last, "ana", 1000)).toBe(false);
    expect(soundboardGate(last, "beto", 1000)).toBe(true);
    expect(soundboardGate(last, "ana", 1600)).toBe(true);
  });
});
