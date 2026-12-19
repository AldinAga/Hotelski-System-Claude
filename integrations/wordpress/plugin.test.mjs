// Checks of the WordPress plugin (plan Task 12, preflight N26), run by
// hotel-hub-web's test script with node --test. The CI runner may have no
// WordPress; these read the source. When `php` is installed, every PHP file
// also goes through `php -l`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'hotel-booking');
const files = readdirSync(DIR);
const phpFiles = files.filter((f) => f.endsWith('.php'));
const read = (f) => readFileSync(join(DIR, f), 'utf8');
const main = read('hotel-booking.php');
const ESCAPE = /^(esc_attr|esc_url|esc_html|esc_attr__|esc_html__)\(/;

test('the plugin is what the plan names: hotel-booking.php, block.json, block.js, readme.txt', () => {
  assert.deepEqual([...files].sort(), ['block.js', 'block.json', 'hotel-booking.php', 'readme.txt']);
});

test('zaglavlje ima Author Ald1n i Author URI https://ald1n.com', () => {
  const header = main.slice(0, main.indexOf('*/'));
  assert.match(header, /^ \* Plugin Name:\s+Hotel Booking$/m);
  assert.match(header, /^ \* Author:\s+Ald1n$/m);
  assert.match(header, /^ \* Author URI:\s+https:\/\/ald1n\.com$/m);
  assert.match(header, /^ \* License:\s+GPL-2\.0-or-later$/m);
  assert.match(read('readme.txt'), /^License: GPL-2\.0-or-later$/m);
});

test('svaki echo atributa ide kroz esc_attr ili esc_url (and every echo through an esc_ function)', () => {
  // Attributes built in PHP strings: ="' . <expr> . '"
  const attributes = [...main.matchAll(/="'\s*\.\s*(.+?)\s*\.\s*'"/g)].map((m) => m[1]);
  assert.ok(attributes.length >= 2, `expected the widget's data-key and data-lang, found ${attributes.length}`);
  for (const expr of attributes) assert.match(expr, /^(esc_attr|esc_url)\(/, `attribute value not escaped: ${expr}`);

  const echoes = [...main.matchAll(/\becho\s+([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(echoes.length >= 5, `expected the settings page's echoes, found ${echoes.length}`);
  for (const expr of echoes) assert.match(expr, ESCAPE, `echo without escaping: ${expr}`);
  assert.doesNotMatch(main, /<\?=/, 'short echo tags bypass the echo check');
  assert.doesNotMatch(main, /\b(print|printf|vprintf)\s*\(/, 'print* bypasses the echo check');
});

test('the file stops when loaded outside WordPress, and the settings page checks the capability', () => {
  assert.match(main, /if \( ! defined\( 'ABSPATH' \) \) \{\s*exit;/);
  assert.match(main, /current_user_can\( 'manage_options' \)/);
  assert.match(main, /'sanitize_callback' => 'hotel_booking_sanitize_url'/);
});

test('nema eval/base64_decode/file_get_contents', () => {
  for (const f of [...phpFiles, 'block.js']) {
    assert.doesNotMatch(read(f), /\b(eval|base64_decode|file_get_contents|shell_exec|exec|system|passthru|assert)\s*\(/, f);
  }
});

test('the block names the script handle the plugin registers', () => {
  const block = JSON.parse(read('block.json'));
  assert.equal(block.name, 'hotel-booking/widget');
  assert.match(main, new RegExp(`wp_register_script\\(\\s*'${block.editorScript}'`));
  assert.match(read('block.js'), /registerBlockType\( 'hotel-booking\/widget'/);
});

const php = spawnSync('php', ['-v'], { encoding: 'utf8' });
test('php -l za svaki .php (P5)', { skip: php.status !== 0 ? 'php is not installed on this runner' : false }, () => {
  for (const f of phpFiles) {
    const lint = spawnSync('php', ['-l', join(DIR, f)], { encoding: 'utf8' });
    assert.equal(lint.status, 0, `${f}: ${lint.stdout}${lint.stderr}`);
  }
});
