import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BatchedPolicy } from '@hexdispatch/matching';
import { CitySimulator } from '../src/simulator';
import type { ScenarioConfig } from '../src/scenarios/types';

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

function createPrng(seed: number) {
  let s = seed >>> 0;
  return function nextFloat(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t >>> 0) / 4294967296;
  };
}

function meanAndStd(vals: number[]): { mean: number; std: number } {
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (vals.length < 2) return { mean, std: 0 };
  const variance = vals.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (vals.length - 1);
  return { mean, std: Math.sqrt(variance) };
}

function bootstrapCI(diffs: number[], resamples = 10_000, seed = 42): [number, number] {
  const rng = createPrng(seed);
  const samples = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) {
      sum += diffs[Math.floor(rng() * diffs.length)]!;
    }
    samples[b] = sum / diffs.length;
  }
  samples.sort();
  return [samples[Math.floor(resamples * 0.025)]!, samples[Math.floor(resamples * 0.975)]!];
}

function fmt(n: number, d = 1): string {
  return Number.isFinite(n) ? n.toFixed(d) : '0';
}

function fmtDiff(mean: number, lo: number, hi: number, d = 1): string {
  const sign = mean >= 0 ? '+' : '';
  return `${sign}${fmt(mean, d)} [${fmt(lo, d)}, ${fmt(hi, d)}]`;
}

function loadPeakScenario(): ScenarioConfig {
  const filePath = path.resolve(__dirname, '../scenarios/peak.json');
  return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ScenarioConfig;
}

interface SurgeMetricSpec {
  label: string;
  unit: string;
  decimals: number;
  higherIsBetter: boolean;
  extract: (m: ReturnType<CitySimulator['run']>['metrics']) => number;
}

const SPECS: SurgeMetricSpec[] = [
  {
    label: 'Completed Rides',
    unit: 'rides',
    decimals: 1,
    higherIsBetter: true,
    extract: (m) => m.completedRides,
  },
  {
    label: 'Completion Rate',
    unit: '%',
    decimals: 2,
    higherIsBetter: true,
    extract: (m) => m.completionRate * 100,
  },
  {
    label: 'Gross Revenue',
    unit: 'USD',
    decimals: 2,
    higherIsBetter: true,
    extract: (m) => m.totalFareRevenueCents / 100,
  },
  {
    label: 'Avg Driver Earnings',
    unit: 'USD',
    decimals: 2,
    higherIsBetter: true,
    extract: (m) => m.avgDriverEarningsCents / 100,
  },
  {
    label: 'Surge Abandoned Riders',
    unit: 'rides',
    decimals: 1,
    higherIsBetter: false,
    extract: (m) => m.surgeAbandonedRides,
  },
  {
    label: 'Mean Pickup Wait (censored)',
    unit: 's',
    decimals: 2,
    higherIsBetter: false,
    extract: (m) => m.meanPickupWaitSec,
  },
  {
    label: 'Driver Utilisation',
    unit: '%',
    decimals: 2,
    higherIsBetter: true,
    extract: (m) => m.driverUtilisation * 100,
  },
  {
    label: 'Earnings Spread (Gini)',
    unit: 'Gini',
    decimals: 3,
    higherIsBetter: false,
    extract: (m) => m.earningsSpread,
  },
];

async function main(): Promise<void> {
  const scenario = loadPeakScenario();
  const seeds = Array.from({ length: 10 }, (_, i) => i + 1);
  const patienceSec = 120;
  const windowSec = 2;

  const offMetrics = [];
  const onMetrics = [];

  for (const seed of seeds) {
    const simOff = new CitySimulator(
      scenario,
      seed,
      new BatchedPolicy(),
      windowSec,
      false,
      false,
      patienceSec,
    );
    const simOn = new CitySimulator(
      scenario,
      seed,
      new BatchedPolicy(),
      windowSec,
      true,
      false,
      patienceSec,
    );
    offMetrics.push(simOff.run().metrics);
    onMetrics.push(simOn.run().metrics);
  }

  const gitCommit = getGitCommit();
  const gitDate = getGitDate();

  let md = `# Benchmark: Peak Scenario With vs Without Surge Pricing\n\n`;
  md += `Paired 10-seed evaluation (seeds 1..10) on the **peak** scenario using the **batched** Hungarian policy with equalized **${patienceSec} s** rider patience and **${windowSec} s** batch window. All figures are generated directly by \`tools/simulator/scripts/evaluate-surge.ts\`.\n\n`;
  md += `**Execution Metadata:**\n`;
  md += `- **Command:** \`pnpm eval:surge\`\n`;
  md += `- **Git Commit:** \`${gitCommit}\`\n`;
  md += `- **Date:** ${gitDate}\n`;
  md += `- **Machine:** ${getMachineSpec()}\n`;
  md += `- **Seeds:** 1..10 (paired, surge OFF vs surge ON)\n\n`;

  md += `## 1. Paired Summary (Surge ON minus Surge OFF)\n\n`;
  md += `| Metric | No Surge (Mean ± Std) | With Surge (Mean ± Std) | Paired Diff [95% CI] | Surge Win Rate |\n`;
  md += `| :--- | :--- | :--- | :--- | :--- |\n`;

  for (const spec of SPECS) {
    const offs = offMetrics.map(spec.extract);
    const ons = onMetrics.map(spec.extract);
    const diffs = ons.map((v, i) => v - offs[i]!);
    const offS = meanAndStd(offs);
    const onS = meanAndStd(ons);
    const diffMean = meanAndStd(diffs).mean;
    const [ciLo, ciHi] = bootstrapCI(diffs);
    const wins = diffs.filter((d) => (spec.higherIsBetter ? d > 0 : d < 0)).length;
    const winPct = ((wins / seeds.length) * 100).toFixed(0);
    md += `| **${spec.label}** | ${fmt(offS.mean, spec.decimals)} ± ${fmt(offS.std, spec.decimals)} ${spec.unit} | ${fmt(onS.mean, spec.decimals)} ± ${fmt(onS.std, spec.decimals)} ${spec.unit} | **${fmtDiff(diffMean, ciLo, ciHi, spec.decimals)} ${spec.unit}** | ${winPct}% |\n`;
  }

  const completedDiffs = onMetrics.map((m, i) => m.completedRides - offMetrics[i]!.completedRides);
  const revenueDiffs = onMetrics.map(
    (m, i) => (m.totalFareRevenueCents - offMetrics[i]!.totalFareRevenueCents) / 100,
  );
  const abandonAvg = meanAndStd(onMetrics.map((m) => m.surgeAbandonedRides)).mean;
  const completedCI = bootstrapCI(completedDiffs);
  const revCI = bootstrapCI(revenueDiffs);

  md += `\n## 2. Plain Reading\n\n`;
  md += `- Completed rides changed by **${fmtDiff(meanAndStd(completedDiffs).mean, completedCI[0], completedCI[1], 1)} rides** with surge enabled (average **${fmt(abandonAvg, 1)}** riders abandoned due to price elasticity per run).\n`;
  md += `- Gross revenue changed by **${fmtDiff(meanAndStd(revenueDiffs).mean, revCI[0], revCI[1], 2)} USD**.\n`;
  md += `- This is a deterministic single-process simulator evaluation, not a live market elasticity measurement.\n\n`;
  md += `## 3. Reproduce\n\n\`\`\`bash\npnpm eval:surge\n\`\`\`\n`;

  const outPath = path.resolve(__dirname, '../../../docs/benchmarks/peak-with-vs-without-surge.md');
  fs.writeFileSync(outPath, md, 'utf-8');
  console.log(`Wrote ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
