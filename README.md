# Photonomi

Private photo albums on the [Autonomi](https://autonomi.com) network. Drop in your photos, pay once from your own wallet, and share a link. The album is encrypted on Autonomi, and anyone with the link can open it in a normal browser, for free.

Built for the [Autonomi Build Jam](https://developers.autonomi.com/build-jam) (4–9 December 2026), Remaster path: a pay-once, private-by-default alternative to monthly gallery and photo-cloud subscriptions.

> **Status: work in progress.** The builder and viewer are being built during jam week. Today the repo has the project scaffold and a private round-trip test page.

## How it works

- Every photo is uploaded **privately**: it is self-encrypted in your browser, and its DataMap (the key to read it) never goes on the network.
- An album is the original photos, one thumbnail pack and a few preview packs, plus a private album index that holds every DataMap.
- The share link carries the album's key only in the URL fragment (after `#`), which browsers never send to a server. There is no Photonomi server at all: the pages are static files, and the browser talks to Autonomi nodes directly.
- Uploaders pay once, in ANT on Arbitrum One, from a browser wallet such as MetaMask. Viewers pay nothing and need no wallet.
- Location data (GPS) is removed from thumbnails and previews before upload.

## Pages

| Path | What it is |
| --- | --- |
| `/` | Album builder (in progress) |
| `/a/#<key>` | Album viewer (in progress) |
| `/test/` | Developer test: upload one photo privately, read it back whole and by range, and record timings |

## Develop

Needs Node 22 or later.

```sh
npm ci
npm run dev     # local dev server
npm test        # unit tests (Vitest)
npm run build   # type-check and build to dist/
```

Uploading needs a browser wallet with ANT and a little ETH on Arbitrum One. Reading needs neither.

Built on [`@withautonomi/ant-browser-sdk`](https://github.com/WithAutonomi/ant-browser-sdk), which connects the browser straight to Autonomi nodes over WebRTC.

## Licence

Dual-licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
