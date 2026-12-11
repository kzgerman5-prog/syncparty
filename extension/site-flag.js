// Lets the Syncparty web app know the extension is installed (so it can hide "Get the extension").
document.documentElement.dataset.syncpartyExtension = chrome.runtime.getManifest().version;
