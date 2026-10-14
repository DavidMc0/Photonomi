# Photonomi prototype plan

Prototype of the Autonomi Photo Albums spec (see `Autonomi_Photo_Albums_Spec_pointer.md`).
Agreed 2026-10-14.

## Decisions

- **Goal:** thin end-to-end on the live network. Album builder and viewer, private uploads, private album index, share links of the form `/a/#<index key>`, thumbnail grid loaded by range reads.
- **Payment:** browser wallet (MetaMask, ANT plus ETH for gas on Arbitrum One), reusing Autonomirror's wallet code. The wallet is funded. No Stripe or treasury server yet.
- **Stack:** Vite + TypeScript, `@withautonomi/ant-browser-sdk` 0.1.2 (Autonomirror is on 0.1.1). Helpers copied from `C:\Autonomirror`, not shared.
- **Licence:** open source, same as Autonomirror (MIT OR Apache-2.0).
- **Test data:** a JPEG test album, provided by David at the start of the next session.
- **HEIC:** left out for now (no test files). Add later with a WASM decoder once there are HEIC samples.
- **Hosting:** the repo (github.com/DavidMc0/Photonomi) is private, so GitHub Pages isn't available. Develop on localhost. Make the repo public when hosted testing (Safari, phones, static-host test of the single-file viewer) is needed.

## Milestones

1. **Scaffold:** set up the Vite + TS project with a builder page `/` and a viewer page `/a/`, and copy the client and wallet helpers from Autonomirror.
2. **Private round trip:** upload one photo privately, then read it back from its DataMap. Record the DataMap size and the cold-connect time.
3. **Builder:** drop in JPEGs; read EXIF dates; make thumbnails (~400 px) and previews (~2048 px) with location data removed; build the thumbnail pack and preview packs (≤32 photos per pack). Upload originals, packs and index privately, with progress and resume. Show the share link.
4. **Viewer:** read the index key from the URL fragment, open the private index, load the grid with `readRange` on the thumbnail pack, open previews, download originals, and download the whole album as a streamed zip.
5. **Recovery pack:** a `.ant` manifest (ADR-0006) checked with the local `ant` client, a plain-JSON fallback with base64 DataMaps, a printable QR recovery sheet, and the single-file HTML viewer tested from disk.

Write measurements (cold open, index DataMap size, range-read timings) to `FINDINGS.md` so they can go back into the spec.

## Out of scope for the prototype

Stripe credits, treasury paying quotes from the server, revocable links, living albums (pointers), Studio features, HEIC, video.
