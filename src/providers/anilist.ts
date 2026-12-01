export type AniListAnimeMetadata = {
  title: string;
  synopsis: string;
  poster: string;
  genres: string[];
  year?: number;
  studio?: string;
  totalEpisodes?: number;
  status?: string;
};

const endpoint = "https://graphql.anilist.co";

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function scoreTitle(query: string, candidate: string): number {
  const a = normalize(query), b = normalize(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.94;
  const aw = new Set(a.split(" "));
  const bw = new Set(b.split(" "));
  return 2 * [...aw].filter(x => bw.has(x)).length / (aw.size + bw.size);
}

export class AniList {
  public async findBestMatch(query: string): Promise<AniListAnimeMetadata | undefined> {
    const clean = query.trim().slice(0, 120);
    if (!clean) return undefined;
    const gql = `query ($search: String) {
      Media(search: $search, type: ANIME) {
        title { romaji english native userPreferred }
        description(asHtml: false)
        coverImage { extraLarge large }
        genres
        startDate { year }
        episodes
        status
        studios(isMain: true) { nodes { name } }
      }
    }`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ query: gql, variables: { search: clean } }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("AniList API returned HTTP " + response.status);
    const payload = await response.json() as any;
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      throw new Error("AniList GraphQL request failed: " + String(payload.errors[0]?.message || "unknown error"));
    }
    const media = payload?.data?.Media;
    if (!media?.title) return undefined;
    const titles = [media.title.english, media.title.romaji, media.title.native, media.title.userPreferred].filter((x:any) => typeof x === "string" && x.trim());
    const bestScore = Math.max(0, ...titles.map((title:string) => scoreTitle(clean, title)));
    // Reject weak title matches so an unrelated poster is never attached.
    if (bestScore < 0.58) return undefined;
    const studioNames = Array.isArray(media.studios?.nodes) ? media.studios.nodes.map((x:any) => String(x?.name || "")).filter(Boolean) : [];
    const title = String(media.title.english || media.title.romaji || media.title.userPreferred || clean);
    const status = String(media.status || "").replace(/_/g, " ").replace(/\b\w/g, (x:string) => x.toUpperCase());
    const description = String(media.description || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return {
      title,
      synopsis: description,
      poster: String(media.coverImage?.extraLarge || media.coverImage?.large || ""),
      genres: Array.isArray(media.genres) ? media.genres.filter((x:any) => typeof x === "string") : [],
      ...(Number(media.startDate?.year) > 1900 ? { year: Number(media.startDate.year) } : {}),
      ...(studioNames.length ? { studio: studioNames.slice(0, 2).join(", ") } : {}),
      ...(Number(media.episodes) > 0 ? { totalEpisodes: Number(media.episodes) } : {}),
      ...(status ? { status } : {}),
    };
  }
}
