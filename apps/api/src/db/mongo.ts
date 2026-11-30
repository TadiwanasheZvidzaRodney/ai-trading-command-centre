import type { Db } from 'mongodb';
import { MongoClient } from 'mongodb';

export interface DatabaseLike {
  readonly db: Db | null;
  ping(): Promise<boolean>;
}

export class MongoConnection implements DatabaseLike {
  private readonly client: MongoClient;
  private readonly dbName: string;
  private connected = false;

  constructor(uri: string, dbName: string) {
    this.client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 5_000,
      connectTimeoutMS: 5_000,
      maxPoolSize: 10,
      retryWrites: true,
    });
    this.dbName = dbName;
  }

  get db(): Db {
    if (!this.connected) {
      throw new Error('MongoDB is not connected');
    }
    return this.client.db(this.dbName);
  }

  async connect(): Promise<void> {
    await this.client.connect();
    const db = this.client.db(this.dbName);
    const deadline = Date.now() + 60_000;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        const hello = await db.admin().command({ hello: 1 });
        if (typeof hello.setName !== 'string') {
          throw new Error(
            'MongoDB must run as a replica set to support paper-trading transactions',
          );
        }
        if (hello.isWritablePrimary === true) {
          this.connected = true;
          return;
        }
      } catch (error) {
        lastError = error;
        if (error instanceof Error && error.message.includes('must run as a replica set'))
          throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('MongoDB replica set did not elect a primary within 60 seconds', {
      cause: lastError,
    });
  }

  async ping(): Promise<boolean> {
    if (!this.connected) return false;
    try {
      await this.client.db(this.dbName).command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.connected) {
      await this.client.close();
      this.connected = false;
    }
  }
}
