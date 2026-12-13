import { describe, expect, it } from "vitest";
import { audioHint, browserAudioHint, loadScreenShareOptions, screenShareErrorMessage } from "./ScreenShareDialog";
import { noiseHint } from "./settings/VoiceSection";

describe("som na transmissão de tela", () => {
  it("app instalado: promete sem eco só quando a captura é nativa", () => {
    expect(audioHint(true, "native", false)).toContain("ficam de fora, sem eco");
  });
  it("navegador sem exclusão do próprio áudio: avisa do eco", () => {
    expect(audioHint(true, "picker", false)).toContain("ouve o próprio eco");
    expect(audioHint(true, "picker", true)).toContain("sem eco");
  });
  it("desligado: só a imagem", () => {
    expect(audioHint(false, "native", true)).toContain("Só a imagem");
  });
  it("sem armazenamento: padrão com som ligado", () => {
    expect(loadScreenShareOptions()).toEqual({ surface: "monitor", quality: "standard", systemAudio: true });
  });
  it("falha de áudio sugere desligar a chave de som", () => {
    const error = Object.assign(new Error("Could not start audio source"), { name: "NotReadableError" });
    expect(screenShareErrorMessage(error)).toContain("Transmitir o som do computador");
  });
});

describe("transmitir pelo navegador (sala temporária)", () => {
  it("explica o som conforme o navegador e o que vai ser mostrado", () => {
    expect(browserAudioHint(true, "browser", "chromium")).toContain("áudio da aba");
    expect(browserAudioHint(true, "window", "chromium")).toContain("não leva o som de uma janela");
    expect(browserAudioHint(true, "monitor", "chromium")).toContain("áudio do sistema");
    expect(browserAudioHint(true, "monitor", "firefox")).toContain("Firefox só transmite a imagem");
    expect(browserAudioHint(false, "browser", "chromium")).toContain("Só a imagem");
  });

  it("“uma aba” só vale no navegador; no app volta para a tela inteira", () => {
    const saved = JSON.stringify({ surface: "browser", quality: "smooth", systemAudio: false });
    globalThis.localStorage = { getItem: () => saved, setItem() {}, removeItem() {}, clear() {}, key: () => null, length: 1 } as Storage;
    expect(loadScreenShareOptions("browser").surface).toBe("browser");
    expect(loadScreenShareOptions("app")).toEqual({ surface: "monitor", quality: "smooth", systemAudio: false });
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("erros no navegador não falam do Windows", () => {
    const busy = Object.assign(new Error(""), { name: "NotReadableError" });
    expect(screenShareErrorMessage(busy, "browser")).toContain("navegador");
    expect(screenShareErrorMessage(busy, "app")).toContain("Windows");
  });
});

describe("supressão de ruído", () => {
  it("cada opção diz o que faz; no Linux avisa que a inteligente usa a padrão", () => {
    expect(noiseHint("ai", false)).toContain("teclado");
    expect(noiseHint("ai", true)).toContain("Linux");
    expect(noiseHint("standard", false)).toContain("ruído constante");
    expect(noiseHint("off", false)).toContain("barulho de fundo");
  });
});
