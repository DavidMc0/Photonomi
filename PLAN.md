# Photonomi prototype plan

Prototype of the Autonomi Photo Albums product spec (kept privately, not in this repo).
Agreed 2026-10-14. For the Build Jam (4–9 Dec 2026) the priorities, hosting and link format changed: see the Build Jam plan (29 Nov). The notes below are kept as the original record, with dated updates.

## Decisions

- **Goal:** thin end-to-end on the live network. Album builder and viewer, private uploads, private album index, share links of the form `/a/#<index key>`, thumbnail grid loaded by range reads.
- **Payment:** browser wallet (MetaMask, ANT plus ETH for gas on Arbitrum One), reusing Autonomirror's wallet code. The wallet is funded. No Stripe or treasury server yet.
- **Stack:** Vite + TypeScript, `@withautonomi/ant-browser-sdk` 0.2.0 (updated 2026-12-18 from 0.1.5, and 2026-12-05 from 0.1.2; 0.1.5 added private uploads and range reads on private files). Helpers copied from `C:\Autonomirror`, not shared.
- **Licence:** open source, same as Autonomirror (MIT OR Apache-2.0).
- **Test data:** a JPEG test album, provided by David at the start of the next session.
- **HEIC:** left out for now (no test files). Add later with a WASM decoder once there are HEIC samples.
- **Hosting:** the repo (github.com/DavidMc0/Photonomi) is private, so GitHub Pages isn't available. Develop on localhost. Make the repo public when hosted testing (Safari, phones, static-host test of the single-file viewer) is needed. *2026-12-05: the jam requires a public repo, and the viewer is hosted on GitHub Pages (`.github/workflows/deploy.yml`).*

## Milestones

1. **Scaffold:** set up the Vite + TS project with a builder page `/` and a viewer page `/a/`, and copy the client and wallet helpers from Autonomirror.
2. **Private round trip:** upload one photo privately, then read it back from its DataMap. Record the DataMap size and the cold-connect time. *Test page at `/test/`.*
3. **Builder:** drop in JPEGs; read EXIF dates; make thumbnails (~400 px) and previews (~2048 px) with location data removed; build the thumbnail pack and preview packs (≤32 photos per pack). Upload originals, packs and index privately, with progress and resume. Show the share link.
4. **Viewer:** read the index key from the URL fragment, open the private index, load the grid with `readRange` on the thumbnail pack, open previews, download originals, and download the whole album as a streamed zip.
5. **Recovery pack:** a `.ant` manifest (ADR-0006) checked with the local `ant` client, a plain-JSON fallback with base64 DataMaps, a printable QR recovery sheet, and the single-file HTML viewer tested from disk.

Write measurements (cold open, index DataMap size, range-read timings) to `FINDINGS.md` so they can go back into the spec.

## Out of scope for the prototype

Stripe credits, treasury paying quotes from the server, revocable links, living albums (pointers), Studio features, HEIC, video.

## Decision, 2026-12-05: one encrypted upload per album

Replaces "every photo is a private upload" and the wrapper-chunk link from the Build Jam plan.

- Photonomi encrypts the whole album (index, thumbnails, previews, originals) with a random 256-bit key, each part as its own AES-256-GCM segment, and stores it as **one public upload**. Node operators only ever see Photonomi's ciphertext.
- Link: `/a/#<address>.<key>`, both base64url, 87 characters after the `#`. The key never leaves the fragment.
- Why: each upload is a separate payment with two wallet prompts and at least 3 chunks; Merkle batches bill the next power of two of chunks (see `FINDINGS.md`); and the browser SDK can't store a single raw chunk, so the wrapper chunk wasn't possible.
- The web viewer decrypts in the browser, so viewers still need nothing but the link. Trade-off: the native `ant` client can download the album file but not decrypt it; a recovery tool can do that later.
- File layout and link format: `src/lib/album.ts`.

## Decision, 2027-01-01: Family account beside Own wallet

A Family Gateway, built separately, can pay for albums through `/v1` of its app interface.

- **Single payments while connected.** The payment mode is fixed when an upload starts, before anyone chooses who pays, so it's `single` whenever a Family account is connected.
- **An estimate and a cap.** The estimate takes the first group's price per record for the records still to come, and the cap adds 25% to that part only. Logic: `src/lib/family-gateway/spending.ts`.
- **A new price means a new upload of the same encrypted file.** SDK 0.2.0's `reconcileFailedUploadPayment()` keeps the old quotes for up to a day, and the gateway names payments after their quotes, so it would return the same failed payment.
- **Left for later:** finishing an upload after a page reload, and moving to a dedicated origin.
