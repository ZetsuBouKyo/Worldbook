import { relative, resolve } from 'node:path';
import { ConfigError } from './core/project-config';
import { createEntry } from './editor/entry-files';
import { readProject } from './editor/project-files';

const USAGE = 'Usage: node out/src/cli.js create <project folder> <type> [name ...]';

/**
 * Creates drafts without VS Code, so scripts and AI tools never make up IDs themselves.
 * Prints one JSON object per entry, and returns the exit code.
 */
export async function run(
  args: readonly string[],
  print: (line: string) => void,
  fail: (line: string) => void,
): Promise<number> {
  const [command, folder, typeKey, ...names] = args;
  if (command !== 'create' || !folder || !typeKey) {
    fail(USAGE);
    return 2;
  }
  try {
    const root = resolve(folder);
    const config = await readProject(root);
    if (!config) {
      fail('Not a Worldbook project: ' + root);
      return 1;
    }
    if (!config.types.some((type) => type.key === typeKey)) {
      fail('Unknown type: ' + typeKey + '. Available: ' +
        config.types.map((type) => type.key).join(', '));
      return 1;
    }
    // One at a time, so the entries created before a failure are already reported.
    for (const name of names.length ? names : ['']) {
      const entry = await createEntry(root, config, typeKey, name);
      const path = relative(root, entry.path).replaceAll('\\', '/');
      print(JSON.stringify({ id: entry.id, name, path }));
    }
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      fail('.worldbook/config.yaml:' + (error.place?.line ?? 1) + ': ' + error.message);
      return 1;
    }
    fail(error instanceof Error ? error.name + ': ' + error.message : String(error));
    return 1;
  }
}

if (require.main === module) {
  void run(process.argv.slice(2), console.log, console.error).then((code) => {
    process.exitCode = code;
  });
}
