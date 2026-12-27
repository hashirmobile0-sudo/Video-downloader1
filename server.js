const express = require("express");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const allowedHosts = ["youtube.com","www.youtube.com","m.youtube.com","youtu.be","music.youtube.com","tiktok.com","www.tiktok.com","vm.tiktok.com","vt.tiktok.com"];
const hits = new Map();

function validVideoUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  return allowedHosts.some(d => host === d || host.endsWith("." + d));
}

app.get("/api/health", (_req,res) => res.json({ok:true, service:"SnapLoad API", platforms:["YouTube","TikTok"]}));

app.get("/api/download", (req,res) => {
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 3) return res.status(429).json({error:"Too many downloads. Wait one minute and try again."});
  recent.push(now); hits.set(ip,recent);

  const url = String(req.query.url || "");
  if (!validVideoUrl(url)) return res.status(400).json({error:"Enter a public YouTube or TikTok video link."});

  const id = crypto.randomBytes(12).toString("hex");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"snapload-"));
  const output = path.join(dir, id + ".%(ext)s");
  const args = ["-m","yt_dlp","--no-playlist","--no-warnings","--no-progress","--max-filesize","500M","-f","best[ext=mp4]/best","--merge-output-format","mp4","-o",output,url];
  const child = spawn("python3", args, { stdio:["ignore","ignore","pipe"] });
  let err = "";
  child.stderr.on("data", chunk => { err += chunk.toString(); if (err.length > 5000) err = err.slice(-5000); });
  let finished = false;
  const cleanup = () => { try { fs.rmSync(dir,{recursive:true,force:true}); } catch {} };
  const timeout = setTimeout(() => { child.kill("SIGKILL"); }, 180000);
  child.on("error", () => { clearTimeout(timeout); cleanup(); if (!res.headersSent) res.status(503).json({error:"Downloader is unavailable. Please try again later."}); });
  child.on("close", code => {
    clearTimeout(timeout);
    if (res.destroyed) return cleanup();
    if (code !== 0) { cleanup(); if (!res.headersSent) res.status(422).json({error:"Could not download this link. It may be unavailable, region-limited, age-restricted, or unsupported."}); return; }
    let files = [];
    try { files = fs.readdirSync(dir).filter(n => !n.endsWith(".part") && !n.endsWith(".ytdl")); } catch {}
    if (!files.length) { cleanup(); return res.status(422).json({error:"No downloadable video file was produced."}); }
    const file = path.join(dir,files[0]);
    res.setHeader("Content-Type","video/mp4");
    res.setHeader("Content-Disposition",'attachment; filename="snapload-video.mp4"');
    const stream = fs.createReadStream(file);
    stream.on("error",cleanup);
    res.on("finish",cleanup);
    res.on("close",cleanup);
    stream.pipe(res);
  });
});

app.use(express.static(PUBLIC_DIR));
app.get("*", (_req,res) => res.sendFile(path.join(PUBLIC_DIR,"index.html")));
app.listen(PORT, () => console.log("SnapLoad running on port " + PORT));
