import { Bot, InputFile } from "grammy";
import { MongoClient } from "mongodb";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import HentaiOcean from "./providers/hentai-ocean";

const token = process.env.TELEGRAM_BOT_TOKEN;
const mongoUrl = process.env.MONGODB_URL;
const admins = new Set((process.env.TELEGRAM_ADMIN_IDS || "").split(",").map(x => x.trim()).filter(Boolean));
const maxBytes = Number(process.env.TELEGRAM_MAX_VIDEO_BYTES || 1900 * 1024 * 1024);
const bot = token ? new Bot(token) : undefined;

if (!token) throw new Error("Missing TELEGRAM_BOT_TOKEN");
if (!mongoUrl) throw new Error("Missing MONGODB_URL (persistent duplicate prevention requires MongoDB)");
if (!admins.size) throw new Error("Set TELEGRAM_ADMIN_IDS to your numeric Telegram user ID(s)");

const client = new MongoClient(mongoUrl);
const provider = new HentaiOcean();
const db = client.db();
const mappings = db.collection<{ slug: string; channelId: string }>("telegram_channel_mappings");
const jobs = db.collection("telegram_upload_jobs");
const logs = db.collection("telegram_upload_logs");

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const log = async (slug: string, event: string, details: Record<string, unknown> = {}) => {
  const entry = { slug, event, details, at: new Date() };
  console.log(JSON.stringify(entry));
  await logs.insertOne(entry);
};
const isAdmin = (ctx: any) => admins.has(String(ctx.from?.id ?? ""));
const retry = async <T>(label: string, task: () => Promise<T>): Promise<T> => {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await task(); }
    catch (error) {
      last = error;
      console.error(label + " attempt " + attempt + " failed:", error);
      if (attempt < 3) await sleep(attempt * 2000);
    }
  }
  throw last;
};

async function downloadVerified(url: string, referer: string, sourceHeaders: Record<string, string> = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !["hentaiocean.com", "www.hentaiocean.com", "w1.hentaiocean.com"].includes(parsed.hostname)) {
    throw new Error("Refusing video URL outside the approved HentaiOcean host");
  }
  const response = await retry("MP4 download", () => fetch(url, {
    headers: { ...sourceHeaders, "User-Agent": sourceHeaders["User-Agent"] || "Mozilla/5.0", "Referer": referer, "Accept": sourceHeaders["Accept"] || "video/mp4,application/octet-stream;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.timeout(120000),
  }));
  if (!response.ok || !response.body) throw new Error("Video server returned HTTP " + response.status);
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (type.includes("text/html") || type.includes("application/json")) throw new Error("Source returned a webpage/API response, not video");
  const length = Number(response.headers.get("content-length") || 0);
  if (length > maxBytes) throw new Error("Video exceeds TELEGRAM_MAX_VIDEO_BYTES");
  const dir = await mkdtemp(join(tmpdir(), "hanimenew-"));
  const file = join(dir, "episode.mp4");
  try {
    await pipeline(Readable.fromWeb(response.body as any), createWriteStream(file));
    const info = await stat(file);
    if (info.size < 1024 * 1024 || info.size > maxBytes) throw new Error("Downloaded file size is invalid: " + info.size);
    const { open } = await import("node:fs/promises");
    const handle = await open(file, "r");
    const header = Buffer.alloc(16);
    await handle.read(header, 0, 16, 0);
    await handle.close();
    if (header.toString("ascii", 4, 8) !== "ftyp") throw new Error("Downloaded file does not have an MP4 ftyp signature");
    return { dir, file, size: info.size };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

async function uploadEpisode(slug: string, requestedBy: number) {
  const mapping = await mappings.findOne({ slug });
  if (!mapping) throw new Error("No destination mapped. Use /map <episode-slug> <channel-id> first.");
  const existing = await jobs.findOne({ slug, status: "completed" });
  if (existing) throw new Error("Already uploaded; duplicate prevented.");
  // Claim the unique slug atomically. Never upsert against a filtered query:
  // that can collide with an existing completed/processing document.
  const prior = await jobs.findOne({ slug });
  if (prior?.status === "completed") throw new Error("Already uploaded; duplicate prevented.");
  if (prior?.status === "processing") throw new Error("This episode is already being processed.");
  if (prior) {
    const reclaimed = await jobs.updateOne(
      { _id: prior._id, status: "failed" },
      { $set: { status: "processing", channelId: mapping.channelId, requestedBy, updatedAt: new Date() } },
    );
    if (reclaimed.modifiedCount !== 1) throw new Error("This episode is already being processed.");
  } else {
    try {
      await jobs.insertOne({ slug, status: "processing", channelId: mapping.channelId, requestedBy, createdAt: new Date(), updatedAt: new Date() });
    } catch (error: any) {
      if (error?.code === 11000) throw new Error("This episode is already being processed.");
      throw error;
    }
  }
  let tempDir: string | undefined;
  try {
    await log(slug, "source_lookup_started");
    const info = await provider.getInfo(slug);
    const sources = await retry("source lookup", () => provider.getSources(slug));
    let uploaded = false;
    let lastError: unknown;
    for (const source of sources) {
      try {
        const downloaded = await downloadVerified(source.url, info.url, source.headers);
        tempDir = downloaded.dir;
        await log(slug, "download_verified", { bytes: downloaded.size, mimeType: source.mimeType });
        await retry("Telegram sendVideo", async () => {
          await bot!.api.sendVideo(mapping.channelId, new InputFile(downloaded.file), {
            caption: info.title.slice(0, 900),
            supports_streaming: true,
          });
        });
        await jobs.updateOne({ slug }, { $set: { status: "completed", completedAt: new Date(), sizeBytes: downloaded.size, title: info.title } });
        await log(slug, "telegram_upload_completed", { channelId: mapping.channelId, bytes: downloaded.size });
        uploaded = true;
        break;
      } catch (error) {
        lastError = error;
        await log(slug, "source_attempt_failed", { message: String(error) });
      } finally {
        if (tempDir) { await rm(tempDir, { recursive: true, force: true }); tempDir = undefined; }
      }
    }
    if (!uploaded) throw lastError || new Error("No working MP4 source");
  } catch (error) {
    await jobs.updateOne({ slug }, { $set: { status: "failed", lastError: String(error), updatedAt: new Date() } });
    await log(slug, "upload_failed", { message: String(error) });
    throw error;
  }
}

bot!.command("start", async ctx => ctx.reply("HAnimeNew Telegram uploader is online. Admin commands: /map, /test, /status."));
bot!.command("map", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("Not authorized.");
  const parts = ctx.match.trim().split(/\s+/);
  if (parts.length !== 2) return ctx.reply("Usage: /map <episode-slug> <channel-id>");
  const [slug, channelId] = parts;
  await mappings.updateOne({ slug }, { $set: { slug, channelId, updatedAt: new Date() } }, { upsert: true });
  await log(slug, "destination_mapped", { channelId });
  return ctx.reply("Mapped " + slug + " to " + channelId);
});
bot!.command("test", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("Not authorized.");
  const slug = ctx.match.trim();
  if (!slug || /\s/.test(slug)) return ctx.reply("Usage: /test <episode-slug>");
  await ctx.reply("Checking source, downloading, validating MP4, then uploading to its mapped channel…");
  try {
    await uploadEpisode(slug, ctx.from.id);
    await ctx.reply("Test upload completed successfully.");
  } catch (error) {
    await ctx.reply("Test upload failed: " + String(error).slice(0, 700));
  }
});
bot!.command("status", async ctx => {
  if (!isAdmin(ctx)) return ctx.reply("Not authorized.");
  const recent = await jobs.find({}).sort({ updatedAt: -1 }).limit(10).toArray();
  return ctx.reply(recent.length ? recent.map(x => String(x.slug) + " — " + String(x.status)).join("\n") : "No upload jobs recorded.");
});

async function main() {
  await client.connect();
  await mappings.createIndex({ slug: 1 }, { unique: true });
  await jobs.createIndex({ slug: 1 }, { unique: true });
  await logs.createIndex({ slug: 1, at: -1 });
  console.log("Telegram uploader starting; automatic uploads are intentionally disabled until a manual test passes.");
  await bot!.start();
}
main().catch(error => { console.error("Telegram worker stopped:", error); process.exit(1); });
