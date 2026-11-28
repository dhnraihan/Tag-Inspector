module.exports = {
  ignoreFiles: [
    "package.json",
    "package-lock.json",
    "web-ext-config.cjs",
    "eslint.config.mjs",
    ".prettierrc.json",
    ".prettierignore",
    "test/**",
    "docs/**",
    "README.md",
    "PRIVACY.md",
    "AMO-notes.md",
    "MANUAL_TEST.md",
    "DECISIONS.md",
    "CHANGELOG.md"
  ],
  build: {
    overwriteDest: true
  }
};
