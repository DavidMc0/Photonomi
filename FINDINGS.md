# Findings

Measurements from the live network, to feed back into the Photo Albums spec and the Build Jam Open Mic ("what was hard").

Run `/test/`, then paste its "Copy as Markdown" output below, one section per run. Note the device and network.

## Open questions

- Cold connect: desktop Chrome vs Safari vs phones.
- Size of a photo's DataMap, which decides how big the album index gets.
- `readRange` speed on a private file vs a full download, which decides whether the viewer reads packs by range or whole.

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
