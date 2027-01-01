// The backend lint command only targets TypeScript. This preview is plain JS.
import js from "@eslint/js";
import globals from "globals";

export default [
  js.configs.recommended,
  { files: ["booknow/*.js"], languageOptions: { globals: globals.browser } },
  { files: ["booknow/*.mjs"], languageOptions: { globals: globals.node } },
  // Playwright runs the layout assertion inside the browser.
  {
    files: ["booknow/browser-qa.mjs"],
    languageOptions: { globals: { document: "readonly" } },
  },
];
