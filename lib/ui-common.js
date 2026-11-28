/*
 * Tag Inspector — shared UI helpers for popup / options / devtools pages.
 * (ES module — these pages may use <script type="module">.)
 */

let themeListenerAttached = false;

/** Apply theme from settings (system / light / dark). */
export async function initTheme() {
  const data = await browser.storage.local.get("settings");
  const theme = (data.settings && data.settings.theme) || "system";
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
  // Follow live settings changes. Attach once: options re-applies the theme
  // after every save, and adding a listener per call leaked them.
  if (themeListenerAttached) return;
  themeListenerAttached = true;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      const t = (changes.settings.newValue && changes.settings.newValue.theme) || "system";
      if (t === "system") document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", t);
    }
  });
}
