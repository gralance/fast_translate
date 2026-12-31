// Static checks for the extension (would have caught the missing `audioCache` declaration).
import globals from "globals";
import fs from "node:fs";

// background 的模组（bg/*.js）经 importScripts 共用同一个全域：各档以 /* exported a, b */ 宣告对外名称
const bgGlobals = Object.fromEntries(fs.readdirSync("extension/bg").flatMap((f) => {
  const m = fs.readFileSync(`extension/bg/${f}`, "utf8").match(/\/\* exported ([^*]+)\*\//);
  return m ? m[1].split(",").map((n) => [n.trim(), "writable"]) : [];
}));

const shared = { FTUtil: "readonly", FT_DEFAULTS: "readonly", FTStore: "readonly", FTBackup: "readonly",
  FTEnrich: "readonly", FTPhon: "readonly", FTBi: "readonly", FTLang: "readonly", FTBiQueue: "readonly", FTTrace: "readonly", FTLimiter: "readonly", FTEngine: "readonly", FTOAI: "readonly", FTSettings: "readonly", FTZh: "readonly", FTSegment: "readonly", pdfjsLib: "readonly" };

export default [
  { ignores: ["extension/lib/pdfjs/**", "extension/lib/vendor/**", "node_modules/**", "bench/**"] },
  {
    files: ["extension/**/*.js"],
    languageOptions: {
      ecmaVersion: 2024, sourceType: "script",
      globals: { ...globals.browser, ...globals.serviceworker, ...globals.webextensions, ...shared },
    },
    rules: { "no-undef": "error", "no-unused-vars": ["error", { args: "none", caughtErrors: "none", ignoreRestSiblings: true }] },
  },
  {
    files: ["tests/**/*.{js,mjs}", "eslint.config.mjs", "scripts/**/*.{js,mjs}"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.node } },
    rules: { "no-undef": "error" },
  },
  { files: ["tests/**/*.test.js", "scripts/**/*.js"], languageOptions: { sourceType: "commonjs" } },
  { files: ["extension/background.js", "extension/bg/*.js"], languageOptions: { globals: bgGlobals } },
  { files: ["extension/pdfview.js"], languageOptions: { sourceType: "module" } },
  { files: ["tests/e2e/**/*.mjs"], languageOptions: { globals: { ...globals.browser, chrome: "readonly" } } },
];
