import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const backend = { target: "https://127.0.0.1:3001", secure: false, changeOrigin: true };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": backend,
      "/audio": backend,
      "/health": backend,
    },
  },
});
