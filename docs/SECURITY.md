# Security

JAVIN FileShare is made for people who share a Wi-Fi network, not for the open internet. Files go
over an encrypted connection to the host computer and from there to the receivers. They never leave
the local network.

## Who can do what

|                                 | Host computer    | Joined device    | Anyone else on the network |
| ------------------------------- | ---------------- | ---------------- | -------------------------- |
| See the PIN and QR code         | yes              | no               | no                         |
| See the other devices           | yes              | yes              | no                         |
| See a transfer                  | if it takes part | if it takes part | no                         |
| Send files                      | yes              | yes              | no                         |
| Download a file                 | if it accepted   | if it accepted   | no                         |
| Remove devices, end the session | yes              | no               | no                         |

- Browsers **on the computer that runs the server** act as the host. The server recognises them by
  the address of the connection, never by a header.
- Every other browser needs the **6-digit PIN**. The QR code contains it, so treat a photo of the
  code like the PIN itself. It is in the part of the address that browsers do not send to servers.

## How access works

- A correct PIN gives the browser a random token in a cookie (`HttpOnly`, `Secure`,
  `SameSite=Strict`). Every request and every live connection needs it.
- A device id belongs to the token that first used it, for the whole session. Knowing the id of
  another device is of no use.
- Who acts is always taken from the connection, never from the content of a message.
- Removing a device withdraws its token and changes the PIN.
- After 8 wrong PINs an address has to wait 5 minutes. After 60 from all addresses together, everyone
  has to. A PIN is valid for 5 minutes.

## Protection against web pages and hostile devices

- The server answers only to its own addresses and accepts live connections only from its own page.
  Another website that is open on the host computer cannot read the PIN or act for the user.
- A strict Content Security Policy allows only scripts, styles and fonts from the server itself. The
  page loads nothing from the internet.
- Files are always sent as downloads, with a type that no browser runs.
- File and device names are cleaned before they are stored, shown or logged. Names on disk are made
  up by the server.
- Messages are checked for their shape and size. A broken one is ignored and cannot stop the server.
- The size of a file is fixed by the offer. An upload that sends more is refused. The host keeps 512
  MB of its disk free.
- There are limits for devices per browser, offers, files per offer, and connections that do nothing.

## The certificate

The launcher creates a certificate for this computer, because no public authority issues one for a
private network. Other devices show a warning the first time. The connection is encrypted all the
same, but the warning means that the browser cannot confirm which computer it is talking to.

`backend/certs/key.pem` is readable only for you and must never be shared or committed. **Early
versions of this repository contained a key.** Those keys are public. If your certificate comes from
the repository, delete the two files in `backend/certs` and start the launcher again.

## Limits

- Anyone who has the PIN is in. Remove a device you do not know in the session settings.
- Files wait unencrypted on the host's disk until every receiver has them, or five minutes after the
  last activity. With `TRANSFER_MODE=memory` they are never stored.
- The person at the host computer could read files that pass through it.

## Reporting a problem

Please contact the maintainer privately instead of opening a public issue.
