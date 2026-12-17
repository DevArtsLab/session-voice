import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "session-voice-web",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-10-07",
    compatibilityFlags: ["nodejs_compat"],
    assets: { notFoundHandling: "none" },
    observability: { enabled: true },
    env: {
      ASSETS: bindings.assets(),
      // Origin for the FastAPI backend (app.py). Dev default; set the real
      // VM/container URL at deploy time via `cf workers deploy --var` or
      // the dashboard. Consumed by app/api/[...path]/route.ts.
      API_ORIGIN: bindings.text(
        process.env.SESSION_VOICE_API_ORIGIN ?? "http://localhost:8000",
      ),
    },
  }),
});
