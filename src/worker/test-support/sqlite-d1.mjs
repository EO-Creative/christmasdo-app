/**
 * A Cloudflare D1-compatible database for tests, backed by node:sqlite (in memory).
 *
 *   import { createTestD1 } from "./test-support/sqlite-d1.mjs";
 *   const DB = createTestD1();               // every migrations/*.sql applied in order
 *   const response = await app.request("/api/parties", init, { DB });
 *   DB.sqlite.prepare("SELECT * FROM parties").all();  // synchronous assertions
 *
 * Implements the subset of the D1 API the Worker uses: prepare(sql)[.bind(...)].first(column?) /
 * all() / raw() / run(), db.batch([...]) (atomic), and db.exec(sql). Results use D1 shapes:
 * `{ success, results, meta: { changes, last_row_id, ... } }`. Foreign keys are enforced, as on D1.
 * Requires Node.js 22.13+ (unflagged node:sqlite).
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const defaultMigrationsDir = new URL("../../../migrations/", import.meta.url);

/** D1's limit on bound parameters per statement; the adapter enforces it so tests catch overruns. */
export const MAX_BOUND_PARAMETERS = 100;

/** Converts a D1 bind value to one node:sqlite accepts (D1 stores booleans as 0/1). */
function toSqliteValue(value) {
	if (value === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
	if (typeof value === "boolean") return value ? 1 : 0;
	return value;
}

/** node:sqlite returns null-prototype rows; tests compare against plain objects. */
const plainRow = (row) => ({ ...row });

class TestD1PreparedStatement {
	#database;
	#sql;
	#values;

	constructor(database, sql, values = []) {
		this.#database = database;
		this.#sql = sql;
		this.#values = values;
	}

	bind(...values) {
		// Like D1: at most 100 bound parameters per statement (use json_each(?) for long lists).
		if (values.length > MAX_BOUND_PARAMETERS) {
			throw new Error(`D1_ERROR: too many SQL variables (${values.length} bound; D1 allows ${MAX_BOUND_PARAMETERS})`);
		}
		return new TestD1PreparedStatement(this.#database, this.#sql, values.map(toSqliteValue));
	}

	/** Runs synchronously and returns a D1Result; shared by run/all/batch. */
	execute() {
		const started = performance.now();
		const statement = this.#database.sqlite.prepare(this.#sql);
		const results = statement.columns().length > 0 ? statement.all(...this.#values).map(plainRow) : [];
		if (statement.columns().length === 0) statement.run(...this.#values);
		const { changes, last_row_id } = this.#database.sqlite
			.prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").get();
		return {
			success: true,
			results,
			meta: {
				duration: performance.now() - started,
				changes,
				last_row_id,
				changed_db: changes > 0,
				rows_read: results.length,
				rows_written: changes,
				size_after: 0,
			},
		};
	}

	async first(column) {
		const [row] = this.execute().results;
		if (!row) return null;
		if (column === undefined) return row;
		if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
		return row[column];
	}

	async all() {
		return this.execute();
	}

	async run() {
		return this.execute();
	}

	async raw(options = {}) {
		const statement = this.#database.sqlite.prepare(this.#sql);
		const rows = statement.all(...this.#values).map((row) => Object.values(row));
		return options.columnNames ? [statement.columns().map((column) => column.name), ...rows] : rows;
	}
}

export class TestD1Database {
	/** The underlying node:sqlite DatabaseSync, for synchronous setup and assertions in tests. */
	sqlite;

	constructor(sqlite) {
		this.sqlite = sqlite;
	}

	prepare(sql) {
		return new TestD1PreparedStatement(this, sql);
	}

	/** Runs every statement in one transaction, rolling back all of them if any fails (like D1). */
	async batch(statements) {
		this.sqlite.exec("BEGIN");
		try {
			const results = statements.map((statement) => statement.execute());
			this.sqlite.exec("COMMIT");
			return results;
		} catch (error) {
			this.sqlite.exec("ROLLBACK");
			throw error;
		}
	}

	async exec(sql) {
		this.sqlite.exec(sql);
		return { count: sql.split(";").filter((part) => part.trim()).length, duration: 0 };
	}
}

/** Applies every `*.sql` file in the migrations directory, in filename order. */
export function applyMigrations(sqlite, migrationsDir = defaultMigrationsDir) {
	const files = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();
	for (const file of files) sqlite.exec(readFileSync(new URL(file, migrationsDir), "utf8"));
	return files;
}

/**
 * Creates a fresh in-memory D1 database with all migrations applied and foreign keys enabled.
 * @param {{ migrationsDir?: URL, migrate?: boolean }} [options]
 */
export function createTestD1({ migrationsDir = defaultMigrationsDir, migrate = true } = {}) {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec("PRAGMA foreign_keys = ON");
	if (migrate) applyMigrations(sqlite, migrationsDir);
	return new TestD1Database(sqlite);
}
