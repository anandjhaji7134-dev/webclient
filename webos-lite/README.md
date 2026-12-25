# MEGA Lite for webOS

This is a small webOS app, separate from the repository's full MEGA web client. The phone pairing page performs MEGA's v1 AES-ECB password derivation or v2 PBKDF2-HMAC-SHA512 derivation, requests the session from MEGA over HTTPS, decrypts the master key and RSA private key, and validates the RSA-decrypted session. It sends only AES-GCM-encrypted session values through ntfy; the QR key is in the URL fragment and is not sent to GitHub Pages.

The phone form accepts MEGA email, password, and an optional 2FA code. Credentials go only to MEGA's HTTPS API and are cleared from the form after pairing. Keep the pairing QR private, and revoke the session after use if your MEGA client supports it. The TV keeps the resulting session values in memory only.

Photo previews are limited to 20 MB. MP4/M4V/WebM video and MP3/M4A audio are decrypted a 1 MiB range at a time and buffered through MediaSource where the TV browser and MEGA file server support the format and byte ranges. ISO/CSO cloud play subscribes to the ntfy topic printed by the `Start Cloud PSP session` workflow; alternatively, it reads a decrypted `.webos-psp-session.json` file in the MEGA drive root with `{"url":"https://<tunnel>.trycloudflare.com","token":"<session-token>"}`.

The IPK workflow packages `webos-lite/`. The Pages URL used by the pairing QR is `https://anandjhaji7134-dev.github.io/webclient/pair.html`; GitHub Pages must be configured for this repository before that URL is available.
