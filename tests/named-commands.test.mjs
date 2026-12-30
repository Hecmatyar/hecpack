// The texts a session or an agent follows name scripts, commands and flags: each must be one the script takes.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const empty = mkdtempSync(join(tmpdir(), 'hecpack-named-'));
after(() => rmSync(empty, { recursive: true, force: true }));

const texts = [
  ...readdirSync(join(ROOT, 'skills')).map((name) => `skills/${name}/SKILL.md`),
  ...readdirSync(join(ROOT, 'agents')).map((name) => `agents/${name}`),
  ...readdirSync(join(ROOT, 'core')).map((name) => `core/${name}`),
];

// Each place a text calls a script: inside backticks, or on a line of a fenced block; a <placeholder> is read as X.
const callsIn = (text) => {
  const fenced = [...text.matchAll(/^ *```[^\n]*\n([\s\S]*?)^ *```/gm)].flatMap((match) => match[1].split('\n'));
  const inline = [...text.replace(/^ *```[^\n]*\n[\s\S]*?^ *```/gm, '').matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
  return [...fenced, ...inline].flatMap((code) => [...code.replace(/<[^<>\n]*>/g, 'X').matchAll(/(?<![\w>*/.-]|hooks\/)(?:"?\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/)?([a-z][\w-]*)\.mjs"?(?=\s|$)([^&|>]*(?:\|[a-z][^&|>]*)*)/g)].map((match) => ({ script: match[1], rest: match[2], code })));
};

// What a script says it takes: its answer to a flag nobody has, and the comment it opens with.
const usages = new Map();
const usageOf = (script) => {
  if (!usages.has(script)) {
    const file = join(ROOT, 'scripts', `${script}.mjs`);
    const { stdout, stderr } = spawnSync(process.execPath, [file, '--no-such-flag'], { cwd: empty, encoding: 'utf8', timeout: 20_000 });
    const head = readFileSync(file, 'utf8').split('\n').filter((_, at, all) => all.slice(0, at + 1).every((one) => one === '' || /^(\/\/|#!)/.test(one)));
    usages.set(script, { said: `${stdout}${stderr}`, head: head.join('\n') });
  }
  return usages.get(script);
};
const flagsOf = (text) => new Set([...text.matchAll(/(?<![\w-])--[a-z][\w-]*/g)].map((match) => match[0]));

test('every script, command and flag a skill, an agent or a core rule names exists', () => {
  const wrong = [];
  let seen = 0;
  for (const path of texts) {
    for (const { script, rest, code } of callsIn(readFileSync(join(ROOT, path), 'utf8'))) {
      if (!existsSync(join(ROOT, 'scripts', `${script}.mjs`))) {
        wrong.push(`${path}: no script ${script}.mjs («${code}»)`);
        continue;
      }
      seen++;
      const { said, head } = usageOf(script);
      const command = rest.trim().match(/^[a-z][a-z-]*(?![\w./*-])/)?.[0];
      if (command && !new RegExp(`\\b${command}\\b`).test(`${said}\n${head}`)) wrong.push(`${path}: ${script}.mjs has no command ${command} («${code}»)`);
      // review.mjs prints a line a command, so a flag is looked for on the line of its own command.
      const line = script === 'review' && command ? said.split('\n').filter((one) => one.includes(`review.mjs ${command} `) || one.includes('each with')).join('\n') : `${said}\n${head}`;
      const known = flagsOf(line);
      for (const flag of flagsOf(rest)) if (!known.has(flag)) wrong.push(`${path}: ${script}.mjs ${command ?? ''} takes no ${flag} («${code}»)`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(seen > 60, `only ${seen} calls found`);
});

test('the check sees a wrong name', () => {
  const [call] = callsIn('run `review.mjs packs F/bundles.txt --save`');
  assert.deepEqual([call.script, call.rest.trim()], ['review', 'packs F/bundles.txt --save']);
  assert.ok(!flagsOf(usageOf('review').said.split('\n').find((line) => line.includes('review.mjs packs'))).has('--save'));
});
