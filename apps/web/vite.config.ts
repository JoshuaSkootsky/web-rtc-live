import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const SFU = process.env.SFU_URL ?? "http://localhost:3001";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      "/ws": { target: SFU.replace(/^http/, "ws"), ws: true },
      "/api": SFU,
      "/healthz": SFU,
    },
  },
});
