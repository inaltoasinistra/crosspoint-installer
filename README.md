# CrossPoint USB installer

[Open the installer](https://inaltoasinistra.github.io/crosspoint-installer/) for the
[inaltoasinistra firmware fork](https://github.com/inaltoasinistra/crosspoint-reader/releases).
Use Chrome or Edge on a computer with an unlocked Xteink X3, X4 or X4 Pro.

Never use it with a USB-locked reader. Back up your files first.

## Publishing

GitHub Pages builds on `master` pushes, manual dispatch and a six-hour schedule.
After a firmware release, run `gh workflow run pages.yml -R inaltoasinistra/crosspoint-installer --ref master`.
No firmware build or token shared across repositories is needed.

Numbered releases use tags such as `2.1.0-2` and filenames such as `crosspoint-2.1.0-r2-x3-x4.bin`.
The matching version in Settings → About is `2.1.0/2`.
The installer also supports historical feature-coded tags.
The build takes up to 12 stable releases from the most recent 30 entries and puts GitHub's
Latest first. It requires the two application binaries and `SHA256SUMS`, checks GitHub's SHA-256 digests,
the release checksums, image headers, embedded versions and image hashes, then serves those files on Pages.
If verification fails, the previous deployment stays live. Older versions remain on the firmware release page.

## USB procedure

The browser validates the download before connecting with [esptool-js](https://github.com/espressif/esptool-js).
It checks the chip, security settings, 16 MB flash, partition layout and boot records.
The layouts follow the [upstream flasher](https://github.com/crosspoint-reader/xteink-flasher) for X3 and X4
and the fork's `partitions.csv` for X4 Pro. The chip alone cannot identify the reader model.

The installer writes the inactive application, verifies the write using esptool, then writes and verifies
one OTA selection sector and restarts the reader. It leaves the bootloader, partition table, settings,
previous application and current boot record in place. It refuses ambiguous or unconfirmed boot records.
This procedure requires a working two-slot layout. It cannot provision blank flash or repair a broken layout.

## Local checks

Use Node.js 22, npm, and an authenticated GitHub CLI with read access to public releases.

```sh
npm ci --ignore-scripts
npm test
npm run build
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open `http://localhost:8080/`. Check all three device selections, version switching, download links,
the confirmation dialog and cancellation. Hardware acceptance requires testing each layout, verifying
the installed version on reboot and checking that settings survive.
