import Redis from "ioredis";

type TelegramMessage = {
  message_id: number;
  chat: { id: number };
  from?: { id: number };
  text?: string;
  caption?: string;
  video?: unknown;
  document?: unknown;
  animation?: unknown;
};

type TelegramUpdate = { update_id: number; message?: TelegramMessage };

const token = process.env.TELEGRAM_BOT_TOKEN;
const apiBase = (process.env.HANIME_API_URL || "http://localhost:3000").replace(/\/$/, "");
const storageChannel = process.env.STORAGE_CHANNEL_ID;
const adminIds = new Set((process.env.ADMIN_IDS || "").split(",").map(v => v.trim()).filter(Boolean));
const shareTemplate = process.env.FILE_SHARE_START_TEMPLATE ||
  "https://t.me/Orewa_Monkey_D_Kaizuko_Bot?start={token}";
const redisUrl = process.env.REDIS_URL;
const redis = redisUrl ? new Redis(redisUrl) : new Redis({
  host: process.env.REDIS_HOST,
  password: process.env.REDIS_PASSWORD,
  port: Number(process.env.REDIS_PORT || 6379),
  maxRetriesPerRequest: 2,
});
const channels = JSON.parse(process.env.CHANNELS_JSON || "{}") as Record<string, { chatId: string | number; shortenerDomain?: string }>;

if (!token || !storageChannel || adminIds.size === 0 || Object.keys(channels).length === 0) {
  throw new Error("Missing TELEGRAM_BOT_TOKEN, STORAGE_CHANNEL_ID, ADMIN_IDS or CHANNELS_JSON");
}
if (!process.env.REDIS_URL && (!process.env.REDIS_HOST || !process.env.REDIS_PASSWORD)) {
  throw new Error("Configure REDIS_URL or REDIS_HOST and REDIS_PASSWORD for duplicate protection.");
}

const telegram = `https://api.telegram.org/bot${token}`;
let offset = 0;
const pending = new Map<number, { slug: string; channelKey: string }>();

async function tg<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${telegram}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json() as { ok: boolean; result: T; description?: string };
  if (!response.ok || !result.ok) throw new Error(result.description || `Telegram ${method} failed`);
  return result.result;
}

async function say(chatId: number, text: string) {
  return tg("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
}

async function shorten(url: string, domain?: string): Promise<string> {
  const key = process.env.SHORTENER_API_KEY;
  // Shortener is optional during initial testing; publish the direct Telegram deep link.
  if (!key) return url;
  const response = await fetch("https://api.dub.co/links", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ url, domain: domain || process.env.SHORTENER_DOMAIN }),
  });
  const data = await response.json() as { shortLink?: string; error?: string };
  if (!response.ok || !data.shortLink) throw new Error(data.error || "URL shortener request failed");
  return data.shortLink;
}

async function publishMedia(message: TelegramMessage, userId: number) {
  const job = pending.get(userId);
  if (!job) return;
  pending.delete(userId);

  const channel = channels[job.channelKey];
  if (!channel) throw new Error(`Unknown channel key: ${job.channelKey}`);

  const infoResponse = await fetch(`${apiBase}/api/hanime/${encodeURIComponent(job.slug)}`);
  if (!infoResponse.ok) throw new Error(`HAnime API returned HTTP ${infoResponse.status}`);
  const info = await infoResponse.json() as {
    title: string; slug: string; description?: string; posterUrl?: string;
    rating?: number; episodes?: { all?: Array<{ name: string; slug: string }> };
  };

  const duplicateKey = `hanime:published:${job.slug}:${job.channelKey}`;
  const alreadyPublished = await redis.get(duplicateKey);
  if (alreadyPublished) {
    await say(message.chat.id, "This episode is already published in that channel. Duplicate skipped.");
    return;
  }

  const stored = await tg<{ message_id: number }>("copyMessage", {
    chat_id: storageChannel,
    from_chat_id: message.chat.id,
    message_id: message.message_id,
  });

  // The target file-share bot must recognize this token and resolve it to the stored message.
  const shareToken = `${storageChannel.replace("-100", "")}_${stored.message_id}`;
  const rawShareUrl = shareTemplate.replace("{token}", encodeURIComponent(shareToken));
  if (rawShareUrl === shareTemplate) throw new Error("FILE_SHARE_START_TEMPLATE must contain {token}.");

  const shortUrl = await shorten(rawShareUrl, channel.shortenerDomain);
  const episodeName = info.title || job.slug;
  const synopsis = (info.description || "Synopsis unavailable.").slice(0, 700);
  const caption = [
    `<b>${escapeHtml(episodeName)}</b>`,
    `<b>Episode:</b> ${escapeHtml(job.slug)}`,
    `<b>Rating:</b> ${info.rating ?? "N/A"}`,
    "",
    `<blockquote>${escapeHtml(synopsis)}</blockquote>`,
    "",
    `<a href="${escapeHtml(shortUrl)}">▶ Watch / Get Episode</a>`,
  ].join("\n");

  if (info.posterUrl) {
    await tg("sendPhoto", {
      chat_id: channel.chatId,
      photo: info.posterUrl,
      caption,
      parse_mode: "HTML",
    });
  } else {
    await tg("sendMessage", {
      chat_id: channel.chatId,
      text: caption,
      parse_mode: "HTML",
      disable_web_page_preview: false,
    });
  }
  await redis.set(duplicateKey, String(stored.message_id), "EX", 60 * 60 * 24 * 365);
  await say(message.chat.id, `Published ${episodeName} to ${job.channelKey}. Storage message: ${stored.message_id}`);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function handle(message: TelegramMessage) {
  const userId = message.from?.id;
  if (!userId) return;
  if (!adminIds.has(String(userId))) return;

  const text = (message.text || message.caption || "").trim();
  if (text.startsWith("/start") || text === "/help") {
    await say(message.chat.id,
      "HAnime uploader commands:\n/search title — search HAnime metadata\n/publish SLUG CHANNEL_KEY — then send the authorized episode video/document in your next message.");
    return;
  }
  if (text.startsWith("/search ")) {
    const query = text.slice(8).trim();
    const response = await fetch(`${apiBase}/api/hanime/search/${encodeURIComponent(query)}`);
    if (!response.ok) throw new Error(`HAnime API returned HTTP ${response.status}`);
    const data = await response.json() as { results?: Array<{ name: string; slug: string; id: number }> };
    const results = data.results || [];
    await say(message.chat.id, results.length
      ? results.slice(0, 8).map(item => `• ${item.name}\n  slug: ${item.slug}`).join("\n")
      : "No results found.");
    return;
  }
  if (text.startsWith("/publish ")) {
    const [, slug, channelKey] = text.split(/\s+/);
    if (!slug || !channelKey || !channels[channelKey]) {
      await say(message.chat.id, "Usage: /publish SLUG CHANNEL_KEY\nChannel keys: " + Object.keys(channels).join(", "));
      return;
    }
    pending.set(userId, { slug, channelKey });
    await say(message.chat.id, `Now send the authorized episode video or document for ${slug}. It will be copied to storage and a channel card will be posted.`);
    return;
  }
  if (pending.has(userId) && (message.video || message.document || message.animation)) {
    await publishMedia(message, userId);
  }
}

async function main() {
  console.log("HAnime Telegram worker started; polling Telegram.");
  while (true) {
    try {
      const updates = await tg<TelegramUpdate[]>("getUpdates", {
        offset, timeout: 30, allowed_updates: ["message"],
      });
      for (const update of updates) {
        offset = update.update_id + 1;
        if (update.message) {
          try { await handle(update.message); }
          catch (error) {
            console.error("Update failed:", error);
            await say(update.message.chat.id, `Upload failed: ${error instanceof Error ? error.message : "unknown error"}`);
          }
        }
      }
    } catch (error) {
      console.error("Polling error:", error);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

main();
