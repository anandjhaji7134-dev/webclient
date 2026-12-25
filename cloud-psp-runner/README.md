# Cloud PSP runner

`start.sh` logs in with MEGAcmd, downloads and decrypts one `.iso`/`.cso` from the configured MEGA account, starts PPSSPP at 480x272 in Xvfb, captures MJPEG video and raw PCM audio, then publishes the public tunnel URL and a random bearer token to an ntfy topic. The game file and MEGAcmd log are kept in a private temporary directory and removed on exit. The HTTP video stream keeps only the newest queued JPEG frame so slow clients do not build up stale frames; JPEG encoding uses FFmpeg's quality scale setting.

Required environment: `MEGA_EMAIL`, `MEGA_PASSWORD`, `MEGA_TARGET_PATH`, `NTFY_TOPIC` (optional), and optionally `PSP_PORT`. Install MEGAcmd, PPSSPP SDL, Xvfb, FFmpeg, cloudflared, curl, Python 3, and python3-evdev with access to `/dev/uinput` before starting.

Keep the ntfy topic private: ntfy topics are public, and anyone who knows the topic can read its messages. The bearer token limits access to the tunnel endpoints; stop the workflow after play to invalidate the session. The runner creates a virtual evdev gamepad and maps standard browser gamepad button indices to PSP controls.
