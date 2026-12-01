export type MALAnimeMetadata = {
  title: string;
  synopsis: string;
  poster: string;
  genres: string[];
  year?: number;
  studio?: string;
  totalEpisodes?: number;
  status?: string;
  type?: string;
  rating?: number;
};

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\\s+/g, " ");
}

function similarity(a: string, b: string): number {
  const left = normalize(a), right = normalize(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.94;
  const aWords = new Set(left.split(" "));
  const bWords = new Set(right.split(" "));
  const intersection = [...aWords].filter(word => bWords.has(word)).length;
  return (2 * intersection) / (aWords.size + bWords.size);
}

function titleCandidates(node: any): string[] {
  const alt = node?.alternative_titles || {};
  return [
    String(node?.title || ""),
    String(alt?.en || ""),
    String(alt?.ja || ""),
    ...(Array.isArray(alt?.synonyms) ? alt.synonyms.map(String) : []),
  ].filter(Boolean);
}

function cleanSynopsis(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\\[nr]/g, " ").replace(/<[^>]*>/g, " ")
    .replace(/\\s+/g, " ").trim();
}

export class MyAnimeList {
  constructor(private readonly clientId: string) {}

  public async findBestMatch(query: string): Promise<MALAnimeMetadata | undefined> {
    const clean = query.trim().slice(0, 120);
    if (!clean) return undefined;

    const url = new URL("https://api.myanimelist.net/v2/anime");
    url.searchParams.set("q", clean);
    url.searchParams.set("limit", "20");
    // MAL hides some adult catalog entries unless the NSFW flag is explicit.
    url.searchParams.set("nsfw", "true");
    // Ask for synopsis in search results as well as the detail request. Some
    // catalog entries return it on one response but omit it on the other.
    url.searchParams.set("fields", "alternative_titles,synopsis");
    const response = await fetch(url, {
      headers: { "X-MAL-CLIENT-ID": this.clientId, "Accept": "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("MyAnimeList search returned HTTP " + response.status);
    const payload = await response.json() as any;
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const candidates = rows.map((row: any) => {
      const node = row?.node || row;
      const score = Math.max(0, ...titleCandidates(node).map(title => similarity(clean, title)));
      return { id: Number(node?.id), score, title: String(node?.title || ""), synopsis: cleanSynopsis(node?.synopsis) };
    }).filter((x: any) => Number.isInteger(x.id) && x.id > 0 && x.score >= 0.68)
      .sort((a: any, b: any) => b.score - a.score);

    const best = candidates[0];
    if (!best) {
      console.warn("[mal] search returned no confident title match", { query: clean, results: rows.length });
      return undefined;
    }

    const detailUrl = new URL("https://api.myanimelist.net/v2/anime/" + best.id);
    detailUrl.searchParams.set("fields", "id,title,main_picture,synopsis,genres,start_date,num_episodes,status,studios,alternative_titles,mean,media_type");
    const detailResponse = await fetch(detailUrl, {
      headers: { "X-MAL-CLIENT-ID": this.clientId, "Accept": "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!detailResponse.ok) throw new Error("MyAnimeList details returned HTTP " + detailResponse.status);
    const anime = await detailResponse.json() as any;

    // MAL's detail endpoint can return an empty synopsis for some entries even
    // when the search result contains it. Use the search result first, then
    // query the same MAL ID through Jikan (a MAL catalogue mirror) as fallback.
    let synopsis = cleanSynopsis(anime?.synopsis) || best.synopsis;
    if (!synopsis) {
      try {
        const mirrorResponse = await fetch("https://api.jikan.moe/v4/anime/" + best.id + "/full", {
          headers: { "Accept": "application/json" },
          signal: AbortSignal.timeout(10000),
        });
        if (mirrorResponse.ok) {
          const mirror = await mirrorResponse.json() as any;
          synopsis = cleanSynopsis(mirror?.data?.synopsis);
        } else {
          console.warn("[mal] synopsis mirror fallback returned HTTP", mirrorResponse.status, "for MAL ID", best.id);
        }
      } catch (error) {
        console.warn("[mal] synopsis mirror fallback failed for MAL ID", best.id, String(error));
      }
    }

    const startYear = Number(String(anime.start_date || "").slice(0, 4));
    const studios = Array.isArray(anime.studios) ? anime.studios.map((x: any) => String(x?.name || "")).filter(Boolean) : [];
    const genres = Array.isArray(anime.genres) ? anime.genres.map((x: any) => String(x?.name || "")).filter(Boolean) : [];
    const poster = String(anime.main_picture?.large || anime.main_picture?.medium || "");
    console.info("[mal] metadata fields resolved", { malId: best.id, hasSynopsis: Boolean(synopsis), synopsisLength: synopsis.length });
    return {
      title: String(anime.title || best.title || clean),
      synopsis,
      poster,
      genres,
      ...(Number.isFinite(startYear) && startYear > 1900 ? { year: startYear } : {}),
      ...(studios.length ? { studio: studios.slice(0, 2).join(", ") } : {}),
      ...(Number(anime.num_episodes) > 0 ? { totalEpisodes: Number(anime.num_episodes) } : {}),
      ...(anime.status ? { status: String(anime.status).replace(/_/g, " ").replace(/\\b\\w/g, (x: string) => x.toUpperCase()) } : {}),
      ...(anime.media_type ? { type: String(anime.media_type).toUpperCase() } : {}),
      ...(Number(anime.mean) > 0 ? { rating: Number(anime.mean) } : {}),
    };
  }
}
