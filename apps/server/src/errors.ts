/** Erro com status HTTP e mensagem para o usuário (pt-BR). O tratador do Fastify devolve `{ error: { code, message } }`. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
