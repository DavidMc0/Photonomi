# Findings

Measurements from the live network, to feed back into the Photo Albums spec and the Build Jam Open Mic ("what was hard").

Run `/test/`, then paste its "Copy as Markdown" output below, one section per run. Note the device and network.

## Open questions

- ~~Cold connect: desktop Chrome vs Safari vs phones.~~ Answered 2026-12-05: 0.9–2.0 s on every device tried (below).
- ~~Size of a photo's DataMap, which decides how big the album index gets.~~ 346 bytes for a 5.6 MB photo (3 chunks), so about 20 KB of DataMaps for 60 photos.
- ~~`readRange` speed on a private file vs a full download, which decides whether the viewer reads packs by range or whole.~~ Answered 2026-12-05 (three runs, below): see "Range reads vs whole downloads".

## Range reads vs whole downloads

Same photo (5.6 MB, 3 chunks of about 1.9 MB), read on three devices. Both read-backs from the `.datamap` matched the original's SHA-256 (`84b9dd5a…`, checked against the local file).

| Device | 3 × 64 KB range reads, total | Slowest single read | Full download |
| --- | --- | --- | --- |
| Windows PC, Chrome | 4.4 s | 3.5 s | 0.8 s |
| Android phone, Brave | 17.4 s | 9.9 s | 6.0 s |
| Mac mini M1, Safari | 8.3 s | 4.2 s | 1.5 s |

- A 64 KB range read costs about as much as fetching its whole encrypted chunk. A read only gets cheaper per byte when it covers most of a chunk.
- The full download fetches its chunks in parallel, so on every device it was faster than three range reads in a row.
- Read times vary a lot between reads (0.4–9.9 s), probably depending on which node answers. Slow outliers will happen and the viewer should show progress, not just a spinner.

**Decision for the viewer:**
- Download the thumbnail pack **whole**, not by range. At about 40 KB a thumbnail, 60 photos make a pack of about 2.4 MB, which is 3 chunks fetched in parallel.
- Use range reads only for previews in preview packs, where one preview is a large share of a chunk, and start fetching the next preview before it's opened.
- Keep the jam plan's fallback (read whole packs) as the default, not just the fallback.

## Cold connect by device

From the hosted viewer's "Test the connection" button (`/a/`), GitHub Pages, 2026-12-05.

| Device | Browser | Network | Cold connect |
| --- | --- | --- | --- |
| Windows PC | Chrome 158 | not noted | 868 ms (local dev server, from the round trip) |
| Windows laptop | Brave | not noted | 1,259 ms |
| Mac mini M1 | Safari | not noted | 1,247 ms |
| Android phone | Brave | Wi-Fi | 1,977 ms |

Safari and mobile both connect, which was the main risk for shared links. All under 2 s, so a short "Connecting to Autonomi…" message is enough; no long loading screen is needed.

## Merkle vs single payments: what's the best upload size?

Free quotes from `ant file cost --json` (ant 0.3.13) on random dummy files, 2026-12-05, each priced with `--merkle` and `--no-merkle`:

| File | Chunks counted | Merkle storage | Single storage | Merkle ÷ single | Merkle billed as |
| --- | --- | --- | --- | --- | --- |
| 18.9 MB | 8 | 0.433 ANT | 0.433 ANT | 1.00 | 8 leaves |
| 31.4 MB | 11 | 0.845 ANT | 0.581 ANT | 1.45 (16 ÷ 11) | 16 leaves |
| 35.6 MB | 12 | 0.570 ANT | 0.426 ANT | 1.33 (16 ÷ 12) | 16 leaves |

Estimated gas: 0.00005 ETH for Merkle and 0.00015 ETH for single, the same for all three sizes. The CLI calls its gas figure an advisory heuristic, and it disagrees with the pricing API's per-chunk gas, so treat gas as unconfirmed until it's checked against a real transaction.

What this shows:
- **A Merkle batch is billed for the next power of two of chunks.** 11 and 12 chunks were both billed as 16. The developer docs hint at it ("a batch can have more leaves than the file has chunks"), and the pricing API's 1 GB example is billed as 256 leaves for about 239 chunks.
- **Storage is priced per chunk, whatever the chunk's size.** Single and Merkle cost the same per chunk; the 18.9 MB file, at exactly 8 chunks, cost the same both ways. The per-chunk price moved between quotes (0.035–0.054 ANT here, 0.107 ANT for the first real upload), because each quote samples different nodes.
- **The chunk count was the data chunks plus 3.** A file uses ⌈size ÷ 4,190,208 bytes⌉ data chunks (minimum 3), and the estimate added 3 more, probably DataMap overhead. A browser private upload may differ: the 5.6 MB round trip stored exactly 3 records.
- **The client switches to Merkle automatically at 64 chunks** (ant-core threshold, per the docs), and the browser SDK has a 1 GB limit per upload.

**Best-value upload sizes** (data chunks + 3 overhead, at 4.19 MB a chunk):

| Upload size | Chunks | Mode | Billed | Use of what you pay for |
| --- | --- | --- | --- | --- |
| up to ~255 MB | up to 64 | single below 64 chunks, Merkle at 64 | as counted | 100% |
| ~256–300 MB | 65–75 | Merkle | 128 | 51–59% (worst zone) |
| ~520 MB | 125–128 | Merkle | 128 | ~100% |
| ~525–600 MB | 129–147 | Merkle | 256 | 50–57% (worst zone) |
| 1 GB (SDK maximum) | 242 | Merkle | 256 | 95% |

So the sweet spots are **just under 255 MB, just under 520 MB, and 1 GB**. Just over 255 MB or 520 MB, you pay almost double the storage for a few extra megabytes. In those zones the app can force `paymentMode: "single"` instead, which bills exact chunks (more gas, if the gas figures above are right).

**For Photonomi:**
- Each `upload()` is its own payment, with its own wallet prompts (approve, then pay). Uploading 60 originals one by one would mean 60 payments and about 120 wallet prompts, and each small file pays for at least 3 chunks.
- Packing the whole album into **one upload** gives one payment, uses chunks fully, and lets big albums reach Merkle mode.
- The builder can show where an album sits against the sweet spots, and suggest dropping a photo or switching mode when it's just over one.

## Runs

### Round trip, 2026-12-05 18:01 UTC

Browser: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36

| Measurement | Value |
| --- | --- |
| Photo | DSC02253_C1.jpg (5.6 MB) |
| Cold connect | 868 ms |
| Encrypt + get quotes | 44,529 ms |
| Payment confirmed → stored | 22,207 ms |
| Upload total (incl. wallet prompts) | 643,581 ms |
| Cost | 0.32 ANT |
| Payment mode | single |
| Records stored | 3 |
| Chunks | 3 |
| DataMap size | 346 bytes |
| Open from DataMap | 5 ms |
| readRange 65.5 KB at start | 526 ms |
| readRange 65.5 KB at middle | 370 ms |
| readRange 65.5 KB at end | 3,498 ms |
| Full download | 801 ms (7 MB/s) |
| Range reads match the download | Yes |
| Matches the original (SHA-256) | Yes |


### Round trip, 2026-12-05 18:26 UTC

Browser: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36

| Measurement | Value |
| --- | --- |
| Read back from .datamap file | DSC02253_C1.jpg |
| Cold connect | 1,081 ms |
| Open from DataMap | 12 ms |
| readRange 65.5 KB at start | 3,175 ms |
| readRange 65.5 KB at middle | 9,862 ms |
| readRange 65.5 KB at end | 4,388 ms |
| Full download | 6,034 ms (933.6 KB/s) |
| Range reads match the download | Yes |
| Matches the original (SHA-256) | Original unknown; SHA-256 84b9dd5a36a0af7d… |

### Round trip, 2026-12-05 20:54 UTC

Browser: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)
AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.2
Safari/605.1.15

| Measurement | Value |
| --- | --- |
| Read back from .datamap file | DSC02253_C1.jpg |
| Cold connect | 1,482 ms |
| Open from DataMap | 2 ms |
| readRange 65.5 KB at start | 1,771 ms |
| readRange 65.5 KB at middle | 4,226 ms |
| readRange 65.5 KB at end | 2,309 ms |
| Full download | 1,509 ms (3.7 MB/s) |
| Range reads match the download | Yes |
| Matches the original (SHA-256) | Original unknown; SHA-256 84b9dd5a36a0af7d… |