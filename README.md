# Hentai API 

[![GitHub Issues](https://img.shields.io/github/issues/shimizudev/hentai-api)](https://github.com/shimizudev/hentai-api/issues) [![License](https://img.shields.io/github/license/shimizudev/hentai-api)](https://github.com/shimizudev/hentai-api/blob/main/LICENSE)

A versatile API that scrapes data from multiple providers, offering a wide range of content. The Heroku API runtime does not require Redis; it uses bounded in-process caching and rate limiting. The Telegram worker uses MongoDB for persistent mappings and duplicate protection.

## Providers
- [x] **Hentai Anime**
    - [x] HAnime
    - [x] HentaiHaven
    - [ ] HentaiStream (planned)
    - [ ] HentaiFreak (planned)
    - [ ] Hentaimama (planned)
- [x] **Gallery/Fanmade**
    - [x] Rule34
- [ ] **Hentai Manga**
    - [ ] Hentai2Read (planned)
    - [ ] NHentai (planned)
    - [ ] HentaiFox (planned)


## RSS feed discovery

The API can aggregate up to 10 operator-configured public RSS/Atom feeds. RSS is treated as a **discovery/metadata source**: an item link is not assumed to be a downloadable video URL, and RSS results do not trigger Telegram uploads automatically.

Set the Heroku Config Var `RSS_FEED_URLS` to a JSON array or comma-separated list of public HTTPS feed URLs, for example:

```json
["https://example.org/feed.xml","https://example.net/episodes.atom"]
```

Endpoints:
- `GET /api/rss/feeds` — lists configured feeds.
- `GET /api/rss/latest?limit=30` — returns normalized, newest-first feed items (maximum 100), with item title, source feed, link, publication date, and summary.

Feed failures are isolated: if one feed is down, valid items from the remaining feeds are still returned. The endpoint reports an error only when every configured feed fails. No Redis service is required.

### Hentai-daily RSS source

The upstream `bgzolab/hentai-daily` project documents RSS routes in the form `/feeds/{tag-name-with-lowercase-hyphens}` and JSON archive routes at `/archives/{year}/{month}/{day}.json`. It is a multi-source daily publication/archive feed, not a guaranteed direct video-stream API. Choose an actual feed route from its published feed list and add that URL to `RSS_FEED_URLS`; do not map its article links as video streams without separately resolving and validating them.

## Installation

Ready to get started? Follow these simple steps to install and run the API on your machine:

### Requirements
- [Node.js 20.x or higher](https://nodejs.org/en/download)  [![Node.js](https://img.shields.io/badge/node.js-%2343853D.svg?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/en/download)
- [Bun 1.1.x or higher](https://bun.sh)  [![Bun](https://img.shields.io/badge/Bun-%23F0C030.svg?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh)

### Installation
First, clone the repository:
```bash
git clone https://github.com/shimizudev/hentai-api.git
```

Then, navigate to the project directory and install the dependencies:
```bash
cd hentai-api
bun install
```

### Configuration
Create a `.env` file in the root directory of the project and add the following variables:
```bash
MONGODB_URL=mongodb://localhost:27017/hentai-api # Optional for API; required by Telegram worker for persistent mappings and duplicate protection
TELEGRAM_BOT_TOKEN=your_bot_token # Required for Telegram worker
TELEGRAM_ADMIN_IDS=123456789 # Required for Telegram worker
# Optional large-file MTProto uploader (use a dedicated Telegram account that is admin in destination channels)
# Generate a teleproto/GramJS StringSession for that account; do NOT use the bot token here.
TELEGRAM_USER_API_ID=your_api_id
TELEGRAM_USER_API_HASH=your_api_hash
TELEGRAM_USER_SESSION=your_private_user_session_string
```


When provider metadata is incomplete, the worker can optionally query MyAnimeList v2 using `MAL_CLIENT_ID`. It accepts only a reasonably close title match and fills missing poster, synopsis, genres, year, studio, episode count, and status. MAL is best-effort: an API error or no confident match never blocks a provider download. MyAnimeList may not list every adult title, so a missing MAL result still uses the provider poster or generated video-frame thumbnail.

### Large Telegram uploads with a separate user session

The worker can send files larger than the cloud Bot API upload limit through MTProto using a separate Telegram user account. Add that account as an administrator with **Post Messages** permission in every destination channel, then set these Heroku Config Vars:

- `TELEGRAM_USER_API_ID` — API ID from [my.telegram.org](https://my.telegram.org)
- `TELEGRAM_USER_API_HASH` — API hash for the same Telegram application
- `TELEGRAM_USER_SESSION` — private StringSession for the separate uploader account
- `MAL_CLIENT_ID` — optional MyAnimeList API Client ID for episode-card poster/synopsis/genre/year/studio metadata fallback

The user-session uploader is used for files larger than `TELEGRAM_CLOUD_UPLOAD_LIMIT_BYTES` (default about 48 MiB). Smaller files continue through the bot token. Upload progress continues to be reported by the bot. The session is a full account credential: store it only in Heroku Config Vars, never in source control or chat. Revoke it from Telegram's Devices page if it is exposed.

**Session compatibility:** the current Node worker uses the Teleproto `StringSession` format (compatible with GramJS sessions). Pyrogram and Telethon session strings are different formats and cannot be pasted into this variable as-is; generate a dedicated Teleproto/GramJS session for the separate account.

The account must be authorized and must be able to post in the destination channel. MTProto avoids the Bot API's 50 MiB cloud upload cap, but does not bypass Telegram account restrictions, flood limits, Heroku dyno memory/disk quotas, or temporary filesystem limits. Test with one medium-sized file before enabling unattended large uploads.

### Running the API
To run the API in development mode, use the following command:
```bash
bun run dev # Will start a development server
```

### Production Server
To run the API in production, you need to set the `NODE_ENV` variable in your `.env` file:
```env
# ... rest of your env
NODE_ENV=production
```

Then, use the following command to start the production server:
```bash
bun run start # Will start a production server
```

The API will be accessible on port 3000 by default.

## Docker Installation

Prefer Docker? Here's how to run the API using Docker:

### Requirements
- [Docker](https://www.docker.com/)  [![Docker](https://img.shields.io/badge/docker-%230db7ed.svg?style=for-the-badge&logo=docker&logoColor=white)](https://www.docker.com/)

### Installation
First, clone the repository:
```bash
git clone https://github.com/shimizudev/hentai-api.git
```

Then, build the Docker image:
```bash
cd hentai-api
docker build -t hentai-api .
```

### Configuration
Create a `.env` file in the root directory of the project and add the following variables:
```bash
MONGODB_URL=mongodb://localhost:27017/hentai-api
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_ADMIN_IDS=123456789
```
**Note:** You can also pass these environment variables directly to the `docker run` command.

### Running the API
To run the API using Docker, use the following command:
```bash
docker run -p 3000:3000 -d hentai-api
```
The API will be accessible on port 3000 by default.

## Contributing

Contributions are highly appreciated! If you encounter any issues or have suggestions for improvements, please feel free to open an issue or submit a pull request on the GitHub repository.

## License

This project is licensed under the Apache License 2.0. See the [LICENSE](LICENSE) file for more information.

