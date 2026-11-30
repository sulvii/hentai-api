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

      // Some browser-generated StringSessions retain Telegram's IPv6 DC
      // address. Heroku dynos in this app cannot route that IPv6 path
      // (ENETUNREACH). Preserve the account's DC/auth key, but pin its
      // endpoint to the published IPv4 address for that same production DC.
      const ipv4ByDc: Record<number, string> = {
        1: "149.154.175.53",
        2: "149.154.167.51",
        3: "149.154.175.100",
        4: "149.154.167.91",
        5: "91.108.56.130",
      };
      const dcId = telegramSession.dcId;
      const ipv4 = ipv4ByDc[dcId];
      if (!ipv4) {
        throw new Error("Unsupported Telegram data-centre ID in session: " + dcId);
      }
      if (telegramSession.serverAddress.includes(":")) {
        telegramSession.setDC(dcId, ipv4, 443);
        console.log("[mtproto] replaced unreachable IPv6 DC endpoint with IPv4", { dcId });
      }

      const client = new TelegramClient(telegramSession, apiId, apiHash, {
        useIPV6: false,
        connectionRetries: 1,
        autoReconnect: false,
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
