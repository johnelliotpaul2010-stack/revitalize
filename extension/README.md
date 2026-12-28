# Cobalt for Chrome

Gives Cobalt a real Chrome tab. It can open the site it's building, read the page, click and type through a feature, see JavaScript errors, then fix the code and check again.

## Install (once)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `extension` folder.
4. Pin Cobalt from the puzzle-piece menu so its button stays in the toolbar.

## Use

1. In your project folder run `cobalt web --no-open`.
2. Click the Cobalt button in Chrome's toolbar to open the side panel.
3. Paste the address Cobalt printed (`http://localhost:4100/?t=…`) and click **Connect**.

The side panel shows the normal Cobalt page, with a green **Chrome** badge at the top when the extension is connected. Ask for something like "start the dev server, open the site and check that signing up works", and Cobalt will use the tab.

Each `cobalt web` run makes a new secret address, so you paste it again after restarting Cobalt.

## Safety

- The panel has to stay open for Cobalt to use Chrome, so you can always see what it does.
- On your own local sites (localhost) it clicks and types freely. On any other site it asks before each click or bit of typing, and continuous mode can't leave localhost at all.
- It never types into password or payment fields, and it only opens http and https pages.
- Everything it reads from a page is passed to the model marked as data, not instructions, so a page can't take over the task.
- JavaScript errors are collected only on local sites.
- The extension only talks to Cobalt on your own computer, and needs the secret code to do even that.
