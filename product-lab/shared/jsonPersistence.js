const fs = require('node:fs');
const path = require('node:path');

class JsonPersistence {
  constructor(filePath, { schemaVersion = 1 } = {}) {
    this.filePath = path.resolve(filePath);
    this.schemaVersion = schemaVersion;
  }

  load(fallback) {
    if (!fs.existsSync(this.filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    if (parsed.schemaVersion !== this.schemaVersion) throw new Error(`Unsupported persistence schema: ${parsed.schemaVersion}`);
    return parsed.data;
  }

  save(data) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tempPath, JSON.stringify({ schemaVersion: this.schemaVersion, savedAt: new Date().toISOString(), data }, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      if (fs.existsSync(this.filePath)) {
        const backupPath = `${this.filePath}.bak`;
        fs.copyFileSync(this.filePath, backupPath);
      }
      fs.renameSync(tempPath, this.filePath);
    } catch (error) {
      // Windows can reject an atomic replacement when the destination is
      // briefly held by antivirus/indexing/sandbox tooling. The temp file is
      // already fully flushed, so a copy fallback keeps the write durable
      // while preserving the previous snapshot in .bak.
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EEXIST', 'UNKNOWN'].includes(error.code)) {
        try {
          fs.copyFileSync(tempPath, this.filePath);
          fs.rmSync(tempPath, { force: true });
          return;
        } catch (fallbackError) {
          try { fs.rmSync(tempPath, { force: true }); } catch (_) {}
          throw fallbackError;
        }
      }
      try { fs.rmSync(tempPath, { force: true }); } catch (_) {}
      throw error;
    }
  }
}

module.exports = { JsonPersistence };
