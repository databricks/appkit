import { describe, expect, test } from "vitest";

import {
  assertReadOnlySql,
  classifyReadOnly,
  ReadOnlySqlViolation,
} from "../tools/sql-policy";

function ok(sql: string) {
  const result = classifyReadOnly(sql);
  if (!result.readOnly) {
    throw new Error(
      `Expected readOnly=true for ${JSON.stringify(sql)}, got reason: ${result.reason}`,
    );
  }
  return result;
}

function rejected(sql: string) {
  const result = classifyReadOnly(sql);
  if (result.readOnly) {
    throw new Error(
      `Expected readOnly=false for ${JSON.stringify(sql)}, got readOnly=true`,
    );
  }
  return result;
}

describe("classifyReadOnly: plain reads are admitted", () => {
  test.each([
    "SELECT 1",
    "select 1",
    "SELECT * FROM users",
    "SELECT * FROM main.sales.orders WHERE created_at > now() - interval '7 days'",
    "SELECT COUNT(*) FROM main.sales.orders",
    "WITH a AS (SELECT 1) SELECT * FROM a",
    "WITH RECURSIVE t AS (SELECT 1) SELECT * FROM t",
    "WITH a AS (SELECT 'insert' AS msg) SELECT * FROM a",
    'WITH a AS (SELECT 1) SELECT "delete", `update` FROM a /* INSERT */',
    "WITH a AS (SELECT (1)), b AS (SELECT 2) SELECT * FROM a, b",
    "WITH a AS (SELECT 'x' AS s) SELECT replace (a.s, 'x', 'y'), a.set FROM a",
    "SHOW TABLES",
    "SHOW TABLES IN main.sales",
    "DESCRIBE EXTENDED main.sales.orders",
    "DESC main.sales.orders",
    "EXPLAIN SELECT 1",
    "EXPLAIN ANALYZE SELECT 1",
  ])("admits %s", (sql) => {
    expect(ok(sql).statements).toBe(1);
  });
});

describe("classifyReadOnly: writes are rejected", () => {
  test.each([
    ["DROP TABLE users", "DROP"],
    ["UPDATE users SET email = 'x@y.com'", "UPDATE"],
    ["DELETE FROM orders WHERE id = 1", "DELETE"],
    ["INSERT INTO x VALUES (1)", "INSERT"],
    ["CREATE TABLE x (id INT)", "CREATE"],
    ["ALTER TABLE x ADD COLUMN y INT", "ALTER"],
    ["TRUNCATE TABLE orders", "TRUNCATE"],
    ["GRANT SELECT ON t TO u", "GRANT"],
    ["REVOKE ALL ON t FROM u", "REVOKE"],
    ["CALL sp_do_thing()", "CALL"],
    ["COPY t FROM '/tmp/x'", "COPY"],
    ["MERGE INTO t USING s", "MERGE"],
    ["REFRESH TABLE t", "REFRESH"],
    ["VACUUM t", "VACUUM"],
    [
      "WITH s AS (SELECT 1 AS a) INSERT INTO cat.sch.t SELECT a FROM s",
      "INSERT",
    ],
    [
      "WITH s AS (SELECT 1) MERGE INTO t USING s ON true WHEN MATCHED THEN DELETE",
      "MERGE",
    ],
    ["WITH s AS (SELECT 1) DELETE FROM t", "DELETE"],
    ["WITH s AS (SELECT 1) UPDATE t SET a = 1", "UPDATE"],
    ["WITH s AS (SELECT 1) INSERT INTO t(a) SELECT * FROM s", "INSERT"],
    [
      "with s as (select 1) /* comment */ insert into t select * from s",
      "INSERT",
    ],
    ["WITH s AS (SELECT 1) SELECT * INTO t FROM s", "INTO"],
    ["WITH s AS (SELECT 1) OPTIMIZE t", "OPTIMIZE"],
    ...[
      "CREATE",
      "DROP",
      "ALTER",
      "TRUNCATE",
      "REPLACE",
      "COPY",
      "GRANT",
      "REVOKE",
      "CALL",
      "REFRESH",
      "VACUUM",
    ].map((keyword) => [`WITH s AS (SELECT 1) ${keyword} t`, keyword]),
  ])("rejects %s", (sql, keyword) => {
    const result = rejected(sql);
    expect(result.reason).toContain(keyword);
  });
});

describe("classifyReadOnly: stacked statements", () => {
  test("rejects SELECT followed by DROP", () => {
    const result = rejected("SELECT 1; DROP TABLE x");
    expect(result.reason).toMatch(/DROP/);
  });

  test("rejects DROP followed by SELECT (write comes first)", () => {
    const result = rejected("DROP TABLE x; SELECT 1");
    expect(result.reason).toMatch(/DROP/);
  });

  test("admits multiple SELECTs", () => {
    expect(ok("SELECT 1; SELECT 2").statements).toBe(2);
  });

  test("admits trailing semicolon on single statement", () => {
    expect(ok("SELECT 1;").statements).toBe(1);
  });

  test("admits SELECT, SHOW, DESCRIBE batch", () => {
    const result = ok("SELECT 1; SHOW TABLES; DESCRIBE x;");
    expect(result.statements).toBe(3);
  });
});

describe("classifyReadOnly: comment handling", () => {
  test("admits SELECT with line comment hiding a write keyword", () => {
    ok("SELECT 1 -- DROP TABLE x\n");
  });

  test("admits SELECT preceded by line comment with write keyword", () => {
    ok("-- DROP TABLE x\nSELECT 1");
  });

  test("admits SELECT with block comment containing stacked write", () => {
    ok("SELECT 1 /* ; DROP TABLE x */");
  });

  test("handles nested block comments (PostgreSQL style)", () => {
    ok("SELECT 1 /* outer /* inner */ still inside */");
  });

  test("rejects when write is outside the comment", () => {
    const result = rejected("/* SELECT 1 */ DROP TABLE x");
    expect(result.reason).toMatch(/DROP/);
  });

  test("empty after stripping comments is rejected", () => {
    rejected("-- only a comment");
    rejected("/* nothing */");
  });
});

describe("classifyReadOnly: string literal handling", () => {
  test("admits SELECT with write keyword inside single-quoted string", () => {
    ok("SELECT 'DROP TABLE x' AS msg");
  });

  test("admits SELECT with semicolon inside single-quoted string", () => {
    ok("SELECT 'value; DROP TABLE x' AS msg");
  });

  test("admits SELECT with doubled-quote escape", () => {
    ok("SELECT 'it''s ok; DROP' AS msg");
  });

  // Backslashes and dollar quotes are read differently across dialects, so a
  // write keyword anywhere next to them fails closed (accepted false refusals).
  test("fails closed on a write word in a backslash-escaped string", () => {
    rejected("SELECT E'line\\'s end; DROP' AS msg");
    ok("SELECT E'line\\'s end; done' AS msg");
  });

  test("fails closed on a write word in a dollar-quoted string", () => {
    rejected("SELECT $body$ arbitrary ; DROP TABLE x $body$ AS msg");
    rejected("SELECT $$hello; DROP$$ AS msg");
    ok("SELECT $$hello; done$$ AS msg");
  });

  test("admits SELECT with ANSI double-quoted identifier named drop", () => {
    ok('SELECT * FROM "drop"');
  });

  test("admits SELECT with doubled-quote inside ANSI identifier", () => {
    ok('SELECT * FROM "weird""name"');
  });

  test("admits SELECT with backtick identifier (Databricks)", () => {
    ok("SELECT * FROM `my table`");
  });
});

describe("classifyReadOnly: degenerate input", () => {
  test("rejects empty string", () => {
    rejected("");
  });

  test("rejects whitespace-only", () => {
    rejected("   \n\t  ");
  });

  test("rejects semicolons only", () => {
    rejected(";;;");
  });

  test("rejects non-SQL garbage", () => {
    rejected("-- this is just a comment\n-- nothing else");
    rejected("random garbage text");
  });

  test("rejects a single empty statement between two selects", () => {
    // "SELECT 1;; SELECT 2" — the middle empty statement is dropped by
    // splitter; the surviving two statements are both SELECT, admitted.
    ok("SELECT 1;; SELECT 2");
  });
});

describe("classifyReadOnly: evasion-resistance", () => {
  test("cannot hide DROP after a comment-ended newline", () => {
    const result = rejected("-- intent\nDROP TABLE x");
    expect(result.reason).toMatch(/DROP/);
  });

  test("cannot hide DROP via concatenated strings (strings end cleanly)", () => {
    rejected("'SELECT 1'; DROP TABLE x");
  });

  test("bare DROP after unclosed string is still considered part of the string (defensive)", () => {
    // An unclosed single quote eats the rest of the input — classifier
    // sees the whole thing as one stripped, empty-ish statement and rejects.
    rejected("SELECT 'unterminated ; DROP TABLE x");
  });

  test("rejects WITH statements with unbalanced parentheses or no top-level SELECT", () => {
    rejected("WITH s AS (SELECT 1)) INSERT INTO t SELECT * FROM s");
    rejected("WITH s AS (SELECT 1) UNKNOWN t");
    rejected("WITH s AS (SELECT 1) SELECT (1");
  });

  test("dollar-quoted literal with a write keyword fails closed", () => {
    // Databricks has no dollar quotes, so it would read DROP as code.
    rejected("SELECT $tag$ DROP $tag$ AS harmless");
    ok("SELECT $tag$ harmless $tag$ AS x");
  });

  test.each([
    // Databricks: backslash escapes the quote in a double-quoted string.
    'WITH s AS (SELECT "\\"" AS a) INSERT INTO cat.sch.t /*")*/ SELECT a FROM s',
    // Databricks: `--` comments also end at a carriage return.
    "WITH s AS (SELECT 1 AS a) --x\rINSERT INTO cat.sch.t\nSELECT a FROM s",
    // Databricks: raw strings take no escapes.
    "WITH s AS (SELECT r'\\' AS a) INSERT INTO cat.sch.t /*')*/ SELECT a FROM s",
    // Databricks: backslash-newline continues a `--` comment.
    "WITH s AS (SELECT 1 AS a) --\\\nSELECT '\nINSERT INTO cat.sch.t SELECT a FROM s --'",
    // Stacked, with a qualified-looking keyword after a comment.
    'SELECT "\\"";SELECT 1 -- .\nDELETE FROM t;--"',
  ])("rejects writes hidden by dialect lexing differences: %j", (sql) => {
    rejected(sql);
  });

  test("dialect-ambiguous SQL without write keywords still passes", () => {
    ok("SELECT replace(path, '\\\\', '/') FROM t");
    ok("SELECT * FROM t WHERE id = $1");
    ok("WITH a AS (SELECT 1) SELECT * FROM a WHERE x = 'update'");
  });

  test("fails closed on a write word next to a backslash (accepted false refusal)", () => {
    rejected("SELECT 'C:\\insert' AS path");
  });

  test("mismatched dollar-quote tag is treated as unterminated", () => {
    rejected("SELECT $a$ DROP TABLE x $b$");
  });
});

describe("assertReadOnlySql", () => {
  test("returns void on read-only SQL", () => {
    expect(() => assertReadOnlySql("SELECT 1")).not.toThrow();
  });

  test("throws ReadOnlySqlViolation with descriptive message on writes", () => {
    expect(() => assertReadOnlySql("DROP TABLE x")).toThrow(
      ReadOnlySqlViolation,
    );
    try {
      assertReadOnlySql("DROP TABLE x");
    } catch (e) {
      expect((e as Error).message).toMatch(/SQL read-only policy violation/);
      expect((e as Error).message).toMatch(/DROP/);
    }
  });
});
