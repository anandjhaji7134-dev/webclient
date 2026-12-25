# MEGA Lite for webOS

This is a small webOS app, separate from the repository's full MEGA web client. Sign in on the TV with a MEGA email and password (plus an optional 2FA code), or choose phone pairing instead. The login helper supports MEGA's v1 AES password derivation and v2 PBKDF2-HMAC-SHA512, decrypts the master key and RSA private key, and validates the session before loading the drive. It uses an ES5-compatible RSA implementation so the login path does not require BigInt, and uses XMLHttpRequest on older browsers without `fetch`.

Credentials are sent only to MEGA's HTTPS API, cleared from the form after each attempt, and never saved by the app. The TV keeps the resulting session values in memory only. Phone pairing sends only AES-GCM-encrypted session values through ntfy; its QR key stays in the URL fragment and is not sent to GitHub Pages. Keep pairing QRs private and revoke the session after use if your MEGA client supports it.

Photo previews are limited to 20 MB. MP4/M4V/WebM video and MP3/M4A audio are decrypted a 1 MiB range at a time and buffered through MediaSource where the TV browser and MEGA file server support the format and byte ranges. ISO/CSO cloud play subscribes to the ntfy topic printed by the `Start Cloud PSP session` workflow; alternatively, it reads a decrypted `.webos-psp-session.json` file in the MEGA drive root with `{"url":"https://<tunnel>.trycloudflare.com","token":"<session-token>"}`.

After successful sign-in the app loads and decrypts the MEGA drive file list, including folders and ISO/CSO game files. Cloud game streaming uses the `Start Cloud PSP session` workflow and a running cloud session; the app asks for that session's ntfy topic or reads a decrypted `.webos-psp-session.json` file in the drive root. A game is not run locally on the TV.

The IPK workflow packages `webos-lite/`. The Pages URL used by the phone-pairing QR is `https://anandjhaji7134-dev.github.io/webclient/pair.html`; GitHub Pages must be configured for this repository before that URL is available.
