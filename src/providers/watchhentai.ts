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
    const response = await fetch(this.base + path, { headers: { accept: "application/json", "user-agent": "hanimenew-telegram-worker/1.0" }, signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error(`WatchHentai API returned HTTP ${response.status}`);
    const body = await response.json() as any;
    if (body?.success === false) throw new Error(String(body.error || "WatchHentai API request failed"));
    return record(body);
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
          /^(127\\.|10\\.|192\\.168\\.|169\\.254\\.|0\\.)/.test(host) ||
          /^172\\.(1[6-9]|2[0-9]|3[01])\\./.test(host) || host === "::1") return "";
      return url.toString();
    } catch { return ""; }
  }
  private collectVideoSources(payload: any): Array<{src:string;type?:string;label:string}> {
    const found: Array<{src:string;type?:string;label:string}> = [];
    const add = (entry:any, fallbackLabel="Download") => {
      const raw = typeof entry === "string" ? entry : entry?.src || entry?.url || entry?.file || entry?.href || entry?.link;
      const src = this.normalizeVideoUrl(raw);
      if (!src) return;
      const url = new URL(src);
      const type = String(typeof entry === "object" ? entry.type || entry.mimeType || "" : "").toLowerCase();
      const path = url.pathname.toLowerCase();
      // Never mistake an embedded player/web page for a downloadable video.
      // Accept only explicit video MIME types or recognizable media-file paths.
      const mediaPath = /\.(mp4|m3u8|mpd|webm|mkv|mov|ts)$/i.test(path);
      const videoMime = type.startsWith("video/") || type.includes("mpegurl") || type.includes("dash+xml");
      if (!mediaPath && !videoMime) return;
      found.push({
        src,
        type: type || (path.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4"),
        label: String(typeof entry === "object" ? entry.label || entry.quality || entry.resolution || entry.host || fallbackLabel : fallbackLabel)
      });
    };
    const containers = [
      payload?.player?.sources, payload?.sources, payload?.downloads,
      payload?.download?.sources, payload?.player?.files, payload?.files
    ];
    for (const list of containers) if (Array.isArray(list)) for (const entry of list) add(entry);
    // player.src is frequently an iframe/player HTML page, not a media stream.
    // It is deliberately excluded unless the API exposes it in a typed source list.
    add(payload?.player?.src, "Player direct source");
    add(payload?.player?.file, "Player file");
    // The API exposes originalSrc as a JWPlayer iframe whose ?source= value
    // is the real CDN media URL. Extract only that parameter, never the iframe.
    const originalPlayer = this.normalizeVideoUrl(payload?.player?.originalSrc);
    if (originalPlayer) {
      try {
        const embedded = new URL(originalPlayer).searchParams.get("source");
        if (embedded) add(decodeURIComponent(embedded), "Embedded direct source");
      } catch { /* malformed player URL is ignored */ }
    }
    add(payload?.src, "Direct source");
    add(payload?.file, "Direct file");
    add(payload?.url, "Direct URL");
    const unique = new Map<string,{src:string;type?:string;label:string}>();
    for (const source of found) unique.set(source.src,source);
    return [...unique.values()];
  }
  public async watch(slug: string): Promise<WatchHentaiWatch> {
    const safe = safeSlug(slug);
    let data: any = {};
    let watchError: unknown;
    try { data = await this.get("/watch/" + encodeURIComponent(safe)); }
    catch (error) { watchError = error; }
    let cleanSources = this.collectVideoSources(data);
    let download: any = {};
    let downloadError: unknown;
    if (!cleanSources.length) {
      try {
        download = await this.get("/download/" + encodeURIComponent(safe));
        cleanSources = this.collectVideoSources(download);
      } catch (error) { downloadError = error; }
    }
    if (!cleanSources.length) {
      const keys = (value:any) => value && typeof value === "object" ? Object.keys(value).join(",") : typeof value;
      throw new Error(
        "WatchHentai API returned no usable HTTP(S) video URLs. " +
        "watch keys=[" + keys(data) + "], player keys=[" + keys(data?.player) + "], " +
        "download keys=[" + keys(download) + "]. " +
        (watchError ? "watch error=" + String(watchError) + ". " : "") +
        (downloadError ? "download error=" + String(downloadError) : "Check whether the source episode has download buttons.")
      );
    }
    const meta = Object.keys(data || {}).length ? data : download;
    const player = meta.player || {};
    return {
      title:String(meta.title || safe),
      seriesTitle:String(meta.seriesTitle || meta.title || safe),
      episodeTitle:String(meta.episodeTitle || ""),
      url:String(meta.url || meta.watchUrl || ""),
      synopsis:String(meta.synopsis || meta.description || ""),
      seriesPoster:String(meta.seriesPoster || ""),
      thumbnail:String(meta.thumbnail || ""),
      playerThumbnail:String(player.thumbnail || ""),
      genres:Array.isArray(meta.genres) ? meta.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [],
      sources:cleanSources
    };
  }
}
