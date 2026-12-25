import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { markLinks, placeLinks } from '../../src/core/preview-links';

const show = (html: string, body: string) => placeLinks(html, markLinks(body),
  ({ id, section, text }) => '<a>' + [id, section?.text, text].join('/') + '</a>');

test('links of the text become words that Markdown leaves alone, except in code', () => {
  const body = [
    '| [[chr_a|甲]] | [[chr_b#外貌]] |', '', '`[[chr_c]]` <!-- [[chr_d]] -->', '',
    '~~~', '[[chr_e]]', '~~~', '', '[[ ]] [[chr_f|*]]',
  ].join('\r\n');
  const { text, mark, links } = markLinks(body);
  deepStrictEqual(links.map(({ id, written }) => [id, written]),
    [['chr_a', '[[chr_a|甲]]'], ['chr_b', '[[chr_b#外貌]]'], ['chr_f', '[[chr_f|*]]']]);
  strictEqual(text, body.replace('[[chr_a|甲]]', mark + '0e')
    .replace('[[chr_b#外貌]]', mark + '1e').replace('[[chr_f|*]]', mark + '2e'));
  // Text that already contains the word cannot be mistaken for a link.
  strictEqual(show('<p>wblink0e wblinkk0e</p>', 'wblink0e [[chr_a]]'),
    '<p>wblink0e <a>chr_a//</a></p>');
});

test('a link in a table can escape its separator', () => {
  const { links } = markLinks('| [[chr_a\\|甲]] | [[chr_b#外貌\\|乙]] | [[chr_c\\|]] |');
  deepStrictEqual(links.map(({ id, section, text }) => [id, section?.text, text]),
    [['chr_a', undefined, '甲'], ['chr_b', '外貌', '乙'], ['chr_c', undefined, '']]);
});

test('links in rendered code, attributes and comments become text again', () => {
  const body = '[[chr_a|<b>]] '.repeat(5);
  const word = (position: number) => 'wblink' + position + 'e';
  strictEqual(
    show(`<p title="> ${word(0)}">${word(1)}2</p><!-- ${word(2)} --><pre><code>${word(3)}` +
      `</code></pre><img alt='${word(4)}'>`, body),
    '<p title="> [[chr_a|&#60;b&#62;]]"><a>chr_a//<b></a>2</p><!-- [[chr_a|&#60;b&#62;]] -->' +
      '<pre><code>[[chr_a|&#60;b&#62;]]</code></pre><img alt=\'[[chr_a|&#60;b&#62;]]\'>');
});
