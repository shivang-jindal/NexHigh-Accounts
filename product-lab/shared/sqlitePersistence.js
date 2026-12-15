const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { JsonPersistence } = require('./jsonPersistence');

class SqliteSnapshotDatabase {
  constructor(filePath, { schemaVersion = 1 } = {}) {
    this.filePath = path.resolve(filePath);
    this.schemaVersion = schemaVersion;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.db = new DatabaseSync(this.filePath);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS nex_snapshots (
        name TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        saved_at TEXT NOT NULL,
        payload TEXT NOT NULL
      )`);
  }

  snapshot(name, { legacy = null } = {}) {
    return {
      load: fallback => {
        const row = this.db.prepare('SELECT schema_version, payload FROM nex_snapshots WHERE name = ?').get(name);
        if (row) {
          if (Number(row.schema_version) !== this.schemaVersion) throw new Error(`Unsupported persistence schema: ${row.schema_version}`);
          return JSON.parse(row.payload);
        }
        const old = legacy?.load(null);
        if (old !== null && old !== undefined) {
          this.save(name, old);
          return old;
        }
        return fallback;
      },
      save: data => this.save(name, data),
    };
  }

  save(name, data) {
    const payload = JSON.stringify(data);
    const savedAt = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO nex_snapshots (name, schema_version, saved_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET schema_version=excluded.schema_version,
        saved_at=excluded.saved_at, payload=excluded.payload`).run(name, this.schemaVersion, savedAt, payload);
      this.db.exec('COMMIT');
      this.db.exec('PRAGMA wal_checkpoint(FULL)');
      fs.copyFileSync(this.filePath, `${this.filePath}.bak`);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
  }

  close() { this.db.close(); }
}

function legacyJson(filePath) { return new JsonPersistence(filePath); }

module.exports = { SqliteSnapshotDatabase, legacyJson };
