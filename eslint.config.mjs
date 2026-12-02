// Flat config (ESLint 9 / eslint-config-next 16 — `next lint` foi removido no
// Next 16; o script `lint` chama o eslint CLI direto). Migração 1:1 do antigo
// .eslintrc.json.
import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/** Interface pública de um módulo Clínica = `index` ou `server`. O resto é interno. */
const CLINICA_INTERNO = {
  regex: "^@/lib/clinica/[^/]+/(?!server$).+",
  message:
    "Importe só a interface pública do módulo: @/lib/clinica/<modulo> ou @/lib/clinica/<modulo>/server (ADR-0002).",
};

/** Relativo que sai do módulo para um vizinho (ex.: ../vendas/x, ../../pacotes). */
const CLINICA_VIZINHO_RELATIVO = {
  regex:
    "^(\\.\\./)+(modulos|permissoes|crm-gateway|catalogo|vendas|contratos|assinatura|pacotes|estoque)(/|$)",
  message:
    "Entre módulos Clínica, importe pelo alias público (@/lib/clinica/<modulo>), não por caminho relativo.",
};

export default defineConfig([
  // `.claude/worktrees/` são checkouts locais de outros agentes (com `.next/` e
  // `node_modules/` próprios) — nunca fonte deste repo; lintá-los explode o eslint
  // com dezenas de milhares de falsos positivos em JS gerado. (Na CI, checkout
  // limpo, o diretório nem existe.)
  globalIgnores([".next/", "node_modules/", "dist/", "supabase/", "next-env.d.ts", ".claude/worktrees/"]),
  nextPlugin.configs["core-web-vitals"],
  reactHooks.configs.flat.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": ["warn", { prefer: "type-imports" }],
      "no-console": ["warn", { allow: ["warn", "error", "info"] }],
      // react-hooks 7 introduziu esta regra como error; o padrão setState-em-
      // effect é pré-existente em 14 componentes — warn até o mutirão de refactor.
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  {
    // Script CLI do gov-loop (roda via tsx, fora do bundle) — require() ok.
    files: ["loop/**/*.ts"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  // ---- Fronteiras dos módulos Clínica (ADR-0002 A8, ADR-0005) ----
  // Fora de `lib/clinica/`, um módulo só é alcançado pela interface pública:
  // `@/lib/clinica/<mod>` (index) ou `@/lib/clinica/<mod>/server` (gate de
  // servidor). Nada de `domain/`, `infra/`, arquivo solto.
  {
    files: ["**/*.{ts,tsx,mts}"],
    ignores: ["lib/clinica/**", "tests/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [CLINICA_INTERNO] }] },
  },
  // Dentro de `lib/clinica/`: a mesma regra para o alias e, nos relativos,
  // nenhum caminho que salte para o módulo vizinho.
  {
    files: ["lib/clinica/**/*.{ts,tsx}"],
    ignores: ["lib/clinica/estoque/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [CLINICA_INTERNO, CLINICA_VIZINHO_RELATIVO] }],
    },
  },
  // Estoque é extraível (ADR-0005): não conhece vendas, contratos nem pacotes —
  // nem pela interface pública. Conversa com eles só por evento.
  {
    files: ["lib/clinica/estoque/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            CLINICA_INTERNO,
            CLINICA_VIZINHO_RELATIVO,
            {
              regex: "^@/lib/clinica/(vendas|contratos|assinatura|pacotes)(/|$)",
              message:
                "Estoque não importa vendas, contratos, assinatura nem pacotes (ADR-0005). Use evento no event_log.",
            },
          ],
        },
      ],
    },
  },
]);
