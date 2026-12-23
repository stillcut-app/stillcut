# Capture a website with Stillcut

The included Chrome and Edge extension captures the website in the tab you choose. It can save a PNG locally or open the image in the editor on a Stillcut server you trust. It uses no remote page-rendering service.

## Install

1. Extract the extension ZIP, or use the repository’s `extension` directory directly. Keep the unpacked folder in place.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge. Enable developer mode, choose **Load unpacked**, then select the folder containing `manifest.json`.
3. Pin **Stillcut • Web capture** in the toolbar. Turn the extension off or remove it from the extensions page when you no longer want it installed.

This is a self-hosted, unpacked build for current desktop Chromium browsers. Managed browsers may restrict it.

## Capture and edit

Open a regular website and click Stillcut in the toolbar. Choose **Full page** for the document or **Viewport** for the visible part. Pick the current window size, phone, tablet, desktop or a custom CSS viewport. For **Light** or **Dark**, the page must respond to the browser’s color-scheme preference. A website’s own saved theme can take precedence. Choose **Capture tab**.

Stillcut briefly renders the page at the selected size. The extension resets its overrides, detaches and restores the original document’s scroll position after capture. Keep the same page open during the operation. Review the image before sharing. Check for private details, including parts of a long page that were previously out of sight.

- **Save PNG** writes the preview to a local download. It works without a Stillcut server.
- **Open in editor** needs the origin of a Stillcut server you trust. Enter its HTTPS address, or use `http://127.0.0.1:4123` for the default local setup. Confirm the browser’s temporary site permission. The image goes to the editor in a new tab, with no automatic upload. Use Stillcut’s sharing controls when ready.

A breakpoint renders your current page at a CSS size. The extension keeps the existing browser user agent, session and input devices. It does not navigate the selected tab or reload it. Like resizing a browser manually, a layout change may trigger the site’s own scripts or resource loads. Lazy content may need to load before capture. Scroll through a long page first if images are missing. Infinite feeds and scrollable subpanels are captured as the browser currently lays them out.

## What the permissions do

- [Active tab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) and [scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) let Stillcut access the selected document while capturing it, wait for layout and restore scroll. There are no persistent content scripts.
- [Debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger) is a broad permission. Chrome [requires it at installation](https://developer.chrome.com/docs/extensions/reference/api/permissions) for its DevTools protocol. Install the extension only if you trust its code. The worker attaches to the selected HTTP(S) tab for one capture and uses only page screenshot, layout metrics and rendering emulation commands. Chrome may show a debugging notice and temporarily reduce the page height. The notice can remain visible after the extension detaches. Stillcut does not inspect network traffic, cookies, keystrokes or storage.
- The package has no mandatory website host grants. **Open in editor** requests access to the chosen server host only. Chrome’s host match patterns can include other ports on that host. The extension additionally checks the full URL including the port, path and random one-use fragment before passing the PNG. The worker releases the temporary grant after transfer or failure. An existing permission is preserved.

The extension stores the last server origin in popup local storage. Captured bytes stay in memory while the popup is open. The handoff sends a PNG Blob using a same-window, exact-origin message to the selected Stillcut page. Bytes never go in the address, query string or a request made by the extension. The selected server controls the receiving page, so check the address carefully. A compatible page acknowledges receipt with the same one-use token. A redirect or unexpected URL aborts the handoff. If import fails, save the PNG and import it in Stillcut.

## Limits and checks

The maximum capture area is 32 million pixels, with sides up to 16,384 pixels and PNG data up to 24 MiB. Custom viewports accept widths of 320–2560 and heights of 240–2160 CSS pixels. Try viewport mode or a smaller breakpoint if a capture exceeds those bounds. The browser prevents capture of internal pages and some restricted sites. Close DevTools on the chosen tab before retrying an attachment failure.

From the project directory, run `node --test tests/extension.test.mjs` for manifest and validation checks. For an end-to-end browser check, install project dev dependencies and a full Playwright Chromium, ensure FFmpeg is on the path, then run `node tests/extension-browser.mjs`. Its temporary profile uses a synthetic loopback page and a test-only loopback host grant. It never uses your normal browsing session.


To test the handoff against the complete app, first build the Rust server and the production website. Run `node tests/extension-browser.mjs --production` with the server executable in the location expected by `tests/instance.mjs`, or point `STILLCUT_BIN` at that executable. The check starts a separate loopback instance with temporary data, verifies the capture appears in the actual editor, checks that import never publishes it and closes the instance.
