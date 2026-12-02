import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Static single-page app. Base "./" so the build can be served from any
// static host / subpath (e.g. GitHub Pages) without rewrites.
export default defineConfig({
  plugins: [react()],
  base: "./",
  define: {
    // Some Solana deps read process.env at module load.
    "process.env": {},
  },
});
