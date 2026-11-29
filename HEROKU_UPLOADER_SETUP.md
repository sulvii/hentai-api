# HAnime Telegram uploader — Heroku configuration

Deploy this repository with two process types:
- `web`: the HAnime metadata API
- `worker`: the Telegram uploader

## Required config vars

- `TELEGRAM_BOT_TOKEN`: token from BotFather for the uploader bot.
- `ADMIN_IDS`: comma-separated numeric Telegram user IDs allowed to publish.
- `HANIME_API_URL`: deployed API base URL, e.g. `https://your-api.herokuapp.com`.
- `STORAGE_CHANNEL_ID`: channel ID where the uploader bot can post/copy authorized files.
- `CHANNELS_JSON`: JSON object mapping channel keys to Telegram channel IDs and optional per-channel Dub domains.
  Example: `{"main":{"chatId":"-1001234567890","shortenerDomain":"go.example.com" (optional)},"hindi":{"chatId":"-1009876543210","shortenerDomain":"hi.example.com"}}`
- `SHORTENER_API_KEY`: optional during testing. If omitted, the channel card uses the direct Telegram file-share deep link.
- `SHORTENER_DOMAIN`: optional default Dub domain; only needed when URL shortening is enabled.
- `FILE_SHARE_START_TEMPLATE`: deep-link template containing `{token}`. Default targets `@Orewa_Monkey_D_Kaizuko_Bot`.
- `REDIS_URL` (recommended) OR `REDIS_HOST`, `REDIS_PASSWORD` and optional `REDIS_PORT`: persistent duplicate protection.

## Commands

- `/search <title>`: search HAnime metadata.
- `/publish <slug> <channel-key>`: prepare a publish job. Then send the authorized episode video/document as the next message.

## Required permissions

Add the uploader bot as an administrator in the storage channel and every destination channel, with permission to post messages/media. The bot must be able to receive messages from the admin account.

## File-share bot deep-link compatibility — REQUIRED

The uploader copies the submitted media into the storage channel and builds a token in the form `<storage-channel-id-without--100>_<message-id>`. It then creates a deep link using `FILE_SHARE_START_TEMPLATE`.

**The Monkey file-share bot must implement /start token handling for this exact token format and must be able to fetch the corresponding message from the storage channel.** This repository cannot change the behavior of a separately hosted bot. If that bot uses a different token format or API, adapt the template/token resolver to its documented integration before enabling live publishing.

## Safety / source handling

This worker uses HAnime for metadata lookup only. It accepts an authorized episode file from an administrator; it does not bypass premium access, DRM, or source restrictions. Verify you have distribution rights for each file and comply with local law and Telegram rules.

## Demo

1. Admin sends `/search Example Title`.
2. Bot returns matching metadata slugs.
3. Admin sends `/publish example-slug main`.
4. Admin sends the authorized video/document.
5. Worker copies it to storage, creates the file-share deep link, shortens it for the selected channel, and posts the episode card.
6. Viewer opens the short link, presses Start in the file-share bot, and receives the file — provided the target bot supports the token contract above.
