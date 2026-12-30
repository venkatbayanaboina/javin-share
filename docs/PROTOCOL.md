# Protocol

The exact types are in [`backend/src/protocol.ts`](../backend/src/protocol.ts), which the server and
the page both import. This is the order of events.

## Joining

1. The page asks `GET /api/welcome` whether it runs on the host computer and whether it already
   belongs to the session.
2. The host computer gets its cookie with `POST /api/session`. Other devices send the PIN to
   `POST /api/join`.
3. The page opens a WebSocket (Socket.IO) and sends `join` with its device id, name and kind. The
   answer contains all devices and the transfers it is part of. After a lost connection the same
   message brings it up to date.

`GET /api/invite` gives the host the PIN, the QR code and the address.

## A transfer

| Step                                         | Message         | From → to                         |
| -------------------------------------------- | --------------- | --------------------------------- |
| Files are offered to everyone in the session | `offer`         | sender → server                   |
| Each receiver sees the offer                 | `transfer`      | server → all involved             |
| Accept or decline, within a minute           | `answer`        | receiver → server                 |
| Optional: do not wait for the others         | `start-now`     | sender → server                   |
| Upload this file, starting at this byte      | `upload`        | server → sender                   |
| Download this file                           | `download`      | server → receiver                 |
| Bytes so far, a few times a second           | `progress`      | server → sender and that receiver |
| A file is complete, deleted or failed        | `transfer-file` | server → all involved             |
| Stop, or leave as a receiver                 | `cancel`        | anyone involved                   |

The server asks for a few small files at a time, and tells each receiver to download up to three at a
time (`MAX_CONCURRENT_DOWNLOADS`). Receivers download a file while it is still being uploaded.

### Upload: `POST /api/files/:id`

The body is the file. `X-Upload-Offset` says which byte it starts with. If that is not the next one
the server needs, it answers `409` with the right number. `GET /api/files/:id` returns it as well.

### Download: `GET /api/files/:id/download?device=…`

Supports `Range`, so browsers can continue a broken download.

## Other messages

`devices` (the list changed), `rename`, `leave`, `ended` (the session is over or the device was
removed). Only for the host: `remove-device`, `end-session`.
