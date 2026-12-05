import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import importPlugin from "eslint-plugin-import";
import prettier from "eslint-config-prettier";

export default tseslint.config(
    {
        ignores: [
            "**/node_modules/**",
            "**/dist/**",
            "**/coverage/**",
            // frontend é lintado pelo oxlint do próprio workspace
            "frontend/**",
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        plugins: { import: importPlugin },
        files: ["**/*.{ts,tsx,mjs,js}"],
        languageOptions: {
            globals: { ...globals.node },
        },
        rules: {
            "no-console": "warn",
            "no-return-await": "error",
            complexity: ["warn", 10],
            "import/no-cycle": "error",
            "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
        },
    },
    {
        // exceção documentada em DECISOES.md (27): log de erro do error
        // handler fica só no servidor; boot log e scripts locais também.
        files: [
            "backend/src/index.ts",
            "backend/src/app.ts",
            "provider/src/index.ts",
            "webhook-receiver/src/index.ts",
            "backend/prisma/seed.ts",
            "backend/scripts/*.mjs",
        ],
        rules: {
            "no-console": ["warn", { allow: ["log", "error"] }],
        },
    },
    prettier
);
