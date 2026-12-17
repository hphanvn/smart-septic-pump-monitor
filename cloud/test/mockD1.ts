import fs from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

class MockD1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: SQLInputValue[] = [];

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]) {
    const normalized = values.map((v) =>
      v === undefined ? null : (v as SQLInputValue)
    );
    return new MockD1PreparedStatement(this.db, this.sql, normalized);
  }

  isQueryStatement(): boolean {
    const trimmed = this.sql.trim().toUpperCase();
    return trimmed.startsWith('SELECT') || trimmed.includes(' RETURNING ');
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>() {
    const stmt = this.db.prepare(this.sql);
    const results = stmt.all(...this.params) as T[];
    return {
      results,
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: results.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  async run() {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: Number(res.changes || 0),
        last_row_id: Number(res.lastInsertRowid || 0),
        changed_db: Number(res.changes || 0) > 0,
        changes: Number(res.changes || 0),
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as Array<Record<string, unknown>>;
    return rows.map((r) => Object.values(r) as T);
  }
}

export function createMockD1(migrationSqlPaths: string | string[]) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const paths = Array.isArray(migrationSqlPaths) ? migrationSqlPaths : [migrationSqlPaths];
  for (const p of paths) {
    sqlite.exec(fs.readFileSync(p, 'utf8'));
  }

  const d1 = {
    prepare(query: string) {
      return new MockD1PreparedStatement(sqlite, query);
    },
    async batch(statements: MockD1PreparedStatement[]) {
      const out = [];
      for (const s of statements) {
        out.push(s.isQueryStatement() ? await s.all() : await s.run());
      }
      return out;
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
    withSession() {
      return d1;
    },
    close() {
      sqlite.close();
    },
  };

  return d1 as unknown as D1Database & { close: () => void };
}
