import { load } from "cheerio";

export interface HentaiOceanSearchItem {
  title: string;
  slug: string;
  url: string;
  thumbnailUrl: string;
  description: string;
  publishedAt: string;
}

export interface HentaiOceanVideoSource {
  url: string;
  mimeType: "video/mp4";
  extension: "mp4";
  headers: Record<string, string>;
  source: "hentaiocean";
}

export default class HentaiOcean {
  private readonly baseUrl = "https://hentaiocean.com";
  private readonly userAgent =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

  private async fetchText(url: string, referer = this.baseUrl + "/"): Promise<string> {
    const response = await fetch(url, {
      headers: {
        "User-Agent": this.userAgent,
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": referer,
      },
      signal: AbortSignal.timeout(20000),
      redirect: "follow",
    });
    if (!response.ok) throw new Error(`HentaiOcean returned HTTP ${response.status}`);
    return response.text();
  }

  private slugFromUrl(url: string): string {
    const parsed = new URL(url, this.baseUrl);
    if (parsed.hostname !== "hentaiocean.com" || !parsed.pathname.startsWith("/watch/")) {
      throw new Error("Invalid HentaiOcean episode URL");
    }
    const slug = parsed.pathname.slice("/watch/".length).replace(/\/$/, "");
    if (!slug || slug.includes("/")) throw new Error("Invalid HentaiOcean episode slug");
    return slug;
  }

  public async search(query: string, page = 1, perPage = 40) {
    const xml = await this.fetchText(this.baseUrl + "/rss.xml");
    const $ = load(xml, { xmlMode: true });
    const normalized = query.trim().toLocaleLowerCase();
    const all: HentaiOceanSearchItem[] = [];
    const seen = new Set<string>();

    $("item").each((_index, element) => {
      const node = $(element);
      const title = node.find("title").first().text().trim();
      const link = node.find("link").first().text().trim();
      if (!title || !link) return;
      let slug: string;
      try { slug = this.slugFromUrl(link); } catch { return; }
      if (seen.has(slug) || (normalized && !title.toLocaleLowerCase().includes(normalized))) return;
      seen.add(slug);
      all.push({
        title,
        slug,
        url: `${this.baseUrl}/watch/${encodeURIComponent(slug)}`,
        thumbnailUrl: `${this.baseUrl}/thumbnail/${encodeURIComponent(slug)}.webp`,
        description: node.find("description").first().text().replace(/<[^>]*>/g, "").trim(),
        publishedAt: node.find("pubDate").first().text().trim(),
      });
    });

    const safePage = Math.max(1, Math.floor(page) || 1);
    const safePerPage = Math.min(40, Math.max(1, Math.floor(perPage) || 40));
    const start = (safePage - 1) * safePerPage;
    return {
      page: safePage,
      perPage: safePerPage,
      total: all.length,
      pages: Math.ceil(all.length / safePerPage),
      results: all.slice(start, start + safePerPage),
    };
  }

  public async getInfo(slugOrUrl: string) {
    const slug = slugOrUrl.startsWith("http")
      ? this.slugFromUrl(slugOrUrl)
      : this.slugFromUrl(`${this.baseUrl}/watch/${slugOrUrl}`);
    const pageUrl = `${this.baseUrl}/watch/${encodeURIComponent(slug)}`;
    const html = await this.fetchText(pageUrl);
    const $ = load(html);
    const title = $("h1").first().text().trim() || $("meta[property='og:title']").attr("content") || slug;
    const description = $("meta[name='description']").attr("content") ||
      $("meta[property='og:description']").attr("content") || "";
    const posterUrl = $("meta[property='og:image']").attr("content") ||
      `${this.baseUrl}/thumbnail/${encodeURIComponent(slug)}.webp`;
    return { title, slug, url: pageUrl, description, posterUrl };
  }

  private async loadEmbedData(slug: string): Promise<{ data: any; embedUrl: string }> {
    const embedUrl = `${this.baseUrl}/embed/${encodeURIComponent(slug)}`;
    const html = await this.fetchText(embedUrl, `${this.baseUrl}/watch/${encodeURIComponent(slug)}`);
    const match = html.match(/var\s+jsondata\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i);
    if (!match) throw new Error("HentaiOcean embed did not expose its mirror metadata");
    let data: any;
    try { data = JSON.parse(match[1]); }
    catch { throw new Error("HentaiOcean returned invalid mirror metadata"); }
    return { data, embedUrl };
  }

  public async getSources(slugOrUrl: string): Promise<HentaiOceanVideoSource[]> {
    const slug = slugOrUrl.startsWith("http")
      ? this.slugFromUrl(slugOrUrl)
      : this.slugFromUrl(`${this.baseUrl}/watch/${slugOrUrl}`);
    const pageUrl = `${this.baseUrl}/watch/${encodeURIComponent(slug)}`;
    const html = await this.fetchText(pageUrl);
    const $ = load(html);
    const sources: HentaiOceanVideoSource[] = [];
    const allowedHosts = new Set(["hentaiocean.com", "www.hentaiocean.com", "w1.hentaiocean.com"]);

    // Prefer the site's own Download links. HentaiOcean serves these from w1.
    const candidates = new Set<string>();
    $("a[href]").each((_index, element) => {
      const href = String($(element).attr("href") || "").trim();
      if (!href) return;
      try {
        const parsed = new URL(href, pageUrl);
        if (parsed.protocol === "https:" && allowedHosts.has(parsed.hostname) &&
            parsed.pathname.startsWith("/download/")) {
          candidates.add(parsed.toString());
        }
      } catch { /* Ignore malformed page links. */ }
    });

    // Some pages expose the same download URL in structured/player markup rather than an anchor.
    for (const match of html.matchAll(/https?:\\?\/\\?\/w1\\?\.hentaiocean\\?\.com\\?\/download\\?\/[^"'\\s<>]+/gi)) {
      const raw = match[0].replace(/\\\//g, "/").replace(/&amp;/g, "&");
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "https:" && parsed.hostname === "w1.hentaiocean.com" &&
            parsed.pathname.startsWith("/download/")) candidates.add(parsed.toString());
      } catch { /* Ignore malformed embedded URLs. */ }
    }

    for (const url of candidates) {
      sources.push({
        url,
        mimeType: "video/mp4",
        extension: "mp4",
        headers: {
          "User-Agent": this.userAgent,
          "Referer": pageUrl,
          "Accept": "video/mp4,application/octet-stream;q=0.9,*/*;q=0.5",
        },
        source: "hentaiocean",
      });
    }

    if (!sources.length) {
      throw new Error("HentaiOcean page did not expose an official /download/ MP4 link. No guessed video URL was used.");
    }
    return sources;
  }}
