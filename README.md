# JAVIN FileShare

[![Tests](https://github.com/venkatbayanaboina/Javin-Share-/actions/workflows/ci.yml/badge.svg)](https://github.com/venkatbayanaboina/Javin-Share-/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.18%2B-green.svg)](https://nodejs.org/)

Send files between phones and computers on the same Wi-Fi. One computer runs the app, everyone else
only needs a browser. Files never leave your network.

![The page on a computer, with a connected phone](docs/screenshots/light.jpg)

- **Join with the camera.** Scan the QR code, or type the address and a 6-digit PIN.
- **Many files at once.** Receivers accept once for the whole selection. Several devices can send at
  the same time, each to everyone in the session.
- **Fast with large files.** Receivers download while the sender is still uploading. The app is
  several times faster than Wi-Fi, so your network sets the speed.
- **Interruptions do not matter.** A transfer continues where it stopped when a device loses its
  connection.
- **Private.** Encrypted connection, no accounts, nothing loaded from the internet.

![The page in dark colours](docs/screenshots/dark.jpg)

## Start

You need [Node.js](https://nodejs.org) 22.18 or newer. On Windows also
[Git](https://git-scm.com/download/win), which brings the tool that creates the certificate. The first
start needs an internet connection and takes about a minute.

Open the file for your system in the `launchers` folder:

| System  | File                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------- |
| macOS   | `FileShare (for macOS).command`                                                                     |
| Windows | `setup (for Windows).bat` as administrator the first time, then `Javin FileShare (for Windows).vbs` |
| Linux   | `Javin FileShare (for macOS & Linux).sh`                                                            |

The browser opens by itself. On the other devices, scan the code. They show a **security warning the
first time**, because the certificate was made by your own computer. Choose _Advanced_ or _Show
details_ and continue.

To stop, open the session settings at the top right and choose _End session_.

## Settings

Copy `.env.example` to `.env`. Every setting is explained there. The most useful:

| Setting               | Default   |                                                                                 |
| --------------------- | --------- | ------------------------------------------------------------------------------- |
| `PORT`                | `4000`    |                                                                                 |
| `MAX_FILE_SIZE_BYTES` | 50 GB     | Largest file                                                                    |
| `PIN_EXPIRY_MS`       | 5 minutes | How long a PIN is valid                                                         |
| `TRANSFER_MODE`       | `disk`    | `memory` never stores files on the host, but the slowest receiver sets the pace |

## Development

```bash
npm install          # also installs backend and frontend
npm start            # builds the page when its source has changed
npm test
npm run typecheck
npm run lint
npm run format
npm run benchmark
```

```
backend/
  src/server.ts        HTTPS server
  src/sockets.ts       live messages
  src/protocol.ts      message types, shared with the page
  src/http/            requests, uploads, downloads
  src/session/         devices, access, PIN
  src/transfer/        offers, and passing files on
  test/                run against a real HTTPS server
frontend/
  src/lib/             connection and uploads
  src/components/      React
  src/styles/          colours, controls, layout
launchers/
docs/
```

The backend is TypeScript that Node runs directly. The page is React with TypeScript, built by Vite.
See [docs/PROTOCOL.md](docs/PROTOCOL.md) and [docs/SECURITY.md](docs/SECURITY.md).

## License

MIT, see [LICENSE](LICENSE).
