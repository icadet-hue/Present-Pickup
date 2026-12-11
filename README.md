# Present Pickup

A browser-only 3D multiplayer cleanup game. It has no Node.js or server
dependencies.

## Run locally

Open `index.html` through VS Code's Live Server extension, or serve the
repository with any static web server.

Tabs on the same origin communicate through `BroadcastChannel`. Devices on
different computers communicate through PeerJS, loaded by the page.

## Publish with GitHub Pages

1. Initialize or push this folder to a GitHub repository.
2. In repository settings, enable Pages from the repository root.
3. Open the published Pages URL.
4. Use **Create Party**, share the six-character code, and use **Join Party**
   on another device.
