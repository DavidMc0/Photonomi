# Photonomi on Antnet

Photonomi is also published as a demo site on [Antnet](https://antnet.autonomirror.com/), loaded from the Autonomi network instead of GitHub Pages. The app code stays in this repo; the Antnet repo's `sites/photonomi/` wraps this build, adds Antnet's shared pieces (receipt, Start link), packs the archive and records the upload.

## What this repo provides

```sh
npm run build:antnet     # type-check and build to dist-antnet/, base path "/"
npm run preview:antnet   # serve dist-antnet/ with the policy below enforced, to catch violations
```

- **`dist-antnet/`** is the site: `index.html` (builder), `a/index.html` (viewer), `test/index.html` (developer test) and `assets/`. The loader serves `/a/` and `/test/` as directory indexes, so the site doesn't need `"spa"`.
- **[`csp.txt`](csp.txt)** is the whole content security policy the site needs, on one line, for the wrapper to declare in `.autonomi-site.json`. Beyond Antnet's default it allows:
  - `blob:` images: thumbnails and previews are decrypted in the page and shown from blob URLs;
  - `'wasm-unsafe-eval'` and `connect-src https: wss:`: the Autonomi browser client, as in Antnet's Cinema and Download Button.

There are no inline scripts or styles; keep it that way (the light/dark script is `public/theme-init.js` for this reason).

## Differences from the GitHub Pages version

- Each host is its own browser origin, so the list of albums made in this browser and the light/dark choice are kept separately.
- Album links are interchangeable: the part after `#` is the same on both hosts.
- Uploading and paying through MetaMask under Antnet's service worker is not yet tested.
