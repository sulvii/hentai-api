import sharp from "sharp";

type EpisodeCardData = {
  title: string;
  synopsis?: string;
  genres?: string[];
  poster?: string;
  episode?: string;
  season?: string;
  year?: string | number;
  studio?: string;
  totalEpisodes?: string | number;
  status?: string;
  rating?: number;
};

const esc = (value: string) => value
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&apos;");

function wrapWords(value: string, maxChars: number, maxLines: number): string[] {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = word;
    } else line = next;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/[.,;:]?$/, "…");
  }
  return lines;
}

export async function createEpisodeCard(
  data: EpisodeCardData,
  fullPath: string,
  thumbPath: string,
): Promise<void> {
  const width = 1280;
  const height = 720;
  const posterWidth = 500;
  let poster: Buffer | undefined;

  if (data.poster && /^https:\/\//i.test(data.poster)) {
    try {
      const response = await fetch(data.poster, { signal: AbortSignal.timeout(12000) });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 0 && bytes.length < 15 * 1024 * 1024) poster = bytes;
      }
    } catch (error) {
      console.warn("[card] poster fetch failed:", String(error));
    }
  }

  const titleRaw = (data.title || "H-Anime").trim().slice(0, 100);
  // Keep both title placements inside their own safe areas. Two measured lines
  // prevent long titles from colliding with the season/episode banner or header.
  const rightTitleLines = wrapWords(titleRaw, 34, 2);
  const rightLongest = Math.max(1, ...rightTitleLines.map(line => line.length));
  const rightTitleFont = Math.max(25, Math.min(42, Math.floor(650 / (rightLongest * 0.58))));
  const rightTitleSvg = rightTitleLines.map((line, index) =>
    '<text x="552" y="' + (112 + index * 44) + '" text-anchor="start" font-family="Arial,sans-serif" font-size="' + rightTitleFont + '" font-weight="900" fill="#21103e">' + esc(line) + '</text>'
  ).join("");
  const leftTitleLines = wrapWords(titleRaw, 27, 2);
  const leftLongest = Math.max(1, ...leftTitleLines.map(line => line.length));
  const leftTitleFont = Math.max(19, Math.min(32, Math.floor(420 / (leftLongest * 0.60))));
  const leftTitleSvg = leftTitleLines.map((line, index) =>
    '<text x="250" y="' + (555 + index * 34) + '" text-anchor="middle" font-family="Arial,sans-serif" font-size="' + leftTitleFont + '" font-weight="900" font-style="italic" fill="#fff" stroke="#54205f" stroke-width="5" paint-order="stroke">' + esc(line) + '</text>'
  ).join("");
  const season = esc((data.season || "SEASON 1").toUpperCase().slice(0, 18));
  const episode = esc((data.episode || "EPISODE").toUpperCase().slice(0, 20));
  const synopsisRaw = (data.synopsis || "Synopsis unavailable from metadata sources.")
    .replace(/\s+/g, " ").trim().slice(0, 420);
  const synopsisLines = wrapWords(synopsisRaw, 66, 3);
  const synopsisSvg = synopsisLines.map((line, index) =>
    `<text x="552" y="${320 + index * 35}" font-size="23" fill="#17142b">${esc(line)}</text>`
  ).join("");
  const genres = (data.genres || []).map(x => x.trim()).filter(Boolean).slice(0, 4);
  const genreWidths = genres.map(g => Math.min(190, Math.max(104, g.length * 13 + 42)));
  let genreX = 552;
  const genreSvg = genres.map((genre, index) => {
    const w = genreWidths[index];
    const x = genreX;
    genreX += w + 14;
    return `<rect x="${x}" y="630" width="${w}" height="38" rx="19" fill="#7022b8"/><text x="${x + w / 2}" y="655" text-anchor="middle" font-size="17" font-weight="bold" fill="#fff">${esc(genre.slice(0, 16))}</text>`;
  }).join("");

  const episodeNumber = episode.match(/\d+/)?.[0] || episode;
  const year = esc(data.year == null ? "" : String(data.year).slice(0, 8));
  const studio = esc((data.studio || "").slice(0, 24));
  const totalEpisodes = esc(data.totalEpisodes == null ? "" : String(data.totalEpisodes).slice(0, 8));
  const status = esc((data.status || "").slice(0, 18));
  const rating = Number.isFinite(data.rating) && Number(data.rating) > 0 ? Number(data.rating).toFixed(1) + "/10" : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <linearGradient id="panel" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#f4efff"/></linearGradient>
      <linearGradient id="purple" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#5513a8"/><stop offset="1" stop-color="#8c28c7"/></linearGradient>
      <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".78"/></linearGradient>
    </defs>
    <rect x="${posterWidth}" y="0" width="${width - posterWidth}" height="${height}" fill="url(#panel)"/>
    <rect x="${posterWidth}" y="0" width="${width - posterWidth}" height="9" fill="#7622bd"/>
    <rect x="0" y="0" width="${posterWidth}" height="720" fill="#33214c" opacity=".18"/>
    <rect x="30" y="28" width="270" height="54" rx="27" fill="#08070b"/>
    <text x="62" y="64" font-family="Arial,sans-serif" font-size="29" font-weight="900" fill="#fff">H-ANIME</text>
    <text x="190" y="64" font-family="Arial,sans-serif" font-size="25" font-weight="900" fill="#f04b9b">STREAM</text>
    <rect x="0" y="520" width="500" height="200" fill="url(#shade)"/>
    ${leftTitleSvg}
    <rect x="42" y="652" width="416" height="50" rx="8" fill="#100d18" opacity=".72"/>
    <text x="250" y="686" text-anchor="middle" font-family="Arial,sans-serif" font-size="25" font-weight="900" fill="#fff">${season} <tspan fill="#ed55a0">•</tspan> <tspan fill="#ed55a0">${episode}</tspan></text>

    <g font-family="Arial,sans-serif">
      <text x="552" y="67" font-size="24" font-weight="900" fill="#111">H-ANIME <tspan fill="#ed4c98">/ STREAM</tspan></text>
      <text x="1000" y="67" font-size="19" font-weight="bold" fill="#171323">HOME</text>
      <text x="1100" y="67" font-size="19" font-weight="bold" fill="#171323">H-ANIME</text>
      <text x="1210" y="67" text-anchor="end" font-size="19" font-weight="bold" fill="#171323">LIBRARY</text>
      ${rightTitleSvg}
      <rect x="552" y="190" width="670" height="5" rx="3" fill="url(#purple)"/>
      <rect x="552" y="204" width="190" height="52" rx="26" fill="url(#purple)"/>
      <text x="647" y="238" text-anchor="middle" font-size="21" font-weight="900" fill="#fff">${season}</text>
      <rect x="758" y="194" width="230" height="52" rx="26" fill="#fff" stroke="#6220a8" stroke-width="2"/>
      <text x="873" y="228" text-anchor="middle" font-size="21" font-weight="900" fill="#24133d">${episode}</text>
      <rect x="1095" y="190" width="125" height="52" rx="26" fill="#fff" stroke="#7622bd" stroke-width="2"/>
      <text x="1157" y="224" text-anchor="middle" font-size="22" font-weight="900" fill="#7622bd">HD</text>
      <text x="552" y="286" font-size="24" font-weight="900" fill="#7022b8">Synopsis</text>
      ${synopsisSvg}
      <rect x="552" y="420" width="280" height="54" rx="27" fill="url(#purple)"/>
      <text x="692" y="455" text-anchor="middle" font-size="23" font-weight="900" fill="#fff">▶  WATCH NOW</text>
      <circle cx="880" cy="447" r="27" fill="#fff" stroke="#7022b8" stroke-width="2"/>
      <text x="880" y="457" text-anchor="middle" font-size="29" fill="#7022b8">☆</text>
      <rect x="535" y="495" width="690" height="76" rx="16" fill="#f0e9fb" stroke="#e0d3f1"/>
      <line x1="705" y1="506" x2="705" y2="560" stroke="#c8b5dc"/>
      <line x1="895" y1="506" x2="895" y2="560" stroke="#c8b5dc"/>
      <line x1="1065" y1="506" x2="1065" y2="560" stroke="#c8b5dc"/>
      <text x="560" y="526" font-size="16" fill="#5e5270">YEAR</text><text x="560" y="553" font-size="20" font-weight="bold" fill="#171323">${year || "—"}</text>
      <text x="725" y="526" font-size="16" fill="#5e5270">STUDIO</text><text x="725" y="553" font-size="18" font-weight="bold" fill="#171323">${studio.slice(0, 17) || "—"}</text>
      <text x="915" y="526" font-size="16" fill="#5e5270">EPISODES</text><text x="915" y="553" font-size="20" font-weight="bold" fill="#171323">${totalEpisodes || "—"}</text>
      <text x="1085" y="526" font-size="16" fill="#5e5270">STATUS</text><text x="1085" y="553" font-size="18" font-weight="bold" fill="#171323">${status || "—"}</text>\n      <text x="552" y="590" font-size="16" font-weight="bold" fill="#5e5270">${rating ? "RATING " + rating : ""}</text>
      <text x="552" y="610" font-size="22" font-weight="900" fill="#7022b8">◆  Genres</text>
      ${genreSvg}
    </g>
  </svg>`;

  const base = sharp({ create: { width, height, channels: 3, background: "#f4efff" } });
  const layers: sharp.OverlayOptions[] = [];
  if (poster) {
    layers.push({
      input: await sharp(poster).rotate().resize(posterWidth, height, { fit: "cover", position: "centre" }).jpeg({ quality: 90 }).toBuffer(),
      left: 0,
      top: 0,
    });
  } else {
    const fallback = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="720"><defs><linearGradient id="p" x2="1" y2="1"><stop stop-color="#b58bd7"/><stop offset="1" stop-color="#39205b"/></linearGradient></defs><rect width="500" height="720" fill="url(#p)"/><text x="250" y="350" text-anchor="middle" font-family="Arial" font-size="34" font-weight="bold" fill="#fff">H-ANIME</text></svg>`);
    layers.push({ input: fallback, left: 0, top: 0 });
  }
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
  await base.composite(layers).jpeg({ quality: 90, mozjpeg: true }).toFile(fullPath);
  await sharp(fullPath).resize(320, 180, { fit: "cover" }).jpeg({ quality: 82, mozjpeg: true }).toFile(thumbPath);
}
