import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TrustEngine } from '@hexdispatch/location/trust';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getGitCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}

function getGitDate(): string {
  try {
    return execSync('git log -1 --format=%cd --date=short', { encoding: 'utf-8' }).trim();
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function getMachineSpec(): string {
  const cpu = os.cpus()[0]?.model ?? 'unknown CPU';
  const memGb = (os.totalmem() / 1024 ** 3).toFixed(1);
  return `${os.type()} ${os.release()} (${os.arch()}), ${cpu}, ${memGb} GB RAM, Node ${process.version}`;
}

/** Move north from baseLat by approximately `meters`. */
function moveNorth(baseLat: number, meters: number): number {
  return baseLat + meters / 111_320;
}

interface ProbeCase {
  group: 'SPEED_DISTANCE' | 'FROZEN_GPS' | 'CANCELLATION_ABUSE';
  label: string;
  expectedAnomaly: boolean;
  actualAnomaly: boolean;
  actualReason: string;
}

async function runSpeedAndTeleportProbes(): Promise<ProbeCase[]> {
  const cases: Array<{ label: string; distM: number; deltaSec: number; expected: boolean }> = [
    { label: 'City cruise (10 m/s, 100 m / 10 s)', distM: 100, deltaSec: 10, expected: false },
    { label: 'Highway (35 m/s, 700 m / 20 s)', distM: 700, deltaSec: 20, expected: false },
    {
      label: 'Just below speed threshold (41 m/s, 615 m / 15 s)',
      distM: 615,
      deltaSec: 15,
      expected: false,
    },
    {
      label: 'Short high-speed spike (60 m/s, 300 m / 5 s)',
      distM: 300,
      deltaSec: 5,
      expected: true,
    },
    {
      label: 'Short teleport spike (120 m/s, 240 m / 2 s)',
      distM: 240,
      deltaSec: 2,
      expected: true,
    },
    {
      label: 'Borderline speed above rule (43 m/s, 645 m / 15 s)',
      distM: 645,
      deltaSec: 15,
      expected: true,
    },
    {
      label: 'Moderate impossible speed (60 m/s, 600 m / 10 s)',
      distM: 600,
      deltaSec: 10,
      expected: true,
    },
    {
      label: 'Teleport jump just above rule (105 m/s, 1050 m / 10 s)',
      distM: 1050,
      deltaSec: 10,
      expected: true,
    },
    {
      label: 'Large teleport jump (500 m/s, 2500 m / 5 s)',
      distM: 2500,
      deltaSec: 5,
      expected: true,
    },
  ];

  const results: ProbeCase[] = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    const engine = new TrustEngine();
    const driverId = `spd-${i}`;
    const baseLat = 11.0168;
    const baseLng = 76.9558;
    await engine.evaluateLocationPing(driverId, {
      lat: baseLat,
      lng: baseLng,
      status: 'ON_TRIP',
      timestampMs: 1_000_000,
    });
    const res = await engine.evaluateLocationPing(driverId, {
      lat: moveNorth(baseLat, c.distM),
      lng: baseLng,
      status: 'ON_TRIP',
      timestampMs: 1_000_000 + c.deltaSec * 1000,
    });
    results.push({
      group: 'SPEED_DISTANCE',
      label: c.label,
      expectedAnomaly: c.expected,
      actualAnomaly: res.isAnomaly,
      actualReason: res.flag?.reason ?? 'NONE',
    });
  }
  return results;
}

async function runFrozenGpsProbes(): Promise<ProbeCase[]> {
  const cases: Array<{
    label: string;
    durationSec: number;
    jitterM: number;
    status: 'ON_TRIP' | 'AVAILABLE';
    expected: boolean;
  }> = [
    {
      label: 'Idle while AVAILABLE (360 s, 0 m drift)',
      durationSec: 360,
      jitterM: 0,
      status: 'AVAILABLE',
      expected: false,
    },
    {
      label: 'Stopped ON_TRIP below rule (290 s, 0 m drift)',
      durationSec: 290,
      jitterM: 0,
      status: 'ON_TRIP',
      expected: false,
    },
    {
      label: 'Stopped ON_TRIP at rule (300 s, 0 m drift)',
      durationSec: 300,
      jitterM: 0,
      status: 'ON_TRIP',
      expected: true,
    },
    {
      label: 'Stopped ON_TRIP with minor jitter (330 s, 3 m)',
      durationSec: 330,
      jitterM: 3,
      status: 'ON_TRIP',
      expected: true,
    },
    {
      label: 'Stopped ON_TRIP with >5 m GPS jitter (330 s, 8 m)',
      durationSec: 330,
      jitterM: 8,
      status: 'ON_TRIP',
      expected: true,
    },
  ];

  const results: ProbeCase[] = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    const engine = new TrustEngine();
    const driverId = `frz-${i}`;
    const baseLat = 11.0168;
    const baseLng = 76.9558;
    let flagged = false;
    let reason = 'NONE';
    for (let t = 0; t <= c.durationSec; t += 30) {
      const offsetM = (t / 30) % 2 === 0 ? 0 : c.jitterM;
      const res = await engine.evaluateLocationPing(driverId, {
        lat: moveNorth(baseLat, offsetM),
        lng: baseLng,
        status: c.status,
        timestampMs: 1_000_000 + t * 1000,
      });
      if (res.isAnomaly) {
        flagged = true;
        reason = res.flag?.reason ?? 'FLAGGED';
      }
    }
    results.push({
      group: 'FROZEN_GPS',
      label: c.label,
      expectedAnomaly: c.expected,
      actualAnomaly: flagged,
      actualReason: reason,
    });
  }
  return results;
}

async function runCancellationProbes(): Promise<ProbeCase[]> {
  const cases: Array<{
    label: string;
    cancels: number;
    completes: number;
    spacingSec: number;
    expected: boolean;
  }> = [
    {
      label: '3 cancels, 0 completes in 1 hr',
      cancels: 3,
      completes: 0,
      spacingSec: 120,
      expected: false,
    },
    {
      label: '4 cancels, 3 completes (57% rate) in 1 hr',
      cancels: 4,
      completes: 3,
      spacingSec: 120,
      expected: false,
    },
    {
      label: '4 cancels, 2 completes (67% rate) in 1 hr',
      cancels: 4,
      completes: 2,
      spacingSec: 120,
      expected: true,
    },
    {
      label: '4 cancels, 0 completes (100% rate) in 1 hr',
      cancels: 4,
      completes: 0,
      spacingSec: 120,
      expected: true,
    },
    {
      label: '4 cancels spaced 20 min apart (first expires out of 1 hr window)',
      cancels: 4,
      completes: 0,
      spacingSec: 1201,
      expected: false,
    },
  ];

  const results: ProbeCase[] = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    const engine = new TrustEngine();
    const subjectId = `can-${i}`;
    let t = 1_000_000;
    let flagged = false;
    let reason = 'NONE';
    for (let k = 0; k < c.completes; k++) {
      await engine.recordRideOutcome({
        subjectId,
        subjectType: 'RIDER',
        isCancelled: false,
        timestampMs: t,
      });
      t += c.spacingSec * 1000;
    }
    for (let k = 0; k < c.cancels; k++) {
      const res = await engine.recordRideOutcome({
        subjectId,
        subjectType: 'RIDER',
        isCancelled: true,
        timestampMs: t,
      });
      if (res.isAbuser) {
        flagged = true;
        reason = res.flag?.reason ?? 'FLAGGED';
      }
      t += c.spacingSec * 1000;
    }
    results.push({
      group: 'CANCELLATION_ABUSE',
      label: c.label,
      expectedAnomaly: c.expected,
      actualAnomaly: flagged,
      actualReason: reason,
    });
  }
  return results;
}

async function main(): Promise<void> {
  const probes = [
    ...(await runSpeedAndTeleportProbes()),
    ...(await runFrozenGpsProbes()),
    ...(await runCancellationProbes()),
  ];

  const positives = probes.filter((p) => p.expectedAnomaly);
  const negatives = probes.filter((p) => !p.expectedAnomaly);
  const tp = positives.filter((p) => p.actualAnomaly).length;
  const fn = positives.filter((p) => !p.actualAnomaly).length;
  const fp = negatives.filter((p) => p.actualAnomaly).length;
  const tn = negatives.filter((p) => !p.actualAnomaly).length;
  const recall = positives.length > 0 ? (tp / positives.length) * 100 : 0;
  const fpr = negatives.length > 0 ? (fp / negatives.length) * 100 : 0;

  let md = `# Trust Rules Evaluation: Threshold Boundaries & Blind Spots\n\n`;
  md += `Earlier simulator injections hard-coded large jumps well above the rule thresholds, making the benchmark circular. This report runs deterministic boundary probes directly against \`TrustEngine\` (\`apps/location/src/trust/trust-engine.ts\`) spanning benign cases, near-threshold cases, GPS jitter, and short-distance spikes.\n\n`;
  md += `**Execution Metadata:**\n`;
  md += `- **Command:** \`pnpm eval:trust\`\n`;
  md += `- **Git Commit:** \`${getGitCommit()}\`\n`;
  md += `- **Date:** ${getGitDate()}\n`;
  md += `- **Machine:** ${getMachineSpec()}\n\n`;

  md += `## 1. Summary\n\n`;
  md += `| Metric | Measured Value |\n`;
  md += `| :--- | :--- |\n`;
  md += `| **Total Boundary Probes** | ${probes.length} (${positives.length} anomaly, ${negatives.length} benign) |\n`;
  md += `| **True Positives (TP)** | ${tp} |\n`;
  md += `| **False Negatives (FN)** | ${fn} |\n`;
  md += `| **True Negatives (TN)** | ${tn} |\n`;
  md += `| **False Positives (FP)** | ${fp} |\n`;
  md += `| **Recall on Probes** | ${recall.toFixed(1)}% |\n`;
  md += `| **False Positive Rate on Probes** | ${fpr.toFixed(1)}% |\n\n`;

  md += `## 2. Per-Probe Results\n\n`;
  md += `| Group | Probe Case | Expected | Detected | Flag Reason | Match |\n`;
  md += `| :--- | :--- | :--- | :--- | :--- | :--- |\n`;
  for (const p of probes) {
    const ok = p.expectedAnomaly === p.actualAnomaly ? 'OK' : 'MISS';
    md += `| ${p.group} | ${p.label} | ${p.expectedAnomaly ? 'ANOMALY' : 'BENIGN'} | ${p.actualAnomaly ? 'ANOMALY' : 'BENIGN'} | ${p.actualReason} | **${ok}** |\n`;
  }

  md += `\n## 3. Known Blind Spots Found by Varying Around Thresholds\n\n`;
  md += `- **Conjunction gate (\`speed > 42 m/s && dist > 500 m\`):** High-speed spikes over short intervals (e.g., 60 m/s over 5 s = 300 m, or 120 m/s over 2 s = 240 m) are not flagged because distance stays under 500 m.\n`;
  md += `- **Stationary GPS jitter (> 5 m):** Because \`FROZEN_GPS\` resets whenever \`distMeters >= 5\`, realistic 8 m consumer GPS drift while stationary prevents the 300 s frozen timer from firing.\n`;
  md += `- These are deterministic rule-probe results, not real driver telemetry precision/recall estimates.\n\n`;
  md += `## 4. Reproduce\n\n\`\`\`bash\npnpm eval:trust\n\`\`\`\n`;

  const outPath = path.resolve(__dirname, '../../../docs/benchmarks/trust-anomalies.md');
  fs.writeFileSync(outPath, md, 'utf-8');
  console.log(`Wrote ${outPath} (TP=${tp}, FN=${fn}, TN=${tn}, FP=${fp})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
