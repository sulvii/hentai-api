# Telegram uploader setup

This repository now includes a separate Telegram worker. It does not use a file-share bot and does not start automatic uploads by default.

## Required environment variables

- `TELEGRAM_BOT_TOKEN`: token from BotFather. Keep it in hosting secrets; never commit it.
- `TELEGRAM_ADMIN_IDS`: comma-separated numeric Telegram user IDs allowed to run admin commands.
- `MONGODB_URL`: MongoDB connection string. MongoDB stores destination mappings, upload state, and logs.
- `TELEGRAM_MAX_VIDEO_BYTES`: optional cap; defaults to approximately 1.9 GB.

The bot must be an administrator in each destination channel with permission to post videos.

## Start

```bash
npm install
npm run bot
```

## Commands

- `/map <episode-slug> <channel-id>` — map one exact episode to its destination channel. Use a channel ID such as `-100...`.
- `/test <episode-slug>` — manually resolve source, download, validate MP4 signature/size, and upload once.
- `/status` — show recent upload states.

HentaiOcean has been removed because its download source could not be reliably verified. The Telegram worker must only use verified, supported Hanime or HentaiHaven sources. It rejects HTML/API responses, checks MP4 signatures, enforces a file-size limit, retries transient operations, and stores completed uploads in MongoDB under a unique episode key.

## Safety / rollout

Automatic RSS scheduling is deliberately not enabled. First verify that the provider returns a real, authorized, downloadable MP4 for a specific episode and successfully complete one manual upload. Only then should an automatic schedule be added. This repository cannot validate a hosting secret or channel permission from GitHub alone.
