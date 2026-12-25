# Programs included with Immich for macOS

Immich for macOS is Immich 4.0.1 with changes, and is licensed under the GNU Affero General Public License v3.
Its source code is at https://github.com/12thpassengineer/immich. It is not an official Immich release.

| Program | Used for | License |
| --- | --- | --- |
| [Node.js](https://nodejs.org) | Running Immich | MIT |
| [PostgreSQL](https://www.postgresql.org) | The database | PostgreSQL License |
| [pgvector](https://github.com/pgvector/pgvector) | Similarity search in the database | PostgreSQL License |
| [Valkey](https://valkey.io) | The job queue | BSD 3-Clause |
| [FFmpeg](https://ffmpeg.org) | Converting videos | GPL v3 / LGPL v2.1 |
| [libvips](https://www.libvips.org) and its libraries | Reading photos | LGPL v2.1 and others |
| [Google Sans](https://fonts.google.com) | The font | SIL Open Font License |

Encryption uses macOS's built-in APFS AES-256 sparsebundles (`hdiutil`) and the macOS Keychain — no third-party kernel extension or FUSE driver is bundled.
