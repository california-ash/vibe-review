import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import type { Config } from "./config.js";
import type { Db } from "./db.js";

/** Where prototype files live. Keys look like "<versionId>/<relative path>". */
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  deletePrefix(prefix: string): Promise<void>;
}

export class LocalStorage implements Storage {
  constructor(private root: string) {}
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("bad key");
    return p;
  }
  async put(key: string, body: Buffer) {
    const p = this.file(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  async get(key: string) {
    try { return await readFile(this.file(key)); } catch { return null; }
  }
  async deletePrefix(prefix: string) {
    await rm(this.file(prefix), { recursive: true, force: true });
  }
}

export class AzureBlobStorage implements Storage {
  private container: ContainerClient;
  private ready: Promise<unknown>;
  constructor(connectionString: string, containerName: string) {
    this.container = BlobServiceClient.fromConnectionString(connectionString).getContainerClient(containerName);
    this.ready = this.container.createIfNotExists(); // private container: no public access
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.ready;
    await this.container.getBlockBlobClient(key).uploadData(body, { blobHTTPHeaders: { blobContentType: contentType } });
  }
  async get(key: string) {
    await this.ready;
    try { return await this.container.getBlockBlobClient(key).downloadToBuffer(); }
    catch (e: any) { if (e?.statusCode === 404) return null; throw e; }
  }
  async deletePrefix(prefix: string) {
    await this.ready;
    for await (const b of this.container.listBlobsFlat({ prefix })) await this.container.deleteBlob(b.name);
  }
}

/**
 * Files kept in the database itself. Prototypes are small (HTML, CSS, images), so this suits a
 * single-server or small-team install on hosts without shared disk, like Render, and means
 * one database backup covers everything. Use Azure Blob for large installs.
 */
export class PostgresStorage implements Storage {
  constructor(private db: Db) {}
  async put(key: string, body: Buffer, contentType: string) {
    await this.db.query(
      `INSERT INTO stored_files(key, content_type, body) VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET content_type=EXCLUDED.content_type, body=EXCLUDED.body`, [key, contentType, body]);
  }
  async get(key: string) {
    const r = await this.db.query("SELECT body FROM stored_files WHERE key=$1", [key]);
    return r.rows[0]?.body ?? null;
  }
  async deletePrefix(prefix: string) {
    await this.db.query("DELETE FROM stored_files WHERE left(key, length($1))=$1", [prefix]);
  }
}

export function createStorage(c: Config, db?: Db): Storage {
  if (c.STORAGE_DRIVER === "azure") return new AzureBlobStorage(c.AZURE_STORAGE_CONNECTION_STRING!, c.AZURE_STORAGE_CONTAINER);
  if (c.STORAGE_DRIVER === "postgres") {
    if (!db) throw new Error("Postgres storage needs a database connection.");
    return new PostgresStorage(db);
  }
  return new LocalStorage(c.STORAGE_LOCAL_DIR);
}
