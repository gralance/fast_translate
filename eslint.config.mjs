import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import fs from "node:fs";

const bgFiles = [
  "extension/background.js",
  ...fs.readdirSync("extension/bg").map((f) => `extension/bg/${f}`),
];
const exportsOf = (file) => {
  const m = fs.readFileSync(file, "utf8").match(/\/\* exported ([^*]+)\*\//);
  return m ? m[1].split(",").map((n) => n.trim()) : [];
};
const bgGlobalsFor = (file) =>
  Object.fromEntries(
    bgFiles.filter((f) => f !== file).flatMap((f) => exportsOf(f).map((n) => [n, "writable"])),
  );

const shared = {
  FTUtil: "readonly",
  FT_DEFAULTS: "readonly",
  FTStore: "readonly",
  FTBackup: "readonly",
  FTEnrich: "readonly",
  FTPhon: "readonly",
  FTBi: "readonly",
  FTLang: "readonly",
  FTBiQueue: "readonly",
  FTTrace: "readonly",
  FTCardView: "readonly",
  FTCardState: "readonly",
  FTLimiter: "readonly",
  FTEngine: "readonly",
  FTOAI: "readonly",
  FTSettings: "readonly",
  FTZh: "readonly",
  FTSegment: "readonly",
  pdfjsLib: "readonly",
};

export default [
  js.configs.recommended,
  {
    rules: {
      "no-empty": ["error", { allowEmptyCatch: true }],
      "max-lines-per-function": [
        "error",
        { max: 50, skipBlankLines: true, skipComments: true, IIFEs: false },
      ],
      complexity: ["error", 15],
      "max-depth": ["error", 4],
      "max-lines": ["error", { max: 600, skipBlankLines: true }],
    },
  },
  { ignores: ["extension/lib/pdfjs/**", "extension/lib/vendor/**", "node_modules/**", "bench/**"] },
  {
    files: ["extension/**/*.js"],
    languageOptions: {
      ecmaVersion: 2025,
      sourceType: "script",
      globals: { ...globals.browser, ...globals.serviceworker, ...globals.webextensions, ...shared },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none", ignoreRestSiblings: true }],
    },
  },
  {
    files: ["tests/**/*.{js,mjs}", "eslint.config.mjs", "scripts/**/*.{js,mjs}"],
    languageOptions: { ecmaVersion: 2025, sourceType: "module", globals: { ...globals.node } },
    rules: { "no-undef": "error" },
  },
  { files: ["tests/**/*.test.js", "scripts/**/*.js"], languageOptions: { sourceType: "commonjs" } },
  ...bgFiles.map((file) => ({ files: [file], languageOptions: { globals: bgGlobalsFor(file) } })),
  { files: ["extension/pdfview.js"], languageOptions: { sourceType: "module" } },
  { files: ["tests/e2e/**/*.mjs"], languageOptions: { globals: { ...globals.browser, chrome: "readonly" } } },
  {
    files: ["tests/e2e/smoke.mjs"],
    languageOptions: {
      globals: {
        LOCAL_SERVER: "writable",
        resetTranslateCache: "readonly",
        FTTrace: "readonly",
        appV1: "readonly",
      },
    },
  },
  prettier,
];
