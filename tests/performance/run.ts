import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { runInHost } from '../host';
import { writeProject } from './synthetic';

const ROUNDS = Number(process.env.WORLDBOOK_BENCHMARK_ROUNDS ?? 5);

type Sample = Record<string, number>;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Measures synthetic projects in a new editor for each round. It sets no pass threshold. */
async function main(): Promise<void> {
  console.log('CPU: ' + cpus()[0]?.model.trim() + ' x' + cpus().length +
    ', RAM: ' + Math.round(totalmem() / 2 ** 30) + ' GB, OS: ' + process.platform + ' ' +
    release());
  for (const count of [1000, 10000]) {
    const samples: Sample[] = [];
    const root = mkdtempSync(join(tmpdir(), 'worldbook-benchmark-'));
    try {
      const project = join(root, 'project');
      mkdirSync(project);
      writeProject(project, count);
      for (let round = 0; round < ROUNDS; round++) {
        const report = join(root, 'report.json');
        writeFileSync(report, '');
        await runInHost('performance/measure.js', 'en', () => project, {
          WORLDBOOK_BENCHMARK_REPORT: report,
          WORLDBOOK_BENCHMARK_COUNT: String(count),
        }, 300000);
        samples.push(JSON.parse(readFileSync(report, 'utf8')) as Sample);
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
    console.log('\n' + count + ' entries, median of ' + ROUNDS + ' (minimum - maximum)');
    for (const name of Object.keys(samples[0]!)) {
      const values = samples.map((sample) => sample[name]!);
      console.log('  ' + name + ': ' + median(values).toFixed(1) + ' (' +
        Math.min(...values).toFixed(1) + ' - ' + Math.max(...values).toFixed(1) + ')');
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
