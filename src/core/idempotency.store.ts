import { env } from "../config/env";
import type { RedisClient } from "../infra/redis";

export type IdempotencyBeginResult = "proceed" | "done" | "locked";

export class RedisIdempotencyStore {
  constructor(private readonly redis: RedisClient) {}

  async begin(dedupKey: string): Promise<IdempotencyBeginResult> {
    const doneKey = this.getDoneKey(dedupKey);
    const lockKey = this.getLockKey(dedupKey);

    if ((await this.redis.exists(doneKey)) === 1) {
      return "done";
    }

    const lockSet = await this.redis.set(
      lockKey,
      "1",
      "EX",
      env.IDEMPOTENCY_LOCK_TTL_SECONDS,
      "NX"
    );

    if (lockSet !== "OK") {
      if ((await this.redis.exists(doneKey)) === 1) {
        return "done";
      }
      return "locked";
    }

    if ((await this.redis.exists(doneKey)) === 1) {
      await this.redis.del(lockKey);
      return "done";
    }

    return "proceed";
  }

  async markDone(dedupKey: string): Promise<void> {
    const doneKey = this.getDoneKey(dedupKey);
    const lockKey = this.getLockKey(dedupKey);

    await this.redis
      .multi()
      .set(doneKey, "1", "EX", env.IDEMPOTENCY_TTL_SECONDS)
      .del(lockKey)
      .exec();
  }

  async releaseLock(dedupKey: string): Promise<void> {
    await this.redis.del(this.getLockKey(dedupKey));
  }

  private getDoneKey(dedupKey: string): string {
    return `idem:done:${this.encodeKey(dedupKey)}`;
  }

  private getLockKey(dedupKey: string): string {
    return `idem:lock:${this.encodeKey(dedupKey)}`;
  }

  private encodeKey(value: string): string {
    return Buffer.from(value).toString("base64url");
  }
}

