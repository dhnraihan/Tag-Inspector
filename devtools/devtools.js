/*
 * Tag Inspector — DevTools bootstrap.
 * Creates the "Tag Inspector" panel (Firefox: devtools.panels.create).
 */
"use strict";

browser.devtools.panels
  .create("Tag Inspector", "/icons/icon.svg", "devtools/panel.html")
  .then(function (panel) {
    // Panel visibility callbacks available if needed later.
    panel.onShown.addListener(function () {});
  })
  .catch(function (e) {
    console.error("Tag Inspector: panel creation failed", e);
  });
