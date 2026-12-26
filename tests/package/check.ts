import { readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { inflateRawSync } from 'node:zlib';

/** Everything the package may contain. A new kind of file has to be reviewed and added here. */
const ALLOWED: readonly RegExp[] = [
  /^\[Content_Types\]\.xml$/,
  /^extension\.vsixmanifest$/,
  /^extension\/package(?:\.nls(?:\.zh-tw)?)?\.json$/,
  /^extension\/l10n\/bundle\.l10n\.zh-tw\.json$/,
  /^extension\/readme\.md$/i,
  /^extension\/changelog\.md$/i,
  /^extension\/LICENSE\.txt$/,
  /^extension\/docs\/(?:guide|format)\.md$/,
  /^extension\/resources\/worldbook\.svg$/,
  /^extension\/templates\/(?:config\.yaml|[a-z-]+\.md)$/,
  /^extension\/out\/src\/(?:[a-z0-9-]+\/)?[a-z0-9-]+\.js$/,
  /^extension\/node_modules\/yaml\/(?:LICENSE|package\.json|util\.js|dist\/.+\.js)$/,
];

const REQUIRED = [
  'extension/LICENSE.txt', 'extension/changelog.md',
  'extension/package.json', 'extension/out/src/extension.js', 'extension/docs/guide.md',
  'extension/docs/format.md', 'extension/templates/config.yaml',
  'extension/node_modules/yaml/LICENSE', 'extension/l10n/bundle.l10n.zh-tw.json',
];

/** Reads the files of a ZIP archive without its data descriptors, from the central directory. */
function readArchive(path: string): Map<string, Buffer> {
  const data = readFileSync(path);
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const files = new Map<string, Buffer>();
  let position = data.readUInt32LE(end + 16);
  for (let count = data.readUInt16LE(end + 10); count > 0; count--) {
    const method = data.readUInt16LE(position + 10);
    const size = data.readUInt32LE(position + 20);
    const nameLength = data.readUInt16LE(position + 28);
    const local = data.readUInt32LE(position + 42);
    const name = data.toString('utf8', position + 46, position + 46 + nameLength);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const content = data.subarray(start, start + size);
    files.set(name, method ? inflateRawSync(content) : content);
    position += 46 + nameLength + data.readUInt16LE(position + 30) +
      data.readUInt16LE(position + 32);
  }
  return files;
}

function main(path: string): void {
  const files = readArchive(path);
  const names = [...files.keys()].filter((name) => !name.endsWith('/'));
  const problems = [
    ...names.filter((name) => !ALLOWED.some((rule) => rule.test(name)))
      .map((name) => 'Unexpected file: ' + name),
    ...REQUIRED.filter((name) => !files.has(name)).map((name) => 'Missing file: ' + name),
  ];
  // The folder and account of this computer, in the forms that tools write them.
  const folders = [homedir(), process.cwd()].flatMap((folder) =>
    [folder, folder.replaceAll('\\', '/'), folder.replaceAll('\\', '\\\\')]);
  const forbidden = [
    ...folders, 'NO_EXPORT', 'sourceMappingURL', 'BEGIN PRIVATE KEY', '/Users/', '\\Users\\',
  ].map((text) => text.toLowerCase());
  const account = userInfo().username.toLowerCase();
  for (const [name, content] of files) {
    const text = content.toString('utf8').toLowerCase();
    // The author of the bundled library is public, so its files are only checked for paths.
    const terms = name.includes('/node_modules/') ? forbidden.filter((term) =>
      term !== 'sourcemappingurl') : forbidden;
    if (terms.some((term) => text.includes(term)) ||
        !name.includes('/node_modules/') && text.includes('\\' + account + '\\')) {
      problems.push('Local or test content in: ' + name);
    }
  }
  console.log(names.length + ' files, ' + readFileSync(path).length + ' bytes');
  names.filter((name) => !name.includes('/node_modules/')).sort()
    .forEach((name) => console.log('  ' + name));
  if (problems.length) {
    problems.forEach((problem) => console.error(problem));
    process.exitCode = 1;
  } else {
    console.log('Package content is as expected.');
  }
}

main(process.argv[2] ?? 'worldbook.vsix');
