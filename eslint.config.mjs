import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "node_modules/**",
      "web-ext-artifacts/**",
      "coverage/**",
      // Local scratch scripts (never shipped; see .gitignore).
      "test/_debug.*"
    ]
  },
  js.configs.recommended,
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        TI: "writable",
        module: "readonly",
        importScripts: "readonly"
      }
    },
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-unused-vars": [
        "error",
        { "argsIgnorePattern": "^_", "caughtErrors": "none", "varsIgnorePattern": "^_" }
      ],
      "no-restricted-properties": [
        "error",
        {
          "property": "innerHTML",
          "message": "innerHTML is forbidden for AMO security. Use textContent and DOM APIs."
        },
        {
          "property": "outerHTML",
          "message": "outerHTML is forbidden for AMO security. Use DOM APIs."
        },
        {
          "property": "insertAdjacentHTML",
          "message": "insertAdjacentHTML is forbidden for AMO security. Use DOM APIs."
        }
      ],
      "no-restricted-syntax": [
        "error",
        {
          "selector": "CallExpression[callee.object.name='document'][callee.property.name=/^write(ln)?$/]",
          "message": "document.write / document.writeln are forbidden."
        }
      ]
    }
  },
  {
    files: [
      "popup/**/*.js",
      "options/**/*.js",
      "devtools/**/*.js",
      "lib/ui-common.js",
      "lib/json-tree.js",
      "eslint.config.mjs",
      "vitest.config.mjs",
      "test/**/*.js",
      "test/**/*.mjs"
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        ...globals.node,
        TI: "readonly"
      }
    }
  }
];
