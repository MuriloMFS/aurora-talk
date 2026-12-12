import { describe, expect, it } from "vitest";
import { parseChatPayload } from "./camera";

const bytes = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

describe("chat da sala: o que chega de outra pessoa", () => {
  it("aceita só {id, text} com texto de verdade, aparado e limitado", () => {
    expect(parseChatPayload(bytes({ id: "1", text: "  oi  " }), 100)).toEqual({ id: "1", text: "oi" });
    expect(parseChatPayload(bytes({ id: "1", text: "a".repeat(50) }), 10)?.text).toHaveLength(10);
    expect(parseChatPayload(bytes({ id: "1", text: "linha 1\nlinha 2\u0007" }), 100)?.text).toBe("linha 1\nlinha 2");
  });

  it("descarta lixo sem quebrar", () => {
    expect(parseChatPayload(bytes("não é json"), 100)).toBeNull();
    expect(parseChatPayload(bytes({ id: "1" }), 100)).toBeNull();
    expect(parseChatPayload(bytes({ id: 1, text: "x" }), 100)).toBeNull();
    expect(parseChatPayload(bytes({ id: "x".repeat(41), text: "x" }), 100)).toBeNull();
    expect(parseChatPayload(bytes({ id: "1", text: "   \u0000 " }), 100)).toBeNull();
    expect(parseChatPayload(new Uint8Array([0xff, 0xfe, 0x00]), 100)).toBeNull();
  });
});
