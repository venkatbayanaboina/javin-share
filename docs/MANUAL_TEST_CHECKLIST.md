# Manual test checklist

The automatic tests cover the server. This list is for what only real devices show. Use at least one
iPhone and one Android phone.

## Start

- [ ] The launcher starts the app on a computer that never ran it, and opens the browser
- [ ] macOS, Windows, Linux
- [ ] The second start is quick and asks for nothing

## Join

- [ ] The phone camera opens the page from the QR code, with the PIN filled in
- [ ] The certificate warning can be passed as the help text describes
- [ ] Typing the address and the PIN works
- [ ] A wrong PIN is explained

## Send and receive

- [ ] Phone → computer and computer → phone: photo, long video (over 4 GB), 50 photos at once
- [ ] Received files open, and are in the usual downloads folder
- [ ] The browser asks at most once whether several downloads are allowed
- [ ] Two receivers, one of them far from the router: the near one is not slowed down
- [ ] Decline, cancel while sending, stop while receiving

## Interruptions

- [ ] Wi-Fi off for 10 seconds while sending: continues by itself
- [ ] The screen of a phone stays on while a transfer runs, and turns off as usual afterwards
- [ ] Phone locked for a minute while sending, and while receiving
- [ ] Reload the page while receiving: the transfer goes on

## Look

- [ ] Light and dark, phone upright and sideways, large system font
- [ ] Only with the keyboard, and with VoiceOver or TalkBack
