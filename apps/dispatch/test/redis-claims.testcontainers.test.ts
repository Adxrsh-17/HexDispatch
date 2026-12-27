import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { DriverClaimService } from '../src/services/driver-claim';

async function isDockerAvailable(): Promise<boolean> {
  try {
    const { execSync } = await import('node:child_process');
    execSync('docker info', { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

const dockerAvailable = await isDockerAvailable();

describe.skipIf(!dockerAvailable)('DriverClaimService concurrency on real Redis 7', () => {
  let container: StartedTestContainer;
  let redis: Redis;
  let claimService: DriverClaimService;

  beforeAll(async () => {
    container = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withStartupTimeout(60_000)
      .start();

    redis = new Redis({
      host: container.getHost(),
      port: container.getMappedPort(6379),
    });
    await redis.ping();
    claimService = new DriverClaimService(redis);
  }, 60_000);

  afterAll(async () => {
    if (redis) await redis.quit();
    if (container) await container.stop();
  });

  it('allows exactly 1 of 50 parallel acquireClaim calls to win on real Redis and enforces owner checks', async () => {
    const driverId = randomUUID();
    const tokens = Array.from({ length: 50 }, () => randomUUID());

    const results = await Promise.all(
      tokens.map((token) => claimService.acquireClaim(driverId, token, 30, 'OFFER')),
    );

    const winners = tokens.filter((_, idx) => results[idx] === true);
    const losers = tokens.filter((_, idx) => results[idx] === false);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(49);

    const winningToken = winners[0]!;
    const losingToken = losers[0]!;
    const rideId = randomUUID();

    // Non-owner cannot release or upgrade
    expect(await claimService.releaseClaim(driverId, losingToken)).toBe(false);
    expect(await claimService.upgradeClaim(driverId, losingToken, rideId)).toBe(false);

    // Owner can upgrade OFFER -> TRIP and release using rideId
    expect(await claimService.upgradeClaim(driverId, winningToken, rideId, 60)).toBe(true);
    expect(await claimService.getClaim(driverId)).toBe(`${rideId}:TRIP`);
    expect(await claimService.releaseClaim(driverId, winningToken)).toBe(false);
    expect(await claimService.releaseClaim(driverId, rideId)).toBe(true);
    expect(await claimService.getClaim(driverId)).toBeNull();
  });
});
