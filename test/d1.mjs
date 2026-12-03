import { DatabaseSync } from "node:sqlite";
// A small stand-in for Cloudflare D1 on top of SQLite, counting queries per test section.
export class D1 {
  constructor() { this.db = new DatabaseSync(":memory:"); this.count = 0; this.calls = 0; this.inBatch = false; }
  prepare(sql) { return new Stmt(this, sql, []); }
  async batch(stmts) { this.calls++; this.inBatch = true; const out = []; try { for (const s of stmts) out.push(await s.run()); } finally { this.inBatch = false; } return out; }
}
class Stmt {
  constructor(d, sql, args) { this.d = d; this.sql = sql; this.args = args; }
  bind(...a) { if (a.length > 100) throw new Error("too many bound parameters: " + a.length); return new Stmt(this.d, this.sql, a.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v))); }
  async first() { this.d.count++; if (!this.d.inBatch) this.d.calls++; const r = this.d.db.prepare(this.sql).get(...this.args); return r === undefined ? null : { ...r }; }
  async all() { this.d.count++; if (!this.d.inBatch) this.d.calls++; return { results: this.d.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })) }; }
  async run() { this.d.count++; if (!this.d.inBatch) this.d.calls++; const i = this.d.db.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: Number(i.changes) } }; }
}
