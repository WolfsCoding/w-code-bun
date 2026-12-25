import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { listArchive, openZip } from "./archive";
import { bytesSource } from "./source";
import { columnsOf, openSqlite } from "./sqlite";
import { zip } from "../../../../scripts/fixtures/zip";

test("tables of a database are read without running it", async () => {
  const db = new Database(":memory:");
  db.run(
    'CREATE TABLE people (id INTEGER PRIMARY KEY, "full name" TEXT, /* a, b */ score REAL, photo BLOB)',
  );
  db.run("CREATE TABLE plain (a, b DEFAULT (1 + 2), PRIMARY KEY (a, b)) WITHOUT ROWID");
  const add = db.prepare("INSERT INTO people VALUES (?, ?, ?, ?)");
  db.transaction(() => {
    for (let i = 1; i <= 3000; i++) add.run(i * 2, "Person " + i, i / 4, null);
    add.run(9000, "ü".repeat(20_000), -5, new Uint8Array(5000));
    add.run(9001, null, 2 ** 40, new Uint8Array(1));
  })();
  const { tables } = await openSqlite(bytesSource(db.serialize()));
  expect(tables.map((table) => [table.name, table.columns])).toEqual([
    ["people", ["id", "full name", "score", "photo"]],
    ["plain", ["a", "b"]],
  ]);
  const { rows, more } = await tables[0].rows(5000);
  expect(more).toBeFalse();
  expect(rows).toHaveLength(3002);
  expect(rows[0]).toEqual(["2", "Person 1", "0.25", "NULL"]);
  expect(rows[2999]).toEqual(["6000", "Person 3000", "750", "NULL"]);
  expect(rows[3000]).toEqual(["9000", "ü".repeat(1000) + "…", "-5", "[blob: 5000 bytes]"]);
  expect(rows[3001]).toEqual(["9001", "NULL", String(2 ** 40), "[blob: 1 byte]"]);
  expect(await tables[0].rows(10)).toMatchObject({ more: true, rows: { length: 10 } });
  expect(tables[1].rows(1)).rejects.toThrow("without row IDs");
});
test("a damaged database ends with a message", async () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE t (a)");
  db.run(
    "INSERT INTO t WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000) SELECT i FROM n",
  );
  const bytes = db.serialize();
  // The root of the table is an inner page. Its first child is now the page itself.
  const page = 4096;
  expect(bytes[page]).toBe(5);
  const cell = new DataView(bytes.buffer, bytes.byteOffset).getUint16(page + 12);
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(page + cell, 2);
  const { tables } = await openSqlite(bytesSource(bytes));
  expect(tables[0].rows(10)).rejects.toThrow("damaged");
  expect(openSqlite(bytesSource(new Uint8Array(200)))).rejects.toThrow("not an SQLite database");
});
test("column names survive quotes, constraints and generated columns", () => {
  const sql = `CREATE TABLE "a(b" ([x y] int, \`k\` INTEGER, c text CHECK (c IN ('a,b', ')')), d AS (k * 2), -- no, not one
    CONSTRAINT pk PRIMARY KEY (k), FOREIGN KEY (c) REFERENCES o (id))`;
  expect(columnsOf(sql)).toEqual([
    { name: "x y", key: false, stored: true },
    { name: "k", key: true, stored: true },
    { name: "c", key: false, stored: true },
    { name: "d", key: false, stored: false },
  ]);
});

test("ZIP archives list their files, and only a file that fits is unpacked", async () => {
  const bytes = zip({
    "docs/größe.txt": "hello ".repeat(100),
    "empty/": "",
    "zeros.bin": new Uint8Array(3_000_000),
  });
  const archive = await openZip(bytesSource(bytes));
  expect(archive.entries.map((entry) => [entry.path, entry.size, entry.folder])).toEqual([
    ["docs/größe.txt", 600, false],
    ["empty/", 0, true],
    ["zeros.bin", 3_000_000, false],
  ]);
  expect(new TextDecoder().decode(await archive.read("docs/größe.txt"))).toBe("hello ".repeat(100));
  expect(await archive.read("missing")).toBeUndefined();
  expect(archive.read("zeros.bin", 1024 * 1024)).rejects.toThrow("more than 1 MB");
  expect(openZip(bytesSource(bytes.subarray(0, 100)))).rejects.toThrow("not a ZIP archive");
});
test("TAR archives list their files, packed or not", async () => {
  const long = "deep/".repeat(30) + "file.txt";
  const tar = await new Bun.Archive({ "a.txt": "one", [long]: "two" }).bytes();
  const names = async (bytes: Uint8Array, name: string) =>
    (await listArchive(bytesSource(bytes), name)).map((entry) => [entry.path, entry.size]);
  expect(await names(tar, "x.tar")).toEqual([
    ["a.txt", 3],
    [long, 3],
  ]);
  expect(await names(Bun.gzipSync(tar as Uint8Array<ArrayBuffer>), "x.tgz")).toEqual([
    ["a.txt", 3],
    [long, 3],
  ]);
  expect(await names(Bun.gzipSync(Buffer.from("just text")), "notes.txt.gz")).toEqual([
    ["notes.txt", 9],
  ]);
});
