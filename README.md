# Photonomi

Private photo albums on the [Autonomi](https://autonomi.com) network. Drop in your photos, pay once from your own wallet, and share a link. The album is encrypted before it leaves your browser, and anyone with the link can open it in a normal browser, for free, with nothing to install.

Built for the [Autonomi Build Jam](https://developers.autonomi.com/build-jam) (4–9 December 2026), Remaster path: a pay-once, private-by-default alternative to monthly gallery and photo-cloud subscriptions.

**Try it:**
- [Open the demo album](https://davidmc0.github.io/Photonomi/a/#AQt5eFv46MXDWiYqB5A4YVruI3aaIqOmXga3m8avfAg.FIMIDMLqTnzJ_amErCT2q4mvZFcxnQK1D-ECB2HPVnk) (174 MB, stored on Autonomi): opens in about 7–11 s on desktop and mobile.
- [Make your own album](https://davidmc0.github.io/Photonomi/) (needs a wallet with ANT on Arbitrum One).

> **Status: working prototype.** The builder and viewer work end to end on the live Autonomi network, on desktop and mobile browsers. Still to come: HEIC photos, and a way to decrypt an album outside the browser.

## What it does

**Builder** ([`/`](https://davidmc0.github.io/Photonomi/))
- Add JPEG or PNG photos. They're sorted by the date they were taken (or the file's date if a photo has none).
- Makes a 400 px thumbnail and a 2048 px preview of each photo in the browser. You choose, per photo, whether to include the full-quality original as well.
- Removes location (GPS) data before upload, and flags photos that had it. Optional album title and "Photos by" credit.
- Shows the storage price, then you pay once, in ANT on Arbitrum One, from a browser wallet such as MetaMask.
- Gives you the share link and a recovery file (link, address and key as JSON). It also remembers the albums you've made in this browser.
- If an upload fails partway, **Resume** carries on without paying again (as long as the tab stays open).

**Family account** (optional, not yet tried with a live gateway)
- Someone who runs a Family Gateway can pay for a family member's albums, within an allowance. Opening Photonomi from the gateway's page connects this browser; the line at the top then shows what's left.
- The price screen offers **Family account**, priced in pounds, beside **Own wallet**. Without a connection, nothing changes.
- Large albums are paid for in groups of up to 64 chunks, and each group is priced only once the last is paid. You agree an estimate and a limit, and Photonomi asks again before going over it.
- Albums started while connected always use single payments, because the gateway can't make Merkle ones. Paying for a large one from your own wallet instead can mean several wallet payments rather than one.
- The connection is kept in this browser's storage. Anything else served from the same web origin could read it.

**Viewer** (`/a/#<address>.<key>`)
- Thumbnail grid, then tap for a full-screen preview with swipe, pinch, double-tap and wheel zoom.
- Download the original of any photo the uploader included, or the whole album as one zip (originals where included, otherwise previews). On desktop Chrome and Edge the zip streams straight to disk; other browsers build it in memory first.
- Shows the title, credit, dates, and a timing line for each step of the load.
- Light and dark modes on every page, following the device until you choose.
- Needs no wallet, no account and no download.

## How it works

- **One encrypted file per album.** The builder makes a random 256-bit key and encrypts the album's index, thumbnails, previews and originals, each as its own AES-256-GCM segment. It stores the result as one upload on Autonomi, so one album needs one payment. Storage nodes only ever see ciphertext.
- **The key stays in the link.** The share link is `/a/#<address>.<key>`. Everything after `#` stays in the browser and is never sent to any server. There is no Photonomi server at all: the pages are static files on GitHub Pages, and the browser talks to Autonomi nodes directly over WebRTC.
- **Fast first view.** The index and thumbnails sit at the start of the file, so the viewer's first range read usually returns the whole grid. Previews and originals are fetched by range when they're opened.
- **Anyone with the link can see the album.** Treat the link like a key: whoever has it can open the album, and it can't be revoked.

The file layout and link format are documented in [`src/lib/album.ts`](src/lib/album.ts). Measurements from the live network (connect times, range reads vs whole downloads, how storage is priced) are in [FINDINGS.md](FINDINGS.md).

The Family Gateway's requests and replies are in [`src/lib/family-gateway/protocol.ts`](src/lib/family-gateway/protocol.ts), and the rules that stop a payment being made twice are in [`payment.ts`](src/lib/family-gateway/payment.ts) beside it.

## Pages

| Path | What it is |
| --- | --- |
| `/` | Album builder |
| `/a/#<address>.<key>` | Album viewer (open `/a/` with no link to test the connection) |
| `/test/` | Developer test: upload one photo privately, read it back whole and by range, and record timings |

## Develop

Needs Node 22 or later.

```sh
npm ci
npm run dev     # local dev server
npm test        # unit tests (Vitest)
npm run build   # type-check and build to dist/
```

The Family account tests use an in-memory gateway, [`tests/support/mock-gateway.ts`](tests/support/mock-gateway.ts), so they never spend anything.

Pushes to `main` deploy to GitHub Pages ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)).

Photonomi is also built as a demo site for [Antnet](https://antnet.autonomirror.com/), which loads it from the Autonomi network itself: `npm run build:antnet`. See [antnet/README.md](antnet/README.md).

Uploading needs a browser wallet with ANT and a little ETH on Arbitrum One. Viewing needs neither.

Built on [`@withautonomi/ant-browser-sdk`](https://github.com/WithAutonomi/ant-browser-sdk) 0.2.0, which connects the browser straight to Autonomi nodes over WebRTC.

## Licence

Dual-licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
