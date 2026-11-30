import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";

let clientPromise: Promise<TelegramClient> | undefined;
let uploadQueue: Promise<unknown> = Promise.resolve();

function getConfig() {
  const apiId = Number(process.env.TELEGRAM_USER_API_ID || process.env.API_ID || "");
  const apiHash = process.env.TELEGRAM_USER_API_HASH || process.env.API_HASH || "";
  const session = process.env.TELEGRAM_USER_SESSION || "";
  if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash || !session) {
    throw new Error("Large-file user-session upload is not configured. Set TELEGRAM_USER_API_ID, TELEGRAM_USER_API_HASH and TELEGRAM_USER_SESSION in Heroku Config Vars.");
  }
  return { apiId, apiHash, session };
}

/** Reuse one authorized MTProto connection for all large uploads in this dyno. */
export async function getUserUploader(): Promise<TelegramClient> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const { apiId, apiHash, session } = getConfig();
      const telegramSession = new StringSession(session);
      await telegramSession.load();

      // Do not pin Telegram DCs to hard-coded IP addresses. Telegram rotates
      // DC endpoints; a stale/wrong IPv4 address can answer with transport 404
      // (auth key not found) even though the session itself is valid. Let
      // Teleproto use Telegram's current DC configuration and IPv4 address
      // rotation. IPv6 remains disabled for Heroku's IPv4-only network.
      const client = new TelegramClient(telegramSession, apiId, apiHash, {
        useIPV6: false,
        connectionRetries: 5,
        retryDelay: 1000,
        autoReconnect: true,
        entityCache: { max: 256, ttl: 30 * 60 * 1000 },
      });
      await client.connect();
      if (!(await client.checkAuthorization())) {
        await client.disconnect().catch(() => undefined);
        throw new Error("The Telegram user session is not authorized. Generate a fresh session for the separate upload account.");
      }
      // Populate peer cache for Bot-API-style channel IDs (-100...) from MongoDB.
      await client.getDialogs({ limit: 100 });
      const me = await client.getMe();
      console.log("[mtproto] user-session uploader connected", { id: String((me as any)?.id || ""), username: (me as any)?.username || "no-username" });
      return client;
    })().catch(error => {
      clientPromise = undefined;
      throw error;
    });
  }
  return clientPromise;
}

export async function sendLargeVideoWithUserSession(args: {
  chatId: string;
  file: string;
  caption: string;
  thumbnail?: string;
  onProgress: (current: number, total: number) => void;
}) {
  const task = uploadQueue.then(async () => {
    const client = await getUserUploader();
    const entity = await client.getInputEntity(args.chatId);
    return client.sendFile(entity, {
      file: args.file, caption: args.caption, parseMode: "html",
      supportsStreaming: true, workers: 1,
      ...(args.thumbnail ? { thumb: args.thumbnail } : {}),
      progressCallback: (sent: number, total: number) => args.onProgress(Number(sent) || 0, Number(total) || 0),
    });
  });
  // Keep one MTProto upload active at a time on small Heroku dynos.
  uploadQueue = task.then(() => undefined, () => undefined);
  return task;
}
