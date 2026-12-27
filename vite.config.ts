import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Relative base: the site works under a GitHub Pages project subpath
  // (https://<user>.github.io/<repo>/) and on a custom domain alike.
  base: "./",
  plugins: [react(), tailwindcss()],
});
