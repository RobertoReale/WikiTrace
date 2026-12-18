const version = document.getElementById('version');
if (version) version.textContent = chrome.runtime.getManifest().version;
