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
  public qualityScore(label: string): number { return Number(label.match(/(\\d{3,4})p/i)?.[1] || 0); }
  public async search(query: string): Promise<WatchHentaiSearchItem[]> {
    const data = await this.get("/search?q=" + encodeURIComponent(query));
    const rows = Array.isArray(data) ? data : data.results || data.items || data.series || [];
    return rows.map((x:any)=>({ title:String(x.title || x.name || ""), slug:String(x.slug || x.url || "").split("/").filter(Boolean).pop() || "", poster:String(x.poster || x.cover || ""), episodeCount:String(x.episodeCount || x.episodes?.length || "") })).filter((x:WatchHentaiSearchItem)=>x.title && x.slug && /^[a-zA-Z0-9-]+$/.test(x.slug));
  }
  public async series(slug: string): Promise<WatchHentaiSeries> {
    const data = await this.get("/series/" + encodeURIComponent(safeSlug(slug)));
    const rows = Array.isArray(data.episodes) ? data.episodes : [];
    return { title:String(data.title || slug), slug, poster:String(data.poster || data.seriesPoster || ""), synopsis:String(data.synopsis || ""), genres:Array.isArray(data.genres) ? data.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [], episodes:rows.map((e:any)=>({number:Number(e.number || 0),title:String(e.title || "Episode"),slug:String(e.url || e.slug || "").split("/").filter(Boolean).pop() || ""})).filter((e:WatchHentaiEpisode)=>e.slug && /^[a-zA-Z0-9-]+$/.test(e.slug)) };
  }
  public async watch(slug: string): Promise<WatchHentaiWatch> {
    const data = await this.get("/watch/" + encodeURIComponent(safeSlug(slug)));
    const player = data.player || {};
    const sources = Array.isArray(player.sources) ? player.sources : [];
    const direct = sources.length ? sources : (player.src ? [{src:player.src,type:player.type || "video/mp4",label:"Default"}] : []);
    const cleanSources = direct.filter((s:any)=>typeof s.src === "string" && /^https:\/\//i.test(s.src)).map((s:any)=>({src:s.src,type:String(s.type || "video/mp4"),label:String(s.label || "Default")}));
    if (!cleanSources.length) throw new Error("WatchHentai episode has no direct HTTPS video source.");
    return { title:String(data.title || slug), seriesTitle:String(data.seriesTitle || data.title || slug), episodeTitle:String(data.episodeTitle || ""), url:String(data.url || ""), synopsis:String(data.synopsis || ""), seriesPoster:String(data.seriesPoster || ""), thumbnail:String(data.thumbnail || ""), playerThumbnail:String(player.thumbnail || ""), genres:Array.isArray(data.genres) ? data.genres.map((g:any)=>String(g.name || g)).filter(Boolean) : [], sources:cleanSources };
  }
}
