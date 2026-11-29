# MotionBridge

Use an iPhone to control Firefox with motion gestures.

## Start

1. Open the deployed phone controller: <https://motionbridge.steven-nyman.workers.dev/>.
2. In Firefox, open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and select `extension/manifest.json`.
3. Open the MotionBridge toolbar button and scan its QR code with the phone, or enter the room code.
4. Tap **Turn on motion controls**. On iOS, grant microphone access first, then tap **Step 2/2 · Request motion**. Microphone access can be declined; motion controls will still work.
5. Keep the phone page open while using it.

## Controls

- Briefly turn the phone right for the next control or left for the previous one. Return near level before repeating.
- Jab once to activate a control.
- Jab twice quickly to open the browser menu.
  - The browser menu can open an address or search, find text on the page, focus the first or last control, reload or bookmark the page, close or switch tabs, and open a new tab or regular/private window. When Find is active, turn right/left through matches and jab to select the highlighted result; opening the menu exits Find mode. If a link is highlighted, the menu can open it in a new tab.
- Flick sideways twice in the same direction to go back or forward.
- Hold the phone tilted forward/back to scroll. Return it near level to stop.
- With dictation enabled and a text field focused, hold the phone sideways to dictate; return it to portrait to stop.

Dictation runs in the phone's browser using its Web Speech API. MotionBridge sends recognized text to the computer, not microphone audio; the browser may send audio to a remote recognition service depending on its implementation and settings. See [MDN's Web Speech API guide](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API#on-device_speech_recognition).

Firefox may block the in-page menu on browser-owned pages; those pages use the standalone menu.

## Source layout and data flow

| Path | Responsibility |
| --- | --- |
| `website/index.html`, `style.css` | Phone controller interface and setup instructions. |
| `website/controller.js` | Permissions, motion/orientation readings, dictation, WebRTC connection, and messages to the extension. |
| `website/gesture-classifier.js`, `posture-classifier.js` | Recognize control gestures and dictation postures from sensor readings. |
| `website/qr-scanner.js`, `config.js` | QR scanning and relay configuration. |
| `extension/background.js` | Pairing, WebRTC, command routing, browser tab actions, and local study logging. |
| `extension/content.js` | Focus and select page controls, scrolling, and find-result display. |
| `extension/popup.html`, `popup.js`, `qr-code.js` | Toolbar popup for pairing the phone with the browser. |
| `extension/tutorial.html` | Gesture guide, shown on first install and available from the popup. |
| `extension/menu-overlay.js`, `menu.html` | Browser menu UI for ordinary pages and its standalone fallback. |
| `extension/newtab.html`, `newtab.js` | Extension's new-tab page, phone pairing status, gesture summary, and address/search form. |
| `extension/menu-icons.js` | Shared SVG icons for the browser menus. |
| `relay/src/index.js` | WebSocket room relay for pairing and WebRTC signaling. |
| `wrangler.toml` | Single Worker deployment config for the relay and phone-site assets. |
| `scripts/` | Local-only phone web server and gesture-capture replay utility. |

The phone and extension pair through the WebSocket relay. They establish a WebRTC data channel for gesture commands and recognized dictation text. The extension background handles browser actions directly and sends page-level commands to `content.js` or the menu UI. The relay forwards pairing and signaling messages; it does not receive page text or microphone audio from MotionBridge. Anyone who knows a room code can control the paired browser, so use this prototype only for non-sensitive testing.

The extension stores a bounded local event log for interaction analysis. See [third-party notices](website/THIRD_PARTY_NOTICES.md).

## Deployment

The phone controller and WebSocket room relay deploy together as one Cloudflare Worker. Connect this GitHub repository to **Workers Builds**, set the repository root as the project root, leave the build command empty, and use `npx wrangler deploy` as the deploy command. Select `main` as the production branch. The root `wrangler.toml` configures the Worker name, serves `website/` as static assets, and sends `/room/*` requests to the relay in `relay/src/index.js`. Pushes to `main` then deploy the site and relay together.

The public URL is <https://motionbridge.steven-nyman.workers.dev/>. The extension and phone page both connect to the relay at `wss://motionbridge.steven-nyman.workers.dev/room/<room-code>`.
