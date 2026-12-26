import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
const entry = (name: string) => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  clearScreen: false,
  server: { watch: { ignored: ["**/src-tauri/**"] } },
  build: {
    rollupOptions: {
      input: {
        main: entry("./index.html"),
        widget: entry("./widget.html"),
        quick: entry("./quick-add.html"),
      },
    },
  },
});
