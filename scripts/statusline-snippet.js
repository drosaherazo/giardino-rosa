// Paste into a Node status line script after the input JSON is parsed into `j`.
// Writes the exact context % for Giardino Rosa; writes only when the value changes.
try {
  const c = j.context_window || {};
  if (j.session_id && typeof c.used_percentage === "number") {
    const fs = require("fs"), path = require("path"), os = require("os");
    const dir = path.join(os.homedir(), ".claude", "state", "giardino-rosa");
    const file = path.join(dir, j.session_id + ".json");
    const body = JSON.stringify({ pct: c.used_percentage, window: c.context_window_size });
    let old = "";
    try { old = fs.readFileSync(file, "utf8"); } catch (e) {}
    if (old !== body) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, body); }
  }
} catch (e) {}
