// Super PDF Viewer - background service worker.
//
// Strategy: a declarativeNetRequest redirect takes the browser straight to our
// viewer page instead of Chrome's built-in PDF plugin. Doing it at the network
// layer means no extra history entry, so Back still works normally.

const VIEWER_PAGE = "viewer/viewer.html";
const RULE_IDS = [1, 2, 3];

const viewerBase = () => chrome.runtime.getURL(VIEWER_PAGE);
const toViewer = (url) => `${viewerBase()}#${url}`;

function fileAccessAllowed() {
  return new Promise((resolve) => {
    try {
      chrome.extension.isAllowedFileSchemeAccess((allowed) => resolve(!!allowed));
    } catch {
      resolve(false);
    }
  });
}

function buildRules() {
  const substitution = `${viewerBase()}#\\0`;
  const redirect = (substitution) => ({
    type: "redirect",
    redirect: { regexSubstitution: substitution },
  });

  const rules = [
    {
      // Any http(s) URL whose path ends in .pdf
      id: 1,
      priority: 2,
      action: redirect(substitution),
      condition: {
        regexFilter: "^https?://[^?#]+\\.pdf([?#].*)?$",
        resourceTypes: ["main_frame"],
      },
    },
    {
      // PDFs served without a .pdf extension, caught by response type.
      id: 2,
      priority: 1,
      action: redirect(substitution),
      condition: {
        regexFilter: "^.*$",
        resourceTypes: ["main_frame"],
        responseHeaders: [
          {
            header: "content-type",
            values: ["application/pdf*", "application/x-pdf*"],
          },
        ],
      },
    },
  ];

  rules.push({
    // Local files opened from Explorer / the file picker. This only matches
    // when the user has enabled "Allow access to file URLs" for the extension.
    id: 3,
    priority: 2,
    action: redirect(substitution),
    condition: {
      regexFilter: "^file:///.*\\.pdf([?#].*)?$",
      resourceTypes: ["main_frame"],
    },
  });

  return rules;
}

async function installRules() {
  const { intercept = true } = await chrome.storage.sync.get("intercept");
  const rules = intercept ? buildRules() : [];
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: RULE_IDS,
      addRules: rules,
    });
  } catch (error) {
    console.error("Could not install PDF redirect rules", error);
  }
}

// Fallback for local files when the network-layer rule does not apply.
// Chrome's file:// requests can be intercepted here, and a one-shot skip keeps
// the Back button from bouncing the user into the viewer again.
const skipOnce = new Map();

chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  if (details.frameId !== 0) return;
  if (!/^file:\/\//i.test(details.url)) return;
  if (!/\.pdf([?#]|$)/i.test(details.url)) return;

  if (skipOnce.get(details.tabId) === details.url) {
    skipOnce.delete(details.tabId);
    return;
  }
  if (!(await fileAccessAllowed())) return;

  skipOnce.set(details.tabId, details.url);
  try {
    await chrome.tabs.update(details.tabId, { url: toViewer(details.url) });
  } catch (error) {
    console.warn("Could not redirect local PDF", error);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => skipOnce.delete(tabId));

// Right-click a .pdf link -> open it in the reader.
function installContextMenus() {
  chrome.contextMenus.removeAll(() => {
    try {
      chrome.contextMenus.create({
        id: "spv-open-link",
        title: "Open link in Super PDF Viewer",
        contexts: ["link"],
        targetUrlPatterns: ["*://*/*.pdf*", "file:///*.pdf*"],
      });
    } catch (error) {
      // targetUrlPatterns can reject unusual patterns on some Chrome builds.
      chrome.contextMenus.create({
        id: "spv-open-link",
        title: "Open link in Super PDF Viewer",
        contexts: ["link"],
      });
    }
  });
}

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== "spv-open-link" || !info.linkUrl) return;
  chrome.tabs.create({ url: toViewer(info.linkUrl) });
});

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: viewerBase() });
});

chrome.runtime.onInstalled.addListener(() => {
  installRules();
  installContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  installRules();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && "intercept" in changes) installRules();
});

installRules();
