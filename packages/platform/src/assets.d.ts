// Endereços de arquivos que o Vite copia para o build (`?url`). Os apps usam os tipos do próprio Vite.
declare module "*?url" {
  const url: string;
  export default url;
}
