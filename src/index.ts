import { Hono } from "hono";
import { HentaiHaven } from "./providers/hentai-haven";
import { Rule34 } from "./providers/rule34";
import { prettyJSON } from "hono/pretty-json";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import Redis from "ioredis";
import { MongoClient, Db, Collection } from "mongodb";
import type { Context } from "hono";
import { serve } from "@hono/node-server";
import { z } from 'zod';
import Hanime from "./providers/hanime";
import HentaiOcean from "./providers/hentai-ocean";
import { SearchResultSchema, VideoSchema } from "./schema/hanime";
import { InfoSchema, SearchAutocompleteSchema } from "./schema/r34";
import { HentaiInfoSchema, HentaiSearchResultSchema, HentaiSourceSchema } from "./schema/hentai-haven";

const redisUrl = process.env.REDIS_URL;
const hasLegacyRedisConfig = Boolean(process.env.REDIS_HOST && process.env.REDIS_PASSWORD);

if (!redisUrl && !hasLegacyRedisConfig) {
  console.error("Missing Redis configuration. Set REDIS_URL (recommended) or both REDIS_HOST and REDIS_PASSWORD.");
  process.exit(1);
}

// Heroku Key-Value Store supplies REDIS_URL as a rediss:// URL and requires TLS.
const redis = redisUrl
  ? new Redis(redisUrl, {
      ...(redisUrl.startsWith("rediss://") ? { tls: { rejectUnauthorized: false } } : {}),
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 1000, 10000),
    })
  : new Redis({
      host: process.env.REDIS_HOST,
      password: process.env.REDIS_PASSWORD,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 1000, 10000),
    });

// Always attach an error listener so connection failures are logged instead of
// becoming unhandled EventEmitter errors. Never print the Redis URL/password.
redis.on("error", (error) => {
  console.error("Redis connection error:", error?.message ?? String(error ?? "Unknown Redis error"));
});
const mongoClient = process.env.MONGODB_URL ? new MongoClient(process.env.MONGODB_URL) : undefined;
let db: Db | undefined;
let apiKeyCollection: Collection | undefined;

const connectToDb = async () => {
  if(mongoClient) {
    await mongoClient.connect();
    db = mongoClient.db();
    apiKeyCollection = db.collection("apiKeys");
  }
};

const app = new Hono();

app.use(cors());
app.use(prettyJSON());
app.use(logger());

app.get("/", (c) => {
  return c.text("Welcome to Hentai API!");
});

const rateLimit = async (c: Context, key: string, limit: number, ttl: number): Promise<Response | void> => {
  const count = await redis.incr(key);
  if (count > limit) {
    return c.json({ error: "Rate limit exceeded" }, 429);
  }
  await redis.expire(key, ttl);
};

const cache = async <T extends object>(c: Context, key: string, fetcher: () => Promise<T>): Promise<Response> => {
  const cached = await redis.get(key);
  if (cached) {
    try {
      const data = JSON.parse(cached) as T;
      if (data === null || data === undefined || Object.keys(data).length === 0 || (Array.isArray(data) && data.length === 0) || (typeof data === 'string' && (data as string).trim() === '')) {
        await redis.del(key);
        const freshData = await fetcher();
        await redis.set(key, JSON.stringify(freshData), 'EX', 3600);
        return c.json(freshData);
      }
      return c.json(data);
    } catch (error) {
      await redis.del(key);
      const freshData = await fetcher();
      await redis.set(key, JSON.stringify(freshData), 'EX', 3600);
      return c.json(freshData);
    }
  }
  const data = await fetcher();
  if (data === null || data === undefined || Object.keys(data).length === 0 || (Array.isArray(data) && data.length === 0) || (typeof data === 'string' && (data as string).trim() === '')) {
    return c.json(data);
  }
  await redis.set(key, JSON.stringify(data), 'EX', 3600);
  return c.json(data);
};

const apiKeyAuth = async (c: Context): Promise<Response | void> => {
  const apiKey = c.req.header("x-api-key")||c.req.query("apiKey");
  if (!apiKey) {
    return undefined;
  }
  const key = await apiKeyCollection?.findOne({ key: apiKey });
  if (!key) {
    return c.json({ error: "Invalid API key" }, 401);
  }
  return undefined;
};

const handleRequest = async <T>(c: Context, provider: any, method: string, schema: z.ZodSchema<any>, ...args: any[]): Promise<Response> => {
  try {
    const apiKeyResult = await apiKeyAuth(c);
    const forwardedFor = c.req.header("x-forwarded-for");
    const clientIp = forwardedFor?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "unknown";
    const limit = apiKeyResult ? 1500 : 15;
    const ttl = 60;
    const rateLimitKey = `${provider.name}-${method}-${clientIp}`;
    const rateLimited = await rateLimit(c, rateLimitKey, limit, ttl);
    if (rateLimited) return rateLimited;

    const key = `${provider.name}-${method}-${JSON.stringify(args)}`;
    return await cache(c, key, async () => {
      const instance = new provider();
      const result = await instance[method](...args);
      return schema.parse(result);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "Unknown error");
    console.error(`Request failed for ${provider?.name ?? "provider"}.${method}:`, message);
    if (error instanceof z.ZodError) {
      return c.json({ error: "Provider returned data in an unexpected format", details: error.issues }, 502);
    }
    if (/HTTP 403/i.test(message)) {
      return c.json({
        error: "The upstream provider denied this detail or stream request. Search metadata may still be available.",
        code: "UPSTREAM_ACCESS_DENIED",
        retryable: false,
      }, 503);
    }
    if (/getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|temporarily unavailable/i.test(message)) {
      return c.json({ error: "HAnime provider is temporarily unreachable. Please retry shortly.", code: "UPSTREAM_UNAVAILABLE", retryable: true }, 503);
    }
    return c.json({ error: "Provider request failed", details: message.slice(0, 300) }, 502);
  }
};

const querySchema = z.string().min(1);
const idSchema = z.string().min(1);

// HAnime.search returns a paginated envelope, not a single SearchResult.
const HanimeSearchPageSchema = z.object({
  results: z.array(SearchResultSchema),
  total: z.number(),
  page: z.number(),
  pages: z.number(),
  next: z.number(),
  previous: z.number(),
  hasNextPage: z.boolean(),
});

app.get("/api/hh/search/:query", async (c) => {
  const query = querySchema.parse(c.req.param("query"));
  return await handleRequest(c, HentaiHaven, "fetchSearchResult", HentaiSearchResultSchema, query);
});

app.get("/api/hh/:id", async (c) => {
  const id = idSchema.parse(c.req.param("id"));
  return await handleRequest(c, HentaiHaven, "fetchInfo", HentaiInfoSchema, id);
});

app.get("/api/hh/sources/:id", async (c) => {
  const id = idSchema.parse(c.req.param("id"));
  return await handleRequest(c, HentaiHaven, "fetchSources", HentaiSourceSchema, id);
});

app.get("/api/r34/autocomplete/:query", async (c) => {
  const query = querySchema.parse(c.req.param("query"));
  console.log(query)
  return await handleRequest(c, Rule34, "fetchSearchAutocomplete", SearchAutocompleteSchema, query);
});

app.get("/api/r34/search/:query", async (c) => {
  const query = querySchema.parse(c.req.param("query"));
  return await handleRequest(c, Rule34, "fetchSearchResult", SearchResultSchema, query);
});

app.get("/api/r34/:id", async (c) => {
  const id = idSchema.parse(c.req.param("id"));
  return await handleRequest(c, Rule34, "fetchInfo", InfoSchema, id);
});

app.get("/api/hanime/search/:query", async (c) => {
    const query = querySchema.parse(c.req.param("query"));

    return await handleRequest(c, Hanime, "search", HanimeSearchPageSchema, query);
});

app.get("/api/hanime/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    return await handleRequest(c, Hanime, "getInfo", VideoSchema, id);
});

app.get("/api/hanime/streams/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    return await handleRequest(c, Hanime, "getEpisode", z.any(), id);
});

// HentaiOcean RSS catalogue, episode metadata, and publicly exposed MP4 mirrors.
app.get("/api/hentaiocean/search/:query", async (c) => {
  const query = c.req.param("query");
  const page = Number(c.req.query("page") || 1);
  const perPage = Number(c.req.query("perPage") || 40);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(perPage) || perPage < 1 || perPage > 40) {
    return c.json({ error: "page must be >= 1 and perPage must be between 1 and 40" }, 400);
  }
  return await handleRequest(c, HentaiOcean, "search", z.any(), query, page, perPage);
});

app.get("/api/hentaiocean/:slug", async (c) => {
  const slug = c.req.param("slug");
  return await handleRequest(c, HentaiOcean, "getInfo", z.any(), slug);
});

app.get("/api/hentaiocean/sources/:slug", async (c) => {
  const slug = c.req.param("slug");
  return await handleRequest(c, HentaiOcean, "getSources", z.array(z.object({
    url: z.string().url(),
    mimeType: z.literal("video/mp4"),
    extension: z.literal("mp4"),
    headers: z.record(z.string(), z.string()),
    source: z.literal("hentaiocean"),
  })), slug);
});

const port = Number(process.env.PORT || 3000);

// Start a real Node.js HTTP listener. Exporting a Bun-style default object
// does not bind a port when this app is launched with tsx on Heroku.
const startServer = async () => {
  try {
    await connectToDb();
    const server = serve({ fetch: app.fetch, port }, (info) => {
      console.log(`HTTP server listening on port ${info.port}`);
    });
    server.on("error", (error) => {
      console.error("HTTP server error:", error?.message ?? String(error));
      process.exit(1);
    });
  } catch (error) {
    console.error("Application startup failed:", error);
    process.exit(1);
  }
};

void startServer();