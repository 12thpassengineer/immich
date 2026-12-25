# Programs included with Immich for Windows

Immich for Windows is Immich 4.0.1 with changes, and is licensed under the GNU Affero General Public License v3.
Its source code is at https://github.com/12thpassengineer/immich. It is not an official Immich release.

| Program                                                       | Used for                          | License                             |
| ------------------------------------------------------------- | --------------------------------- | ----------------------------------- |
| [Node.js](https://nodejs.org)                                 | Running Immich                    | MIT                                 |
| [PostgreSQL](https://www.postgresql.org)                      | The database                      | PostgreSQL License                  |
| [pgvector](https://github.com/pgvector/pgvector)              | Similarity search in the database | PostgreSQL License                  |
| [Valkey](https://valkey.io)                                   | The job queue                     | BSD 3-Clause                        |
| [Cygwin/MSYS2 runtime](https://www.msys2.org)                 | Running Valkey on Windows         | LGPL v3 with a linking exception    |
| [gzip](https://www.gnu.org/software/gzip)                     | Compressing database backups      | GPL v3                              |
| [FFmpeg, Jellyfin build](https://github.com/jellyfin/jellyfin-ffmpeg) | Converting videos         | GPL v3                              |
| [libvips](https://www.libvips.org) and its libraries          | Reading photos                    | LGPL v2.1 and others                |
| [libheif](https://github.com/strukturag/libheif), [libde265](https://github.com/strukturag/libde265) | Reading iPhone photos | LGPL v3   |
| [x265](https://bitbucket.org/multicoreware/x265_git)          | Included with libheif             | GPL v2                              |
| [cppcryptfs](https://github.com/bailey27/cppcryptfs)         | The encrypted vault               | MIT                                 |
| [Dokany](https://github.com/dokan-dev/dokany)                 | Showing the open vault as a drive | LGPL v3 and MIT                     |
| [ExifTool](https://exiftool.org)                              | Reading and writing photo details | Artistic License or GPL             |
| [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2) | Showing the window | BSD 3-Clause               |
| [Google Sans](https://fonts.google.com)                       | The font                          | SIL Open Font License               |

HEVC, the format of iPhone photos, is covered by patents in some countries. Check whether you need a license before you
give this app to other people.
