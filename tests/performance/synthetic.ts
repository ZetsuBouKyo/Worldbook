import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TYPES = [
  ['chr', 'character', 'notes/content/characters'],
  ['evt', 'event', 'notes/lore/events'],
  ['cty', 'country', 'notes/content/countries'],
  ['fct', 'fact', 'notes/lore/facts'],
] as const;

/** ID of the synthetic entry at a position. Types take turns. */
export function getSyntheticId(position: number): string {
  return TYPES[position % TYPES.length]![0] + '_' + String(position).padStart(12, '0');
}

/** Writes a project with the given number of entries. The content depends only on the count. */
export function writeProject(root: string, count: number): void {
  mkdirSync(join(root, '.worldbook'), { recursive: true });
  copyFileSync('templates/config.yaml', join(root, '.worldbook/config.yaml'));
  for (const [, , directory] of TYPES) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  const paragraph = '郵船在退潮後離開碼頭，值夜的人記下每一盞燈的顏色，隔天再與航海日誌對照。';
  for (let position = 0; position < count; position++) {
    const [, type, directory] = TYPES[position % TYPES.length]!;
    // Every reference goes to an earlier entry of the declared type.
    const near = position - position % TYPES.length;
    const fields = {
      character: 'countries: [' + getSyntheticId(near + 2 < count ? near + 2 : 2) + ']',
      event: 'participants: [' + getSyntheticId(near) + ', ' +
        getSyntheticId(near >= 4 ? near - 4 : near) + ']',
      country: 'aliases: [別稱' + position + '號]',
      fact: 'event: ' + getSyntheticId(near + 1) + '\nkeywords: [線索' + position + '號]',
    }[type];
    writeFileSync(join(root, directory, getSyntheticId(position) + '.md'), [
      '---', 'id: ' + getSyntheticId(position), 'type: ' + type, 'status: spec',
      'name_zh_tw: 合成條目' + position + '號', fields, '---', '',
      '# 合成條目' + position + '號', '',
      ...Array.from({ length: 6 }, (_, line) => '第' + (line + 1) + '段。' + paragraph.repeat(2) + '\n'),
      '另見 [[' + getSyntheticId(near) + ']]。', '',
    ].join('\n'));
  }
}
