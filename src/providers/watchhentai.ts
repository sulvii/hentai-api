export type WatchHentaiSearchItem = { title: string; slug: string; poster?: string; episodeCount?: string };
export type WatchHentaiEpisode = { number: number; title: string; slug: string };
export type WatchHentaiSeries = { title: string; slug: string; poster: string; synopsis: string; genres: string[]; episodes: WatchHentaiEpisode[] };
export type WatchHentaiWatch = { title: string; seriesTitle: string; episodeTitle: string; url: string; synopsis: string; seriesPoster: string; thumbnail: string; playerThumbnail: string; genres: string[]; sources: Array<{src:string;type?:string;label:string}> };
function record(value: any): any { return value?.data ?? value; }
function safeSlug(value: string): string { if (!/^[a-zA-Z0-9-]+$/.test(value)) throw new Error("Invalid WatchHentai slug."); return value; }
export class WatchHentai {
  private readonly base: string;
  constructor(base: string) { this.base = base.replace(/\/+$/, ""); }
  private async get(path: string): Promise<any> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(this.base + path, { headers: { accept: "application/json", "user-agent": "hanimenew-telegram-worker/1.0" }, signal: AbortSignal.timeout(20000) });
        if (!response.ok) {
          const error = new Error(`WatchHentai API returned HTTP ${response.status}`);
          // Retry only transient upstream failures; do not loop on missing/invalid slugs.
          if (response.status < 500 && response.status !== 429) throw error;
          lastError = error;
        } else {
          const body = await response.json() as any;
          if (body?.success === false) throw new Error(String(body.error || "WatchHentai API request failed"));
          return record(body);
        }
      } catch (error) {
        lastError = error;
        const message = String(error);
        if (/HTTP 4\\d\\d/.test(message) && !/HTTP 429/.test(message)) throw error;
      }
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1200));
    }
    throw new Error("WatchHentai provider is temporarily unavailable after 3 attempts: " + String(lastError || "unknown upstream error"));
  }
  public qualityScore(label: string): number { return Number(label.match(/(\d{3,4})p/i)?.[1] || 0); }
  private normalizeSeriesRows(data: any): WatchHentaiSearchItem[] {
    const rows = Array.isArray(data) ? data : data.results || data.items || data.series || [];
    return rows.map((x:any)=>({
      title:String(x.title || x.name || ""),
      slug:String(x.slug || x.url || "").split("/").filter(Boolean).pop() || "",
      poster:String(x.poster || x.cover || ""),
      episodeCount:String(x.episodeCount || x.episodes?.length || "")
    })).filter((x:WatchHentaiSearchItem)=>x.title && x.slug && /^[a-zA-Z0-9-]+$/.test(x.slug));
  }
  public async search(query: string): Promise<WatchHentaiSearchItem[]> {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    let searchError: unknown;
    try {
      const data = await this.get("/search?q=" + encodeURIComponent(query));
      const result = this.normalizeSeriesRows(data);
      if (result.length) return result;
    } catch (error) { searchError = error; }
    // The upstream site's search HTML parser can return an empty list even when
    // the title exists. Fall back to its indexed series listing and match locally.
    try {
      const data = await this.get("/series");
      const rows = this.normalizeSeriesRows(data);
      const matched = rows.filter(x => x.title.toLowerCase().includes(normalized) || normalized.includes(x.title.toLowerCase()));
      if (matched.length) return matched.slice(0, 10);
      if (!searchError && rows.length) return rows.slice(0, 10);
    } catch (error) {
      if (searchError) throw new Error("WatchHentai search endpoint failed: " + String(searchError) + "; series fallback failed: " + String(error));
      throw error;
    }
    if (searchError) throw searchError;
    return [];
  }
  public async series(slug: string): Promise<WatchHentaiSeries> {
    const data = await this.get("/series/" + encodeURIComponent(safeSlug(slug)));
    const rows = Array.isArray(data.episodes) ? data.episodes : [];
    return { title:String(data.title || slug), slug, poster:String(data.poster || data.seriesPoster || ""), synopsis:String(data.synopsis || ""), genres:Array.isArray(data.genres) ? data.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [], episodes:rows.map((e:any)=>({number:Number(e.number || 0),title:String(e.title || "Episode"),slug:String(e.url || e.slug || "").split("/").filter(Boolean).pop() || ""})).filter((e:WatchHentaiEpisode)=>e.slug && /^[a-zA-Z0-9-]+$/.test(e.slug)) };
  }
  private normalizeVideoUrl(value: unknown): string {
    if (typeof value !== "string") return "";
    try {
      const url = new URL(value.trim());
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      const host = url.hostname.toLowerCase();
      if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
          /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
          /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) || host === "::1") return "";
      return url.toString();
    } catch { return ""; }
  }
  private decodeHtml(value: string): string {
    return value
      .replace(/&amp;/gi, "&").replace(/&#x2f;/gi, "/").replace(/&#x3a;/gi, ":")
      .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
      .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
  }
  private isMediaUrl(value: string, mime = ""): boolean {
    try {
      const url = new URL(value);
      const path = url.pathname.toLowerCase();
      return /\.(mp4|m3u8|mpd|webm|mkv|mov|ts)$/i.test(path) ||
        /^video\//i.test(mime) || /mpegurl|dash\+xml/i.test(mime);
    } catch { return false; }
  }
  private async scrapeEpisodePage(slug: string): Promise<Array<{src:string;type?:string;label:string}>> {
    const headers = {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
      "referer": "https://watchhentai.net/"
    };
    const pages = [
      "https://watchhentai.net/videos/" + encodeURIComponent(slug) + "/",
      "https://watchhentai.net/download/" + encodeURIComponent(slug) + "/"
    ];
    const found: Array<{src:string;type?:string;label:string}> = [];
    const seen = new Set<string>();
    const addMedia = (rawValue: unknown, label: string, mime = "") => {
      if (typeof rawValue !== "string" || !rawValue.trim()) return;
      let raw = this.decodeHtml(rawValue.trim());
      for (let i=0; i<3; i++) {
        try { const decoded=decodeURIComponent(raw); if(decoded===raw) break; raw=decoded; }
        catch { break; }
      }
      const src = this.normalizeVideoUrl(raw);
      if (!src || !this.isMediaUrl(src,mime) || seen.has(src)) return;
      seen.add(src);
      const path = new URL(src).pathname.toLowerCase();
      found.push({src,type:mime || (path.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4"),label});
    };
    const pageErrors: string[] = [];
    for (const pageUrl of pages) {
      let html = "";
      try {
        const response = await fetch(pageUrl,{headers,signal:AbortSignal.timeout(20000),redirect:"follow"});
        if (!response.ok) { pageErrors.push(new URL(pageUrl).pathname+" HTTP "+response.status); continue; }
        html = await response.text();
      } catch (error) { pageErrors.push(new URL(pageUrl).pathname+" "+String(error).slice(0,140)); continue; }

      // Extract iframe/media attributes regardless of their order or quote style.
      const tags = html.match(/<(?:iframe|video|source|embed)\b[^>]*>/gi) || [];
      const playerPages: string[] = [];
      for (const tag of tags) {
        const attrs = ["src","data-src","data-litespeed-src","data-lazy-src","data-url","data-iframe-src","data-player","href"];
        for (const attr of attrs) {
          // Parse HTML attributes without a quote-heavy dynamic string regex.
          const attrPattern = /([^\s=]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\')/g;
          let m: RegExpExecArray | null = null;
          for (const candidate of tag.matchAll(attrPattern)) {
            if (candidate[1].toLowerCase() === attr) {
              m = [candidate[0], "", candidate[2] ?? candidate[3] ?? ""] as unknown as RegExpExecArray;
              break;
            }
          }
          if (!m) continue;
          const value = this.decodeHtml(m[2]);
          let candidate = "";
          try { candidate = new URL(value,pageUrl).toString(); } catch { continue; }
          try {
            const player = new URL(candidate);
            const embedded = player.searchParams.get("source");
            if (embedded) addMedia(embedded,"Embedded player source","video/mp4");
          } catch { /* invalid player candidate */ }
          if (this.isMediaUrl(candidate)) addMedia(candidate,"Page media source");
          else if (/^https?:/i.test(candidate) && (candidate.includes("/jwplayer/") || candidate.includes("/plyr/") || tag.startsWith("<iframe"))) {
            if (!playerPages.includes(candidate)) playerPages.push(candidate);
          }
        }
      }

      // Some themes store JWPlayer sources directly in inline scripts or JSON-LD.
      const sourceParam = /[?&]source=([^"'<>\s]+)/gi;
      let match: RegExpExecArray | null;
      while ((match=sourceParam.exec(html))!==null) addMedia(match[1],"Page embedded source","video/mp4");
      const filePatterns = [
        /["'](?:file|contentUrl|src)["']\s*:\s*["']([^"']+)["']/gi,
        /\b(?:file|contentUrl)\s*:\s*["']([^"']+)["']/gi
      ];
      for (const pattern of filePatterns) {
        while ((match=pattern.exec(html))!==null) addMedia(match[1],"Inline player source","video/mp4");
      }

      // Download buttons often use onclick instead of href. Extract only real media URLs.
      const buttons = html.match(/<(?:button|a)\b[^>]*(?:onclick|href|data-url|data-download)[^>]*>/gi) || [];
      for (const tag of buttons) {
        const urls = tag.match(/https?:[^"'\s<>]+/gi) || [];
        for (const raw of urls) {
          const cleaned = this.decodeHtml(raw).replace(/[),;]+$/,"");
          addMedia(cleaned,"Download button source");
        }
      }

      // The iframe itself is not a video. Fetch it and inspect its JWPlayer JSON.
      for (const playerUrl of playerPages.slice(0,4)) {
        try {
          const response = await fetch(playerUrl,{headers:{...headers,referer:pageUrl},signal:AbortSignal.timeout(15000),redirect:"follow"});
          if (!response.ok) { pageErrors.push("player HTTP "+response.status); continue; }
          const playerHtml = await response.text();
          const embeddedPattern = /[?&]source=([^"'<>\s]+)/gi;
          while ((match=embeddedPattern.exec(playerUrl+" "+playerHtml))!==null) addMedia(match[1],"JWPlayer CDN source","video/mp4");
          const playerFiles = [
            /["'](?:file|src|contentUrl)["']\s*:\s*["']([^"']+)["']/gi,
            /\b(?:file|contentUrl)\s*:\s*["']([^"']+)["']/gi
          ];
          for (const pattern of playerFiles) {
            while ((match=pattern.exec(playerHtml))!==null) addMedia(match[1],"JWPlayer file source","video/mp4");
          }
        } catch (error) { pageErrors.push("player fetch "+String(error).slice(0,100)); }
      }
    }
    if (!found.length && pageErrors.length) {
      console.warn("[watchhentai] direct page scrape diagnostics:", pageErrors.join(" | "));
    }
    return found;
  }
  private collectVideoSources(payload: any): Array<{src:string;type?:string;label:string}> {
    const found: Array<{src:string;type?:string;label:string}> = [];
    const seen = new Set<string>();
    const add = (candidate: unknown, label="Video source", mime="") => {
      if (typeof candidate !== "string" || !candidate.trim()) return;
      let raw = candidate.trim().replace(/&amp;/g, "&");
      for (let i=0; i<3; i++) {
        try { const decoded = decodeURIComponent(raw); if (decoded === raw) break; raw = decoded; }
        catch { break; }
      }
      const src = this.normalizeVideoUrl(raw);
      if (!src || seen.has(src)) return;
      const url = new URL(src);
      const path = url.pathname.toLowerCase();
      const mediaPath = /\.(mp4|m3u8|mpd|webm|mkv|mov|ts)$/i.test(path);
      const type = String(mime || "").toLowerCase();
      const videoMime = type.startsWith("video/") || /mpegurl|dash\+xml/.test(type) || /^(mp4|m3u8|mpd|hls)$/.test(type);
      // WatchHentai API metadata can incorrectly label its own episode page as
      // video/mp4. Never accept a site page as media based on metadata alone.
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      if (host === "watchhentai.net" && !mediaPath) return;
      if (!mediaPath && !videoMime) return;
      seen.add(src);
      found.push({src, type: type.startsWith("video/") || type.includes("mpegurl") || type.includes("dash+xml")
        ? type : (path.endsWith(".m3u8") || type === "hls" || type === "m3u8"
          ? "application/vnd.apple.mpegurl" : "video/mp4"), label});
    };

    const scan = (value:any, key="", inheritedMime="", depth=0) => {
      if (depth > 8 || value == null) return;
      if (Array.isArray(value)) {
        for (const item of value) scan(item, key, inheritedMime, depth+1);
        return;
      }
      if (typeof value === "object") {
        const localType = String(value.type || value.mimeType || value.mime || inheritedMime || "");
        // Preserve the MIME/type next to src/file/url; the old recursive scan
        // discarded this sibling field and rejected extension-less CDN URLs.
        for (const candidateKey of ["src","file","url","downloadUrl","originalSrc","alternateSrc"]) {
          const candidate = value[candidateKey];
          if (typeof candidate === "string") {
            add(candidate, String(value.label || value.quality || candidateKey), localType);
            // Some APIs return a JWPlayer iframe URL with the actual CDN URL in ?source=.
            let decoded = candidate.replace(/&amp;/g, "&");
            for (let i=0; i<3; i++) {
              try { const next = decodeURIComponent(decoded); if (next === decoded) break; decoded = next; }
              catch { break; }
            }
            try {
              const embedded = new URL(decoded).searchParams.get("source");
              if (embedded) add(embedded, "Embedded CDN source", "video/mp4");
            } catch {
              const match = decoded.match(/[?&]source=([^&]+)/i);
              if (match) add(match[1], "Embedded CDN source", "video/mp4");
            }
          }
        }
        for (const [childKey, child] of Object.entries(value)) {
          if (!["src","file","url","downloadUrl","originalSrc","alternateSrc"].includes(childKey)) {
            scan(child, childKey, localType, depth+1);
          }
        }
        return;
      }
      if (typeof value === "string") {
        const k = key.toLowerCase();
        if (["src","file","url","href","link","downloadurl","originalsrc","alternatesrc"].includes(k)) {
          add(value, key || "Video source", inheritedMime);
        }
      }
    };

    scan(payload);
    // Explicitly inspect the documented WatchHentai response shapes too.
    const player = payload?.player || payload?.data?.player;
    if (player) {
      add(player.src, "Watch API player source", player.type || "mp4");
      for (const source of Array.isArray(player.sources) ? player.sources : []) {
        add(source?.src, String(source?.label || "Watch API quality source"), String(source?.type || "video/mp4"));
      }
    }
    const download = payload?.download || payload?.data?.download;
    for (const source of Array.isArray(download?.sources) ? download.sources : []) {
      // /api/download can return a host's landing/download page (for example,
      // an XUpload page), not the media file. Do not label it video/mp4 unless
      // the API explicitly supplies a video MIME/type; extension-based URLs
      // are still accepted by add().
      const explicitType = String(source?.type || source?.mimeType || "");
      add(source?.url || source?.src, String(source?.label || source?.host || "Download source"), explicitType);
    }
    return found;
  }
  public async watch(slug: string): Promise<WatchHentaiWatch> {
    const safe = safeSlug(slug);
    let data: any = {};
    let watchError: unknown;
    try { data = await this.get("/watch/" + encodeURIComponent(safe)); }
    catch (error) { watchError = error; }

    let sources = this.collectVideoSources(data);
    let download: any = {};
    let downloadError: unknown;
    if (!sources.length) {
      try {
        download = await this.get("/download/" + encodeURIComponent(safe));
        sources = this.collectVideoSources(download);
      } catch (error) { downloadError = error; }
    }
    // The public API parser can miss the site's iframe when attributes are
    // ordered differently or use src rather than data-litespeed-src. Scrape
    // the canonical episode/download pages directly as an independent fallback.
    let directScrapeError: unknown;
    if (!sources.length) {
      try { sources = await this.scrapeEpisodePage(safe); }
      catch (error) { directScrapeError = error; }
    }
    if (!sources.length) {
      const keys = (value:any) => value && typeof value === "object" ? Object.keys(value).join(",") : typeof value;
      throw new Error(
        "No downloadable video URL found. Watch API fields=["+keys(data)+
        "], player fields=["+keys(data?.player)+"], download fields=["+keys(download)+
        "]. "+(watchError ? "watch API: "+String(watchError)+". " : "")+
        (downloadError ? "download API: "+String(downloadError)+". " : "")+
        (directScrapeError ? "direct page scrape: "+String(directScrapeError) : "The episode page exposed no direct media URL or downloadable source.")
      );
    }
    const meta = Object.keys(data || {}).length ? data : download;
    const player = meta.player || {};
    const slugSeriesFallback = safe.replace(/-episode-\\d+(?:-id-\\d+)?$/i, "").replace(/-/g, " ").replace(/\\b\\w/g, letter => letter.toUpperCase());
    const suppliedSeriesTitle = String(meta.seriesTitle || "").trim();
    const suppliedTitle = String(meta.title || "").trim();
    const looksLikeSlug = (value: string) => value.toLowerCase() === safe.toLowerCase() || /-episode-\\d+(?:-id-\\d+)?$/i.test(value);
    const seriesTitle = suppliedSeriesTitle && !looksLikeSlug(suppliedSeriesTitle)
      ? suppliedSeriesTitle
      : suppliedTitle && !looksLikeSlug(suppliedTitle) ? suppliedTitle : slugSeriesFallback;
    return {
      title:seriesTitle,
      seriesTitle,
      episodeTitle:String(meta.episodeTitle || ""),
      url:String(meta.url || meta.watchUrl || ""),
      synopsis:String(meta.synopsis || meta.description || ""),
      seriesPoster:String(meta.seriesPoster || ""),
      thumbnail:String(meta.thumbnail || ""),
      playerThumbnail:String(player.thumbnail || ""),
      genres:Array.isArray(meta.genres) ? meta.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [],
      sources
    };
  }
}
