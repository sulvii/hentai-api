# Telegram uploader setup

The Telegram worker supports **Hanime** and **HentaiHaven**. HentaiOcean has been removed because its video download was not reliable.

## Required Heroku Config Vars
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_ADMIN_IDS` — comma-separated numeric Telegram user IDs
- `MONGODB_URL`
- Optional: `TELEGRAM_MAX_VIDEO_BYTES` (default approximately 1.9 GB)

The bot must be an administrator in each destination channel with permission to post videos.

## Commands
- `/map hanime:<video-slug> <channel-id>`
- `/test hanime:<video-slug>`
- `/map hh:<base64-episode-id> <channel-id>`
- `/test hh:<base64-episode-id>`
- `/status`

## FFmpeg processing
The worker downloads the provider's publicly available stream using FFmpeg. It first attempts a fast stream-copy/remux into MP4; if that fails, it transcodes to H.264/AAC MP4 using the veryfast preset. It validates the MP4 signature and file size before sending the video directly to the mapped Telegram channel. Temporary files are removed after each attempt. The FFmpeg binary is supplied by `ffmpeg-static`; no Redis service is used.

Automatic scheduling remains disabled. Test one episode from each provider before enabling any scheduler. A successful code deployment cannot guarantee that a provider stream is reachable from Heroku or that Telegram channel permissions/size limits allow a particular upload.
