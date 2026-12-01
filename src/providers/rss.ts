import Parser from "rss-parser";

export type NormalizedRssItem = {
  id: string;
  feed: string;
  title: string;
  link: string;
  publishedAt: string | null;
  summary: string;
};

const parser = new Parser({
  timeout: 10000,
  maxRedirects: 3,
  headers: { "User-Agent": "hanimenew-rss-reader/1.0", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
});

function configuredFeeds(): string[] {
  const raw = process.env.RSS_FEED_URLS || "";
  let values: string[];
  try {
    const parsed = JSON.parse(raw);
    values = Array.isArray(parsed) ? parsed.map(String) : raw.split(",");
  } catch {
    values = raw.split(",");
  }
  return [...new Set(values.map(value => value.trim()).filter(Boolean))].slice(0, 10);
}

function validateFeedUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("RSS feeds must use public HTTPS URLs without embedded credentials.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || host === "::1") {
    throw new Error("Private/local RSS feed URLs are not allowed.");
  }
  return url;
}

export class RssFeeds {
  public list() {
    return configuredFeeds().map((url, index) => ({ id: index + 1, url }));
  }

  public async latest(limit = 30): Promise<NormalizedRssItem[]> {
    const feeds = configuredFeeds();
    if (!feeds.length) {
      throw new Error("No RSS feeds configured. Add public feed URLs to the RSS_FEED_URLS Heroku Config Var (JSON array or comma-separated URLs).");
    }

    const results = await Promise.allSettled(feeds.map(async rawUrl => {
      const url = validateFeedUrl(rawUrl);
      const feed = await parser.parseURL(url.toString());
      return (feed.items || []).map(item => {
        const link = String(item.link || item.guid || "");
        const id = String(item.guid || link || item.title || "");
        const date = item.isoDate || item.pubDate;
        const published = date ? new Date(date) : null;
        return {
          id: id || link,
          feed: String(feed.title || url.hostname),
          title: String(item.title || "Untitled RSS item").slice(0, 300),
          link,
          publishedAt: published && Number.isFinite(published.getTime()) ? published.toISOString() : null,
          summary: String(item.contentSnippet || item.summary || "").replace(/\s+/g, " ").slice(0, 1000),
        } satisfies NormalizedRssItem;
      });
    }));

    const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    const items = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    if (!items.length && failed.length) {
      throw new Error("All configured RSS feeds failed: " + failed.map(item => String(item.reason).slice(0, 180)).join(" | "));
    }

    const unique = new Map<string, NormalizedRssItem>();
    for (const item of items) if (item.id && item.link) unique.set(item.id, item);
    return [...unique.values()]
      .sort((a, b) => Date.parse(b.publishedAt || "") - Date.parse(a.publishedAt || ""))
      .slice(0, Math.max(1, Math.min(100, Math.floor(limit) || 30)));
  }
}
