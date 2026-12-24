import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bashWrites, calls, manifestReason, readOnlyReason, runReason, versionOnly } from '../scripts/hooks/guard.mjs';
import { agentReminder, agentTranscript } from '../scripts/hooks/agent-context.mjs';
import { formatters } from '../scripts/hooks/format.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const project = (config = { level: 'standard' }) => {
  const root = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify(config));
  return root;
};

const hook = (root, input, script = 'guard.mjs', env = {}) => {
  const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks', script)], {
    input: JSON.stringify({ session_id: 's1', cwd: root, ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
  }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : undefined;
};

test('a line is read by the programs it runs, behind wrappers, runners and bash -c', () => {
  assert.deepEqual(calls('FOO=1 npx --yes playwright test && echo ok', '/p').map((call) => call.program), ['playwright', 'echo']);
  assert.deepEqual(calls("bash -c 'cd app && pnpm dlx eas-cli@5 build'", '/p').map((call) => [call.program, call.cwd]), [['eas-cli', '/p/app']]);
  assert.deepEqual(calls('echo $(xcrun simctl boot X) 2>&1 | tee log', '/p').map((call) => call.program), ['echo', 'xcrun', 'tee']);
});

test('e2e runs, app builds, simulator boots and dependency changes ask; checks and web builds pass', () => {
  const scripts = () => ({ 'test:e2e': 'playwright test', verify: 'tsc --noEmit && vitest run', ship: 'eas submit -p ios', build: 'vite build' });
  const ask = (line) => runReason(line, '/p', scripts);
  for (const line of ['npx playwright test', 'npm run test:e2e', 'yarn e2e:ios', 'maestro test flows/', 'nx run app:e2e', 'nx run-many -t e2e', 'detox test -c ios', 'cypress run']) assert.match(ask(line), /e2e run/, line);
  for (const line of ['eas build -p ios', 'npx expo run:ios', 'npx expo prebuild', 'cd android && ./gradlew assembleRelease', 'pod install', 'xcodebuild -scheme App', 'npm run ship', 'pnpm build:ios', 'npm publish']) assert.match(ask(line), /app build/, line);
  for (const line of ['xcrun simctl boot "iPhone 16"', 'open -a Simulator', 'emulator -avd Pixel_8', 'maestro start-device --platform ios']) assert.match(ask(line), /simulator/, line);
  for (const line of ['npm install lodash', 'npm i -D vitest', 'yarn add zod', 'pnpm remove x', 'npm update', 'npx expo install expo-camera', 'pip install requests', 'cargo add serde', 'npm audit fix']) assert.match(ask(line), /dependency change/, line);
  for (const line of ['npm install', 'npm ci', 'pnpm i --frozen-lockfile', 'npm test', 'npm run verify', 'npm run build', 'npx tsc --noEmit', 'npx playwright install', 'nx run app:test', 'rg "playwright test" src', 'git log -S eas', 'xcrun simctl list', 'pip install -r requirements.txt']) assert.equal(ask(line), undefined, line);
});

test('the guard asks in a set-up project, is silent without the config, and a guard can be turned off', () => {
  const root = project();
  assert.equal(hook(root, { tool_name: 'Bash', tool_input: { command: 'eas build' } }).permissionDecision, 'ask');
  assert.equal(hook(root, { tool_name: 'Bash', tool_input: { command: 'npm test' } }), undefined);
  const off = project({ guards: { userRuns: false } });
  assert.equal(hook(off, { tool_name: 'Bash', tool_input: { command: 'eas build' } }), undefined);
  assert.equal(hook(scratch(), { tool_name: 'Bash', tool_input: { command: 'eas build' } }), undefined);
});

test('a manifest edit asks, except a version bump of the package itself', () => {
  const root = project();
  const pkg = JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { x: '1' } }, null, 2);
  writeFileSync(join(root, 'package.json'), pkg);
  const edit = (old_string, new_string, file = 'package.json') => manifestReason(root, 'Edit', { file_path: join(root, file), old_string, new_string });
  assert.equal(edit('"1.0.0"', '"1.0.1"'), undefined, 'a version bump');
  assert.match(edit('"x": "1"', '"x": "2"'), /manifest/);
  assert.ok(versionOnly(pkg, pkg.replace('1.0.0', '1.1.0')));
  assert.match(manifestReason(root, 'Write', { file_path: join(root, 'package-lock.json'), content: '{}' }), /lockfile/);
  mkdirSync(join(root, 'ios'), { recursive: true });
  assert.match(manifestReason(root, 'Write', { file_path: join(root, 'ios/App/Info.plist'), content: '' }), /native project/);
  assert.equal(manifestReason(root, 'Write', { file_path: join(root, 'src/ios/view.ts'), content: '' }), undefined, 'a source folder named ios');
  assert.equal(manifestReason(root, 'Edit', { file_path: join(root, 'src/a.ts'), old_string: 'a', new_string: 'b' }), undefined);
  assert.equal(hook(root, { tool_name: 'Write', tool_input: { file_path: join(root, 'yarn.lock'), content: '' } }).permissionDecision, 'ask');
});

test('the reviewing agents write nothing in the project but their own output', () => {
  const root = project();
  assert.deepEqual(bashWrites('echo x > a.txt 2>&1; cat b >> /tmp/c', root), [join(root, 'a.txt'), '/tmp/c']);
  assert.deepEqual(bashWrites('cat a > /dev/null', root), ['/dev/null']);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'sed -i s/a/b/ src/x.ts' }), /read-only/);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git stash' }), /read-only/);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'echo x > $OUT' }), /unknown/);
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git diff HEAD -- src | head' }), undefined);
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'node x.mjs > /tmp/out.txt' }), undefined, 'a scratch file outside');
  assert.equal(readOnlyReason(root, 'hecpack:thinker', 'Bash', { command: 'mkdir -p tmp/thinker && echo 1 > tmp/thinker/p.mjs' }), undefined, 'its own probes');
  assert.match(readOnlyReason(root, 'hecpack:thinker', 'Write', { file_path: join(root, 'src/a.ts') }), /except tmp\/thinker/);
  assert.equal(readOnlyReason(root, 'hecpack:builder', 'Bash', { command: 'echo x > a.txt' }), undefined, 'the builder writes');
  assert.equal(hook(root, { tool_name: 'Bash', agent_type: 'hecpack:slice-reviewer', tool_input: { command: 'rm src/a.ts' } }).permissionDecision, 'deny');
});

test('a subagent hears its real context at its checkpoints, once each', () => {
  let state = agentReminder({ agent: 'hecpack:builder', context: 120000 });
  assert.equal(state.text, undefined);
  state = agentReminder({ agent: 'hecpack:builder', context: 185000, reminded: state.reminded });
  assert.match(state.text, /~185k.*SPLIT/);
  assert.equal(agentReminder({ agent: 'hecpack:builder', context: 190000, reminded: state.reminded }).text, undefined, 'once');
  state = agentReminder({ agent: 'hecpack:builder', context: 305000, reminded: state.reminded });
  assert.match(state.text, /PARTIAL/);
  assert.match(agentReminder({ agent: 'hecpack:reviewer', context: 310000 }).text, /not reached/);
  assert.match(agentReminder({ agent: 'hecpack:thinker', context: 310000 }).text, /Stuck/);
  assert.equal(agentReminder({ agent: 'hecpack:checker', context: 310000 }).text, undefined);
  assert.match(agentReminder({ agent: 'hecpack:builder', context: 110000, thresholds: { builderSplit: 100000 } }).text, /SPLIT/, 'thresholds from the config');
  assert.equal(agentTranscript({ transcript_path: '/h/p/s1.jsonl', session_id: 's1', agent_id: 'a1' }), '/h/p/s1/subagents/agent-a1.jsonl');

  const root = project({ level: 'standard', thresholds: { builderSplit: 180000, agentCheckpoint: 300000 } });
  const dir = join(root, 's1/subagents');
  mkdirSync(dir, { recursive: true });
  const call = (tokens) => JSON.stringify({ type: 'assistant', isSidechain: true, message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: tokens } } });
  writeFileSync(join(dir, 'agent-a1.jsonl'), [call(100000), call(200000)].join('\n'));
  const input = { hook_event_name: 'PostToolBatch', transcript_path: join(root, 's1.jsonl'), agent_id: 'a1', agent_type: 'hecpack:builder' };
  const env = { CLAUDE_PLUGIN_DATA: scratch() };
  assert.match(hook(root, input, 'agent-context.mjs', env).additionalContext, /~200k/);
  assert.equal(hook(root, input, 'agent-context.mjs', env), undefined, 'once per agent run');
  assert.equal(hook(root, { ...input, agent_id: undefined }, 'agent-context.mjs', env), undefined, 'not the main session');
});

test('the format hook runs only where the config turns it on and the project configures a formatter', () => {
  const root = project({ level: 'standard', format: true });
  assert.deepEqual(formatters(root), { edit: [], turn: [] }, 'no formatter installed');
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  const log = join(root, 'ran.log');
  writeFileSync(join(root, 'node_modules/.bin/prettier'), `#!/bin/sh\necho "prettier $@" >> ${log}\n`, { mode: 0o755 });
  writeFileSync(join(root, 'node_modules/.bin/eslint'), `#!/bin/sh\necho "eslint $@" >> ${log}\n`, { mode: 0o755 });
  writeFileSync(join(root, '.prettierrc'), '{}');
  writeFileSync(join(root, 'eslint.config.js'), 'export default [];');
  writeFileSync(join(root, 'a.ts'), 'const a=1');
  const env = { CLAUDE_PLUGIN_DATA: scratch() };
  hook(root, { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(root, 'a.ts') } }, 'format.mjs', env);
  assert.equal(readFileSync(log, 'utf8'), 'prettier --write a.ts\n');
  hook(root, { hook_event_name: 'Stop' }, 'format.mjs', env);
  assert.equal(readFileSync(log, 'utf8'), 'prettier --write a.ts\neslint --fix a.ts\n', 'eslint once at the end of the turn');
  hook(root, { hook_event_name: 'Stop' }, 'format.mjs', env);
  assert.equal(readFileSync(log, 'utf8').split('\n').length, 3, 'the list was cleared');
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ level: 'standard' }));
  hook(root, { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(root, 'a.ts') } }, 'format.mjs', env);
  assert.equal(readFileSync(log, 'utf8').split('\n').length, 3, 'off without format: true');
});
