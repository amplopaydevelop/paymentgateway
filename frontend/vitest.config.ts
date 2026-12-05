import { defineConfig } from "vitest/config";

// Config própria de teste: ambiente jsdom para a tela de suporte.
// Não mexe no vite.config.ts (dev/build continuam como estão).
export default defineConfig({
    test: {
        environment: "jsdom",
    },
});
