import sharp from "sharp";
export async function createEpisodeCard(data: {title:string; synopsis?:string; genres?:string[]; poster?:string; episode?:string}, fullPath:string, thumbPath:string): Promise<void> {
  const width=1280, height=720, left=500;
  let poster: Buffer | undefined;
  if (data.poster && data.poster.startsWith("https://")) {
    try { const r=await fetch(data.poster,{signal:AbortSignal.timeout(12000)}); if(r.ok){ const b=Buffer.from(await r.arrayBuffer()); if(b.length>0 && b.length<12*1024*1024) poster=b; } } catch(e) { console.warn("[card] poster fetch failed",String(e)); }
  }
  const esc=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const title=esc(data.title.slice(0,52)); const synopsis=esc((data.synopsis||"Episode details").replace(/\\s+/g," ").slice(0,260)); const genres=esc((data.genres||[]).slice(0,6).join(", "));
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#f0f2f6"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><rect x="500" width="780" height="8" fill="#2867bd"/><g font-family="Arial,sans-serif"><text x="550" y="75" font-size="24" font-weight="bold" fill="#151923">ANIME SOUL <tspan fill="#e43d68">/ STREAM</tspan></text><text x="550" y="165" font-size="44" font-weight="bold" fill="#111827">${title}</text><rect x="550" y="215" width="190" height="50" rx="25" fill="#2867bd"/><text x="645" y="248" text-anchor="middle" font-size="21" font-weight="bold" fill="white">SEASON 1</text><rect x="760" y="215" width="220" height="50" rx="25" fill="white" stroke="#111827" stroke-width="2"/><text x="870" y="248" text-anchor="middle" font-size="21" font-weight="bold" fill="#111827">${esc(data.episode||"EPISODE")}</text><text x="550" y="340" font-size="23" fill="#252a34">${synopsis}</text><line x1="550" y1="570" x2="1220" y2="570" stroke="#999"/><text x="550" y="615" font-size="16" font-weight="bold" fill="#667085">GENRES</text><text x="550" y="650" font-size="20" font-weight="bold" fill="#111827">${genres||"Anime"}</text><text x="1020" y="615" font-size="16" font-weight="bold" fill="#667085">STATUS</text><text x="1020" y="650" font-size="20" font-weight="bold" fill="#111827">Releasing</text></g></svg>`;
  let base=sharp({create:{width,height,channels:3,background:"#f0f2f6"}});
  const layers:any[]=[];
  if(poster) layers.push({input:await sharp(poster).rotate().resize(left,height,{fit:"cover"}).jpeg({quality:88}).toBuffer(),left:0,top:0});
  layers.push({input:Buffer.from(svg),left:0,top:0});
  await base.composite(layers).jpeg({quality:88,mozjpeg:true}).toFile(fullPath);
  await sharp(fullPath).resize(320,180,{fit:"cover"}).jpeg({quality:78,mozjpeg:true}).toFile(thumbPath);
}