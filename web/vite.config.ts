import path from "node:path";
import { defineConfig } from "vite";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "./") },
  },
  plugins: [
    vinext(),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 800,
  },
  server: {
    proxy: {
      "/api": process.env.SESSION_VOICE_API_ORIGIN ?? "http://localhost:8000",
    },
  },
});
