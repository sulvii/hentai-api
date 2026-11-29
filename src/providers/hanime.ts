import { load } from "cheerio";
import type { SearchResult, VideosManifest } from "../types/hanime";
import type { HanimeResponse } from "../types/hanime";
import type { PaginatedResult } from "../types/r34";

type V11SearchHit = {
  id?: number | string;
  name?: string;
  search_titles?: string | string[];
  titles?: string[];
  slug?: string;
  description?: string;
  views?: number;
  interests?: number;
  poster_url?: string;
  cover_url?: string;
  brand?: string;
  brand_id?: number | string;
  duration_in_ms?: number;
  is_censored?: boolean;
  likes?: number;
  rating?: number;
  dislikes?: number;
  downloads?: number;
  monthly_rank?: number;
  tags?: Array<string | { text?: string }>;
  created_at?: string | number;
  released_at?: string | number;
  created_at_unix?: number;
  released_at_unix?: number;
};

type V11SearchResponse = { data?: V11SearchHit[] } | V11SearchHit[];

export default class Hanime {
  private readonly BASE_URL = "https://hanime.tv";
  // Override this if HAnime changes its public guest API host/path.
  private readonly SEARCH_URL =
    process.env.HANIME_SEARCH_URL || "https://guest.freeanimehentai.net/api/v11/search_hvs";
  private static searchCache: { expiresAt: number; hits: V11SearchHit[] } | undefined;

  public async getRecent(page = 1, perPage = 10): Promise<PaginatedResult<SearchResult>> {
    return this.search("", page, perPage);
  }

  public async search(query: string, page = 1, perPage = 10): Promise<PaginatedResult<SearchResult>> {
    const safePage = Math.max(1, Math.floor(page) || 1);
    const safePerPage = Math.min(50, Math.max(1, Math.floor(perPage) || 10));
    const allHits = await this.fetchSearchHits();
    const normalizedQuery = query.trim().toLocaleLowerCase();

    const filtered = allHits.filter((hit) => {
      if (!normalizedQuery) return true;
      const searchable = [
        hit.name,
        hit.slug,
        hit.description,
        hit.search_titles,
        ...(Array.isArray(hit.search_titles) ? hit.search_titles : []),
        ...(Array.isArray(hit.titles) ? hit.titles : []),
      ].filter(Boolean).join(" ").toLocaleLowerCase();
      return searchable.includes(normalizedQuery);
    });

    filtered.sort((a, b) =>
      Number(b.created_at_unix ?? 0) - Number(a.created_at_unix ?? 0)
    );

    const total = filtered.length;
    const pages = Math.ceil(total / safePerPage);
    const start = (safePage - 1) * safePerPage;

    return {
      pages,
      total,
      previous: safePage > 1 ? safePage - 1 : 0,
      next: safePage + 1,
      hasNextPage: safePage < pages,
      page: safePage,
      results: filtered.slice(start, start + safePerPage).map(mapToSearchResult),
    };
  }

  private async fetchSearchHits(): Promise<V11SearchHit[]> {
    const now = Date.now();
    if (Hanime.searchCache && Hanime.searchCache.expiresAt > now) {
      return Hanime.searchCache.hits;
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(this.SEARCH_URL, {
          method: "GET",
          headers: {
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; HAnimeAPI/1.0)",
            "Referer": "https://hanime.tv/",
          },
          signal: controller.signal,
        });

        if (!response.ok) {
          const detail = (await response.text()).slice(0, 250);
          throw new Error(`HAnime guest search returned HTTP ${response.status}: ${detail}`);
        }

        const payload = await response.json() as V11SearchResponse;
        const hits = Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.data) ? payload.data : null;

        if (!hits) {
          throw new Error("HAnime guest search returned an unsupported response shape.");
        }

        const validHits = hits.filter((hit) =>
          hit && typeof hit === "object" &&
          typeof hit.slug === "string" && typeof hit.name === "string"
        );

        if (hits.length > 0 && validHits.length === 0) {
          throw new Error("HAnime guest search response contained no valid video records.");
        }

        Hanime.searchCache = { hits: validHits, expiresAt: now + 5 * 60 * 1000 };
        return validHits;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        const retryable = /getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|aborted|fetch failed|HTTP 5\d\d/i.test(message);
        if (!retryable || attempt === 3) break;
        await new Promise((resolve) => setTimeout(resolve, attempt * 800));
      } finally {
        clearTimeout(timeout);
      }
    }

    const detail = lastError instanceof Error ? lastError.message : String(lastError ?? "Unknown provider error");
    throw new Error(`HAnime guest search is unavailable after 3 attempts: ${detail}`);
  }

  public async getInfo(slug: string) {
    const path = `/videos/hentai/${encodeURIComponent(slug)}`;
    const response = await fetch(`${this.BASE_URL}${path}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; HAnimeAPI/1.0)" },
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 403) {
      // HAnime may deny its HTML page to hosted API servers. Preserve useful
      // public search metadata rather than failing the entire info endpoint.
      const hit = (await this.fetchSearchHits()).find((item) => item.slug === slug);
      if (hit) {
        const mapped = mapToSearchResult(hit);
        const rawTags = Array.isArray(hit.tags) ? hit.tags : [];
        return {
          title: mapped.name,
          slug: mapped.slug,
          id: mapped.id,
          description: mapped.description,
          views: mapped.views,
          interests: mapped.interests,
          posterUrl: mapped.bannerImage,
          coverUrl: mapped.coverImage,
          brand: mapped.brand,
          durationMs: mapped.durationMs,
          isCensored: mapped.isCensored,
          likes: mapped.likes,
          rating: mapped.rating,
          dislikes: mapped.dislikes,
          downloads: mapped.downloads,
          rankMonthly: mapped.rankMonthly,
          tags: rawTags.map((tag, index) => ({
            id: index + 1,
            text: typeof tag === "string" ? tag : asString(tag?.text),
          })).filter((tag) => tag.text.length > 0),
          createdAt: String(hit.created_at ?? hit.created_at_unix ?? ""),
          releasedAt: String(hit.released_at ?? hit.released_at_unix ?? ""),
          episodes: { next: null, all: [], random: null },
          metadataOnly: true,
          availability: "video_page_blocked",
        };
      }
      throw new Error("HAnime video page returned HTTP 403 and no matching public search metadata was available.");
    }
    if (!response.ok) throw new Error(`HAnime video page returned HTTP ${response.status}`);
    const html = await response.text();
    const $ = load(html);
    const script = $('script:contains("window.__NUXT__")').first().html();
    if (!script) throw new Error("HAnime video page did not contain its metadata payload.");
    const json = JSON.parse(script.replace(/^window\.__NUXT__=/, "").replace(/;\s*$/, "")) as HanimeResponse;
    const videoData = json.state.data.video;

    return {
      title: videoData.hentai_franchise.name,
      slug: videoData.hentai_franchise.slug,
      id: videoData.hentai_video.id,
      description: videoData.hentai_video.description,
      views: videoData.hentai_video.views,
      interests: videoData.hentai_video.interests,
      posterUrl: videoData.hentai_video.poster_url,
      coverUrl: videoData.hentai_video.cover_url,
      brand: { name: videoData.hentai_video.brand, id: videoData.hentai_video.brand_id },
      durationMs: videoData.hentai_video.duration_in_ms,
      isCensored: videoData.hentai_video.is_censored,
      likes: videoData.hentai_video.likes,
      rating: videoData.hentai_video.rating,
      dislikes: videoData.hentai_video.dislikes,
      downloads: videoData.hentai_video.downloads,
      rankMonthly: videoData.hentai_video.monthly_rank,
      tags: videoData.hentai_tags,
      createdAt: videoData.hentai_video.created_at,
      releasedAt: videoData.hentai_video.released_at,
      episodes: {
        next: mapToEpisode(videoData.next_hentai_video),
        all: videoData.hentai_franchise_hentai_videos.map(mapToEpisode),
        random: mapToEpisode(videoData.next_random_hentai_video),
      },
    };
  }

  public async getEpisode(slug: string) {
    const apiUrl = `${this.BASE_URL}/rapi/v7/videos_manifests/${encodeURIComponent(slug)}`;
    const signature = Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 16).toString(16)).join("");
    const response = await fetch(apiUrl, {
      headers: {
        "x-signature": signature,
        "x-time": Math.floor(Date.now() / 1000).toString(),
        "x-signature-version": "web2",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`HAnime manifest returned HTTP ${response.status}`);
    const json = await response.json() as { videos_manifest: VideosManifest };
    const videos = (json.videos_manifest?.servers ?? []).flatMap((server) => server.streams ?? []);
    return videos.map((video) => ({
      id: video.id,
      serverId: video.server_id,
      kind: video.kind,
      extension: video.extension,
      mimeType: video.mime_type,
      width: video.width,
      height: video.height,
      durationInMs: video.duration_in_ms,
      filesizeMbs: video.filesize_mbs,
      filename: video.filename,
      url: video.url,
    })).filter((video) => video.url && video.kind !== "premium_alert");
  }
}

function asNumber(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mapToSearchResult(raw: V11SearchHit): SearchResult {
  const searchTitles = Array.isArray(raw.search_titles)
    ? raw.search_titles
    : typeof raw.search_titles === "string"
      ? raw.search_titles.split(/[,|]/).map((title) => title.trim()).filter(Boolean)
      : [];
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((tag) => typeof tag === "string" ? tag : asString(tag?.text)).filter(Boolean)
    : [];

  return {
    id: asNumber(raw.id),
    name: asString(raw.name),
    titles: Array.isArray(raw.titles) ? raw.titles : searchTitles,
    slug: asString(raw.slug),
    description: asString(raw.description),
    views: asNumber(raw.views),
    interests: asNumber(raw.interests),
    bannerImage: asString(raw.poster_url),
    coverImage: asString(raw.cover_url),
    brand: { name: asString(raw.brand), id: asNumber(raw.brand_id) },
    durationMs: asNumber(raw.duration_in_ms),
    isCensored: Boolean(raw.is_censored),
    likes: asNumber(raw.likes),
    rating: asNumber(raw.rating),
    dislikes: asNumber(raw.dislikes),
    downloads: asNumber(raw.downloads),
    rankMonthly: asNumber(raw.monthly_rank),
    tags,
    createdAt: asNumber(raw.created_at_unix ?? raw.created_at),
    releasedAt: asNumber(raw.released_at_unix ?? raw.released_at),
  };
}

function mapToEpisode(raw: {
  id: number; name: string; slug: string; created_at: string; released_at: string;
  views: number; interests: number; poster_url: string; cover_url: string;
  is_hard_subtitled: boolean; brand: string; duration_in_ms: number;
  is_censored: boolean; rating: number; likes: number; dislikes: number;
  downloads: number; monthly_rank: number; brand_id: string; is_banned_in: string;
  preview_url: null; primary_color: null; created_at_unix: number; released_at_unix: number;
}) {
  return {
    id: raw.id,
    name: raw.name,
    slug: raw.slug,
    views: raw.views,
    interests: raw.interests,
    thumbnailUrl: raw.poster_url,
    coverUrl: raw.cover_url,
    isHardSubtitled: raw.is_hard_subtitled,
    brand: { name: raw.brand, id: raw.brand_id },
    durationMs: raw.duration_in_ms,
    isCensored: raw.is_censored,
    likes: raw.likes,
    rating: raw.rating,
    dislikes: raw.dislikes,
    downloads: raw.downloads,
    rankMonthly: raw.monthly_rank,
    brandId: raw.brand_id,
    isBannedIn: raw.is_banned_in,
    previewUrl: raw.preview_url,
    color: raw.primary_color,
    createdAt: raw.created_at_unix,
    releasedAt: raw.released_at_unix,
  };
}
