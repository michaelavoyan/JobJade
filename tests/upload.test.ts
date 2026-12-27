import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { unzipBounded } from "../src/engine/profile/archive.ts";
import { readCv } from "../src/engine/profile/extract.ts";
import {
  CV_ACCEPT,
  CV_EXTENSIONS,
  CV_FORMAT_HINT,
  CV_SIZE_MB,
  MAX_ARCHIVE_ENTRIES,
  MAX_CV_BYTES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_UNCOMPRESSED_BYTES,
  MAX_PROFILE_DOC_ARCHIVE_BYTES,
  safeCvFilename,
} from "../src/shared/upload.ts";

test("upload limits stay consistent and documented", () => {
  assert.equal(CV_SIZE_MB, 12);
  assert.equal(CV_ACCEPT, CV_EXTENSIONS.join(","));
  assert.match(CV_FORMAT_HINT, /\.markdown/);
  assert.ok(MAX_CV_BYTES < MAX_IMPORT_BYTES);
  assert.ok(MAX_PROFILE_DOC_ARCHIVE_BYTES < MAX_IMPORT_UNCOMPRESSED_BYTES);
});

test("unzipBounded filters allowlisted entries and enforces archive limits", () => {
  const archive = zipSync({
    "word/document.xml": strToU8("<w:document>hello</w:document>"),
    "word/media/image1.png": new Uint8Array(10),
  });
  const allowed = new Set(["word/document.xml"]);
  const entries = unzipBounded(archive, allowed, {
    maxEntries: 2,
    maxUncompressedBytes: 1024,
  });
  assert.deepEqual(Object.keys(entries), ["word/document.xml"]);

  assert.throws(
    () => unzipBounded(archive, allowed, { maxEntries: 1, maxUncompressedBytes: 1024 }),
    /too many archive entries/,
  );
  assert.throws(
    () => unzipBounded(archive, allowed, { maxEntries: 2, maxUncompressedBytes: 10 }),
    /archive expands too large/,
  );
  assert.ok(MAX_ARCHIVE_ENTRIES > 2);
});

test("readCv rejects oversized files and excessive DOCX archives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-upload-"));
  try {
    const huge = join(dir, "huge.pdf");
    writeFileSync(huge, Buffer.alloc(MAX_CV_BYTES + 1));
    await assert.rejects(() => readCv(huge), /CV file is too large/);

    const many = join(dir, "many.docx");
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 201; i++) files[`word/part${i}.xml`] = strToU8("x");
    files["word/document.xml"] = strToU8(`<w:document>${"a".repeat(300)}</w:document>`);
    writeFileSync(many, zipSync(files));
    await assert.rejects(() => readCv(many), /too many archive entries/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("safeCvFilename uses the canonical extension list", () => {
  assert.equal(safeCvFilename("CV.PDF")?.ext, ".pdf");
  assert.equal(safeCvFilename("cv.markdown")?.ext, ".markdown");
  assert.equal(safeCvFilename("cv.rm"), null);
  assert.equal(safeCvFilename("bad\nname.docx")?.name, "bad name.docx");
});


test("browser Backend rejects invalid/oversized uploads and imports before storage", async () => {
  const { Backend } = await import("../src/web/api.ts");
  const fake = { running: false } as unknown as InstanceType<typeof Backend>;
  const badName = await Backend.prototype.uploadCv.call(
    fake,
    "malware.exe",
    new Uint8Array([1]),
  );
  assert.equal(badName.status, 400);
  const empty = await Backend.prototype.uploadCv.call(fake, "cv.pdf", new Uint8Array());
  assert.equal(empty.status, 400);
  const tooBig = await Backend.prototype.uploadCv.call(
    fake,
    "cv.pdf",
    new Uint8Array(MAX_CV_BYTES + 1),
  );
  assert.equal(tooBig.status, 413);
  const hugeImport = await Backend.prototype.importBundle.call(
    {} as InstanceType<typeof Backend>,
    new Uint8Array(MAX_IMPORT_BYTES + 1),
  );
  assert.equal(hugeImport.status, 413);
  const badImport = await Backend.prototype.importBundle.call(
    {} as InstanceType<typeof Backend>,
    new Uint8Array([1, 2, 3]),
  );
  assert.equal(badImport.status, 400);
});

test("browser bridge rejects oversized File uploads and imports before posting", async () => {
  const { installBridge } = await import("../src/web/bridge.ts");
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  let posted = 0;
  const worker = { onmessage: null, postMessage: () => { posted += 1; } };
  class FakeFile extends File {
    private readonly fakeSize: number;
    constructor(size: number, name: string) {
      super([], name);
      this.fakeSize = size;
    }
    override get size(): number {
      return this.fakeSize;
    }
  }
  try {
    installBridge(worker as never);
    const hugeImport = await globalThis.fetch("/api/import", {
      method: "POST",
      body: new FakeFile(MAX_IMPORT_BYTES + 1, "backup.zip"),
    });
    assert.equal(hugeImport.status, 413);
    const hugeCv = await globalThis.fetch("/api/cv?name=cv.pdf", {
      method: "POST",
      body: new FakeFile(MAX_CV_BYTES + 1, "cv.pdf"),
    });
    assert.equal(hugeCv.status, 413);
    assert.equal(posted, 0, "rejected files never reach the worker");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.EventSource = realEventSource;
  }
});

test("browser import rejects active runs and reports storage failure without throwing", async () => {
  const { Backend } = await import("../src/web/api.ts");
  const validZip = zipSync({ "jobs.db": new Uint8Array([1, 2, 3]) });
  const active = await Backend.prototype.importBundle.call(
    { running: true, db: { close() {} } } as unknown as InstanceType<typeof Backend>,
    validZip,
  );
  assert.equal(active.status, 409);

  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { configDir, setConfigDir } = await import("../src/engine/util.ts");
  const dir = mkdtempSync(join(tmpdir(), "jobjade-import-config-"));
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { storage: { getDirectory: async () => { throw new Error("OPFS down"); } } },
  });
  const beforeDir = configDir();
  setConfigDir(dir);
  try {
    const fake = { running: false, db: { close() {} } };
    const failed = await Backend.prototype.importBundle.call(
      fake as unknown as InstanceType<typeof Backend>,
      validZip,
    );
    assert.equal(failed.status, 500);
    assert.match((failed.body as { error: string }).error, /import failed/);
    (fake.db as { close?: () => void }).close?.();
  } finally {
    setConfigDir(beforeDir);
    rmSync(dir, { recursive: true, force: true });
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
  }
});
