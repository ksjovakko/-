const express = require("express");
const multer = require("multer");
const cors = require("cors");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = process.env.PORT || 3456;
const STORAGE_DIR = path.join(process.cwd(), 'storage');
if (!fs.existsSync(STORAGE_DIR)) fs.mkdirSync(STORAGE_DIR, { recursive: true });
const ROOT = STORAGE_DIR;

app.use(cors());
app.use(express.json());

// Serve frontend
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "storage.html"));
});

// Resolve & validate path
function safePath(relativePath) {
  const full = path.resolve(ROOT, relativePath || "");
  if (!full.startsWith(path.resolve(ROOT) + path.sep) && full !== path.resolve(ROOT)) {
    throw new Error("Path traversal denied");
  }
  return full;
}

function guessMime(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  const map = {
    jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", gif:"image/gif",
    svg:"image/svg+xml", webp:"image/webp",
    mp4:"video/mp4", webm:"video/webm", mkv:"video/x-matroska",
    mp3:"audio/mpeg", wav:"audio/wav", flac:"audio/flac", ogg:"audio/ogg",
    pdf:"application/pdf", zip:"application/zip",
    txt:"text/plain", md:"text/markdown", json:"application/json",
    js:"text/javascript", ts:"text/typescript", css:"text/css", html:"text/html",
    csv:"text/csv", xml:"application/xml"
  };
  return map[ext] || "application/octet-stream";
}

// List directory
app.get("/api/files", async (req, res) => {
  try {
    const dir = safePath(req.query.path || "");
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      const item = { name: entry.name, kind: entry.isDirectory() ? "directory" : "file" };
      if (item.kind === "file") {
        try {
          const stat = await fs.promises.stat(path.join(dir, entry.name));
          item.size = stat.size;
          item.lastModified = stat.mtimeMs;
          item.mime = guessMime(entry.name);
        } catch(e) { item.size = 0; item.lastModified = 0; }
      } else {
        try {
          const stat = await fs.promises.stat(path.join(dir, entry.name));
          item.lastModified = stat.mtimeMs;
        } catch(e) { item.lastModified = 0; }
      }
      result.push(item);
    }
    res.json({ path: req.query.path || "", entries: result });
  } catch(e) {
    res.status(404).json({ error: e.message });
  }
});

// Create folder
app.post("/api/folders", async (req, res) => {
  try {
    const dir = safePath(req.body.path || "");
    await fs.promises.mkdir(path.join(dir, req.body.name), { recursive: true });
    res.json({ success: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// Upload
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try { cb(null, safePath(req.body.path || "")); }
    catch(e) { cb(e); }
  },
  filename: (req, file, cb) => {
    // Fix encoding: multer may decode non-ASCII filenames as latin1
    let originalName = file.originalname;
    try { originalName = Buffer.from(originalName, 'latin1').toString('utf8'); } catch(e) {}
    const ext = path.extname(originalName);
    const base = path.basename(originalName, ext);
    const dir = safePath(req.body.path || "");
    let name = originalName;
    let counter = 1;
    while (fs.existsSync(path.join(dir, name))) {
      name = base + " (" + counter + ")" + ext;
      counter++;
    }
    cb(null, name);
  }
});
const upload = multer({ storage, limits: { fileSize: 2 * 1024 * 1024 * 1024 } });

app.post("/api/upload", upload.array("files", 100), (req, res) => {
  res.json({ success: true, files: (req.files || []).map(f => f.filename) });
});

// Delete
app.delete("/api/entries", async (req, res) => {
  try {
    const dir = safePath(req.body.path || "");
    const names = req.body.names || [];
    const recursive = req.body.recursive !== false;
    for (const name of names) {
      const target = path.join(dir, name);
      await fs.promises.rm(target, { recursive, force: true });
    }
    res.json({ success: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// Rename
app.put("/api/entries/rename", async (req, res) => {
  try {
    const dir = safePath(req.body.path || "");
    await fs.promises.rename(
      path.join(dir, req.body.oldName),
      path.join(dir, req.body.newName)
    );
    res.json({ success: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// Download
app.get("/api/download", (req, res) => {
  try {
    const fp = path.join(safePath(req.query.path || ""), req.query.name || "");
    res.download(fp);
  } catch(e) { res.status(404).json({ error: e.message }); }
});

// Preview
app.get("/api/preview", (req, res) => {
  try {
    const fp = path.join(safePath(req.query.path || ""), req.query.name || "");
    const mime = guessMime(req.query.name || "");
    res.setHeader("Content-Type", mime);
    fs.createReadStream(fp).pipe(res);
  } catch(e) { res.status(404).json({ error: e.message }); }
});

// Move
app.post("/api/move", async (req, res) => {
  try {
    const fromDir = safePath(req.body.fromPath || "");
    const toDir = safePath(req.body.toPath || "");
    for (const name of (req.body.names || [])) {
      await fs.promises.rename(
        path.join(fromDir, name),
        path.join(toDir, name)
      );
    }
    res.json({ success: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// Storage stats
app.get("/api/storage", async (req, res) => {
  try {
    const totalSize = await calcDirSize(safePath(""));
    res.json({ totalSize, root: ROOT });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

async function calcDirSize(dirPath) {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        const stat = await fs.promises.stat(path.join(dirPath, entry.name));
        total += stat.size;
      } else if (entry.isDirectory()) {
        total += await calcDirSize(path.join(dirPath, entry.name));
      }
    }
  } catch(e) {}
  return total;
}

// Status
app.get("/api/status", (req, res) => {
  res.json({ root: ROOT, version: "1.0.0" });
});

process.on('uncaughtException', (e) => { console.error('FATAL:', e.message, e.stack); });
process.on('unhandledRejection', (r) => { console.error('REJECTION:', r); });
const server = app.listen(PORT, "0.0.0.0", () => {
server.keepAliveTimeout = 0;
server.headersTimeout = 0;
  console.log(`Storage server: http://localhost:${PORT}`);
  console.log(`Root folder: ${ROOT}`);
});
