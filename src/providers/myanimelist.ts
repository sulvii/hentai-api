export type MALAnimeMetadata = {
  title: string;
  synopsis: string;
  poster: string;
  genres: string[];
  year?: number;
  studio?: string;
  totalEpisodes?: number;
  status?: string;
};

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function similarity(a: string, b: string): number {
  const left = normalize(a), right = normalize(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.92;
  const aWords = new Set(left.split(" "));
  const bWords = new Set(right.split(" "));
  const intersection = [...aWords].filter(word => bWords.has(word)).length;
  return (2 * intersection) / (aWords.size + bWords.size);
}

export class MyAnimeList {
  constructor(private readonly clientId: string) {}

  public async findBestMatch(query: string): Promise<MALAnimeMetadata | undefined> {
    const clean = query.trim().slice(0, 120);
    if (!clean) return undefined;
    const url = new URL("https://api.myanimelist.net/v2/anime");
    url.searchParams.set("q", clean);
    url.searchParams.set("limit", "10");
    url.searchParams.set("fields", "id,title,main_picture,synopsis,genres,mean,start_date,num_episodes,status,studios,alternative_titles");
    const response = await fetch(url, {
      headers: { "X-MAL-CLIENT-ID": this.clientId, "Accept": "application/json" },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("MyAnimeList API returned HTTP " + response.status);
    const payload = await response.json() as any;
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const candidates = rows.map((row: any) => {
      const node = row?.node || row;
      const alternatives = [
        ...(Array.isArray(node?.alternative_titles?.en) ? node.alternative_titles.en : [node?.alternative_titles?.en]),
        ...(Array.isArray(node?.alternative_titles?.synonyms) ? node.alternative_titles.synonyms : []),
      ].filter((x: any) => typeof x === "string");
      const score = Math.max(similarity(clean, String(node?.title || "")), ...alternatives.map((x: string) => similarity(clean, x)));
      return { node, score };
    }).filter((x: any) => x.score >= 0.72).sort((a: any, b: any) => b.score - a.score);
    const best = candidates[0]?.node;
    if (!best) return undefined;
    const startYear = Number(String(best.start_date || "").slice(0, 4));
    const studios = Array.isArray(best.studios) ? best.studios.map((x: any) => String(x?.name || "")).filter(Boolean) : [];
    const genres = Array.isArray(best.genres) ? best.genres.map((x: any) => String(x?.name || "")).filter(Boolean) : [];
    return {
      title: String(best.title || clean),
      synopsis: String(best.synopsis || "").replace(/\s+/g, " ").trim(),
      poster: String(best.main_picture?.large || best.main_picture?.medium || ""),
      genres,
      ...(Number.isFinite(startYear) && startYear > 1900 ? { year: startYear } : {}),
      ...(studios.length ? { studio: studios.slice(0, 2).join(", ") } : {}),
      ...(Number(best.num_episodes) > 0 ? { totalEpisodes: Number(best.num_episodes) } : {}),
      ...(best.status ? { status: String(best.status).replace(/_/g, " ").replace(/\b\w/g, (x: string) => x.toUpperCase()) } : {}),
    };
  }
}
