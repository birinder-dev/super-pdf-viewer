const $ = (id) => document.getElementById(id);

const DEFAULTS = { intercept: true, theme: "system", defaultZoom: "fit-width" };

const settings = await chrome.storage.sync.get(DEFAULTS);

$("intercept").checked = settings.intercept;
$("theme").value = settings.theme;
$("defaultZoom").value = settings.defaultZoom;
$("version").textContent = "v" + chrome.runtime.getManifest().version;
$("extId").textContent = chrome.runtime.id;

$("intercept").addEventListener("change", (event) => {
  chrome.storage.sync.set({ intercept: event.target.checked });
});

$("theme").addEventListener("change", (event) => {
  chrome.storage.sync.set({ theme: event.target.value });
  applyTheme(event.target.value);
});

$("defaultZoom").addEventListener("change", (event) => {
  chrome.storage.sync.set({ defaultZoom: event.target.value });
});

function applyTheme(theme) {
  const dark =
    theme === "dark" ||
    (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
applyTheme(settings.theme);

$("openExtensions").addEventListener("click", () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});

chrome.extension.isAllowedFileSchemeAccess((allowed) => {
  const el = $("fileAccessState");
  el.textContent = allowed
    ? "Local file access is on. PDFs opened from Explorer will use the reader."
    : "Local file access is off. PDFs opened from Explorer stay in Chrome's viewer.";
  el.classList.toggle("ok", !!allowed);
  el.classList.toggle("bad", !allowed);
});
