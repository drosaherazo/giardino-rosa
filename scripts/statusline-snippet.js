// Paste into a Node status line script after the input JSON is parsed into `j`.
// Writes the exact context % and the current model for Giardino Rosa; writes only when they change.
// The model is there from the first refresh, before the first reply; the % comes after the first reply.
try {
  const c = j.context_window || {};
  const model = j.model && j.model.id;
  if (j.session_id && (typeof c.used_percentage === "number" || model)) {
    const fs = require("fs"), path = require("path"), os = require("os");
    const dir = path.join(os.homedir(), ".claude", "state", "giardino-rosa");
    const file = path.join(dir, j.session_id + ".json");
    const body = JSON.stringify({
      pct: typeof c.used_percentage === "number" ? c.used_percentage : undefined,
      window: c.context_window_size,
      model: model || undefined,
    });
    let old = "";
    try { old = fs.readFileSync(file, "utf8"); } catch (e) {}
    if (old !== body) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, body); }
  }
} catch (e) {}
