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
  public async watch(slug: string): Promise<WatchHentaiWatch> {
    const safe = safeSlug(slug);
    let data: any = {};
    let watchError: unknown;
    try { data = await this.get("/watch/" + encodeURIComponent(safe)); }
    catch (error) { watchError = error; }
    const player = data.player || {};
    const rawWatchSources = Array.isArray(player.sources) ? player.sources : [];
    const direct = rawWatchSources.length ? rawWatchSources : (player.src ? [{src:player.src,type:player.type || "video/mp4",label:"Default"}] : []);
    let cleanSources = direct.filter((s:any)=>typeof s.src === "string" && /^https:\/\//i.test(s.src)).map((s:any)=>({src:s.src,type:String(s.type || "video/mp4"),label:String(s.label || "Default")}));
    // The streaming player may expose no usable source when its iframe scraper is
    // blocked. The API has a separate download endpoint that extracts CDN links.
    if (!cleanSources.length) {
      const download = await this.get("/download/" + encodeURIComponent(safe));
      const downloads = Array.isArray(download.sources) ? download.sources : [];
      cleanSources = downloads
        .filter((s:any)=>typeof s.url === "string" && /^https:\/\//i.test(s.url))
        .map((s:any)=>({src:s.url,type:"video/mp4",label:String(s.label || s.host || "Download source")}));
      if (!data || !Object.keys(data).length) data = download;
      if (!cleanSources.length) {
        const detail = watchError ? " Watch endpoint: " + String(watchError) : "";
        throw new Error("WatchHentai returned no direct HTTPS stream or download URLs for this episode." + detail);
      }
    }
    return {
      title:String(data.title || slug),
      seriesTitle:String(data.seriesTitle || data.title || slug),
      episodeTitle:String(data.episodeTitle || ""),
      url:String(data.url || data.watchUrl || ""),
      synopsis:String(data.synopsis || data.description || ""),
      seriesPoster:String(data.seriesPoster || ""),
      thumbnail:String(data.thumbnail || ""),
      playerThumbnail:String(player.thumbnail || ""),
      genres:Array.isArray(data.genres) ? data.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [],
      sources:cleanSources
    };
  }
}
