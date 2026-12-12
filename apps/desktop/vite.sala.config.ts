import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Página da sala temporária (docs/16), servida pelo servidor do Aurora em /s/<código>
 * (o HTML) e /sala/* (o resto). Mesma interface do app, sem Tauri: PlatformPort = browser.
 *   pnpm --filter @aurora/desktop dev:sala    → http://localhost:1440/s/<código> (API em :3000)
 *   pnpm --filter @aurora/desktop build:sala  → dist-sala/
 */
const salaRoutes = (): Plugin => ({
  name: "aurora-sala-rotas",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/s\/[A-Za-z0-9_-]+\/?(\?.*)?$/.test(req.url)) req.url = "/sala.html";
      next();
    });
  },
});

export default defineConfig({
  plugins: [react(), salaRoutes()],
  base: "/sala/",
  publicDir: "sala-public",
  clearScreen: false,
  server: {
    port: 1440,
    strictPort: true,
    proxy: { "/api": "http://localhost:3000" },
  },
  optimizeDeps: { include: ["livekit-client"] },
  build: {
    outDir: "dist-sala",
    emptyOutDir: true,
    target: ["chrome105", "safari15", "firefox110"],
    rollupOptions: { input: "sala.html" },
  },
});
