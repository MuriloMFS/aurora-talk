export interface CameraDevice {
  deviceId: string;
  label: string;
}

/** Câmeras do aparelho (os nomes só aparecem depois que a pessoa deixou usar a câmera uma vez). */
export async function listCameras(): Promise<CameraDevice[]> {
  const devices = await globalThis.navigator?.mediaDevices?.enumerateDevices?.();
  return (devices ?? [])
    .filter((d) => d.kind === "videoinput" && d.deviceId)
    .map((d, index) => ({ deviceId: d.deviceId, label: d.label.trim() || `Câmera ${index + 1}` }));
}

export interface CameraPreview {
  attach(element: HTMLVideoElement): void;
  stop(): void;
}

/** Prévia da câmera na antessala, antes de entrar (pede permissão ao navegador). */
export async function startCameraPreview(deviceId?: string): Promise<CameraPreview> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  return {
    attach(element) {
      element.srcObject = stream;
      element.muted = true;
      void element.play().catch(() => undefined);
    },
    stop() {
      stream.getTracks().forEach((track) => track.stop());
    },
  };
}

/** Mensagem de chat que chegou de outra pessoa: só texto, aparado e limitado (pode vir qualquer coisa). */
export function parseChatPayload(payload: Uint8Array, max: number): { id: string; text: string } | null {
  try {
    const data = JSON.parse(new TextDecoder().decode(payload)) as { id?: unknown; text?: unknown };
    if (typeof data.text !== "string" || typeof data.id !== "string" || data.id.length > 40) return null;
    const text = data.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
    return text ? { id: data.id, text } : null;
  } catch {
    return null;
  }
}
