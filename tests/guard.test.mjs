import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { askReason, bashWrites, calls, commands, fileReason, gitReason, manifestReason, readOnlyReason, runReason, toolReason, versionOnly } from '../scripts/hooks/guard.mjs';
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

test('text is no command: quotes, comments, here-documents and another host; what a line hands on to run is', () => {
  const programs = (line) => calls(line, '/p').map((call) => call.program);
  for (const [text, runs, program] of [
    ['echo "run \\`npx jest\\` later"', 'echo "run `npx jest` later"', 'jest'],
    ["echo '$(npx jest)'", 'echo "a $(npx jest)"', 'jest'],
    ["git commit -m \"$(cat <<'EOF'\nfix: don't (yet) run `npm publish`\nEOF\n)\"", 'git commit -m "$(npm publish)"', 'npm'],
    ["cat > a.sh <<'EOF'\n$(npx jest)\nEOF", 'cat > a.sh <<EOF\n$(npx jest)\nEOF', 'jest'],
    ["cat <<'EOF' | grep x\nnpx jest\nEOF", 'cat <<EOF | bash\nnpx jest\nEOF', 'jest'],
    ["ssh host 'npx jest'", "env CI=1 bash -lc 'npx jest'", 'jest'],
    ['echo npx jest | tee a', 'echo npx jest | sh', 'jest'],
    ['ls # npx jest', "ls # it's\nnpx jest", 'jest'],
    ['ls 2>jest >>jest', 'npx jest>out', 'jest'],
    ['find . -name jest', "find . -exec jest {} ';'", 'jest'],
    ['command -v jest', 'timeout 60 nice -n 5 jest', 'jest'],
    ['node x.mjs jest', 'node node_modules/.bin/jest', 'jest'],
    ['n=$((1<<3))', 'n=$((1<<3))\njest', 'jest'],
    ['files=(jest a)', 'npm -w app exec -- jest', 'jest'],
    ['npx eslint "playwright test"', 'npx concurrently "npm:dev" "playwright test"', 'playwright'],
  ]) {
    assert.ok(!programs(text).includes(program), text);
    assert.ok(programs(runs).includes(program), runs);
  }
  assert.deepEqual(calls('(cd app && ls); pwd', '/p').map((call) => call.cwd), ['/p/app', '/p'], 'a subshell keeps its folder');
  assert.deepEqual(commands('cd app && echo $(date) | tee log'), ['cd app', 'echo $(date)', 'date', 'tee log']);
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

test('a form that starts nothing passes, its neighbour that does asks', () => {
  const scripts = () => ({ 'test:e2e': 'playwright test', test: 'playwright test', 'e2e:open': 'node open.mjs' });
  const ask = (line) => runReason(line, '/p', scripts);
  for (const [passes, asks] of [
    ['npx playwright test --list --project web', 'npx playwright test --list --ui'],
    ['npx playwright test --help', 'npx playwright test -- --help'],
    ['npm run test:e2e -- --list', 'npm run test:e2e -- --project web'],
    ['yarn test:e2e --list', 'npm run e2e:open -- --list'],
    ['npm test -- --list', 'npm test'],
    ['npx eas-cli@latest --version', 'npx eas-cli@latest update'],
    ['eas build:list --limit 1', 'eas build -p ios'],
    ['eas env:exec production "ls"', 'eas env:exec production "npx eas-cli build"'],
    ['xcodebuild -version', 'xcodebuild'],
    ['xcrun xcodebuild -list', 'xcrun xcodebuild -scheme A'],
    ['fastlane lanes', 'fastlane beta'],
    ['./gradlew assembleRelease --dry-run', './gradlew :app:assembleRelease'],
    ['pod install --help', 'pod install'],
    ['npx expo install --check', 'npx expo install --fix'],
    ['maestro --udid A1 hierarchy', 'maestro --udid A1 test flows'],
    ['maestro check-syntax a.yaml', 'maestro cloud flows'],
    ['npm uninstall zod --dry-run', 'npm uninstall zod'],
    ['npm --prefix functions install', 'npm --prefix functions install zod'],
    ['npm publish --dry-run', 'npm publish'],
    ['npm audit', 'npm audit fix'],
    ['npm run lint -- rm', 'npm -w app rm zod'],
    ['yarn workspace app why zod', 'yarn workspace app add zod'],
    ['npm ls zod', 'npm dedupe'],
    ['firebase deploy --help', 'firebase deploy'],
    ["bash -c 'eas whoami'", "bash -c 'eas submit'"],
    ['rg -n "eas build|npm publish" docs', 'rg x docs && eas build'],
    ['xcrun simctl bootstatus A1', 'xcrun simctl bootstatus A1 -b'],
    ['xcrun simctl help boot', 'xcrun simctl --set /tmp/s boot A1'],
    ['open -a Safari http://localhost:8081', 'open -b com.apple.iphonesimulator'],
    ['npx expo start', 'npx expo start --ios'],
    ['emulator -list-avds', 'emulator @Pixel_8'],
    ['node -e "console.log(1)"', "node -e \"execSync('xcrun simctl boot A1')\""],
    ["node x.mjs <<'EOF'\nsimctl boot\nEOF", "python3 - <<'EOF'\nrun(['xcrun', 'simctl', 'boot', 'A1'])\nEOF"],
    ["ssh mac 'xcrun simctl boot A1'", `osascript -e 'tell application "Simulator" to activate'`],
  ]) {
    assert.equal(ask(passes), undefined, passes);
    assert.ok(ask(asks), asks);
  }
  assert.match(runReason('npm i zod && eas build', '/p', scripts, 'Ship it'), /^hecpack: `eas build` is an app build.* The agent describes it as "Ship it"\. Allow/, 'what only the user starts before a dependency change');
  assert.match(runReason(`eas build --message "${'x'.repeat(300)}\ny"`, '/p'), /^hecpack: `[^\n`]{159}…` is/);
  const simulator = 'mcp__Claude_Code_iOS_Simulator__control';
  assert.match(toolReason(simulator, { action: 'attach', device: 'F8' }), /"attach" of F8 is a simulator/);
  assert.equal(toolReason(simulator, { action: 'screenshot' }), undefined);
});

test('deploys, publishes and migrations of a hosted service ask, also through a package script', () => {
  const scripts = () => ({ up: 'vite build && firebase deploy --only hosting', again: 'npm run up', db: 'prisma migrate dev' });
  const ask = (line) => runReason(line, '/p', scripts);
  for (const line of [
    'firebase deploy --only functions', 'npx firebase-tools@latest --project prod deploy', 'vercel deploy --prod', 'vercel --prod', 'vercel --target production', 'netlify deploy --prod', 'netlify deploy -p',
    'wrangler deploy', 'wrangler publish', 'npx wrangler pages deploy dist', 'fly deploy', 'flyctl -a shop deploy', 'terraform apply', 'terraform -chdir=infra destroy', 'pulumi up -y',
    'kubectl apply -f k8s/', 'kubectl -n prod delete pod x', 'kubectl set image deployment/api api=me/api:2', 'kubectl -n prod rollout restart deployment/api', 'kubectl rollout undo deployment/api', 'kubectl scale --replicas=0 deployment/api', 'helm upgrade api ./chart', 'helm -n prod install api ./chart', 'docker push me/app', 'docker buildx build --push .', 'supabase db push',
    'npx prisma migrate deploy', 'gh release create v1', 'rails db:migrate', 'bundle exec rails db:migrate', 'bin/rails db:migrate RAILS_ENV=production', 'serverless deploy --stage prod', 'npx sls deploy',
    'npm run up', 'yarn again', 'pnpm wrangler deploy', 'cd infra && terraform apply',
  ]) assert.match(ask(line) ?? '', /a deploy, publish or migration/, line);
  for (const line of ['npm publish', 'pnpm publish', 'yarn publish', 'yarn npm publish']) assert.match(ask(line) ?? '', /deploy or publish/, line);
  for (const line of [
    'vercel', 'vercel build --prod', 'vercel pull --prod', 'netlify deploy', 'wrangler dev', 'firebase emulators:start', 'terraform plan', 'kubectl get pods', 'kubectl rollout status deployment/api', 'kubectl apply --dry-run=client -f x', 'helm list',
    'docker build -t app .', 'supabase db diff', 'prisma migrate dev', 'npm run db', 'gh release list', 'rails db:migrate:status', 'serverless deploy list', 'git log --grep "firebase deploy"', 'yarn vitest run',
  ]) assert.equal(ask(line), undefined, line);
});

test('the project lists ask: guards.ask by command, guards.files by glob, whatever the booleans say', () => {
  const rows = [{ pattern: '[', reason: 'broken' }, { pattern: '^node scripts/seed\\.mjs', reason: 'writes to the shared database' }];
  const scripts = () => ({ seed: 'node scripts/seed.mjs --all' });
  assert.match(askReason('cd . && node scripts/seed.mjs', '/p', rows, scripts), /shared database/);
  assert.match(askReason('npm run seed', '/p', rows, scripts), /shared database/);
  assert.equal(askReason('rg "node scripts/seed.mjs"', '/p', rows, scripts), undefined);
  assert.equal(askReason('npm test', '/p', undefined, scripts), undefined);
  const globs = ['.env*', 'firebase.json', '.github/workflows/*.{yml,yaml}'];
  const file = (path) => fileReason('/p', { file_path: path }, globs);
  for (const path of ['/p/.env', '/p/apps/web/.env.local', '/p/firebase.json', '/p/.github/workflows/ci.yml', '.github/workflows/ci.yaml']) assert.match(file(path) ?? '', /guards\.files/, path);
  for (const path of ['/p/src/env.ts', '/p/.github/CODEOWNERS', '/q/.env']) assert.equal(file(path), undefined, path);
  const root = project({ guards: { userRuns: false, manifests: false, ask: rows, files: globs } });
  assert.equal(hook(root, { tool_name: 'Bash', tool_input: { command: 'node scripts/seed.mjs' } }).permissionDecision, 'ask');
  assert.equal(hook(root, { tool_name: 'Write', tool_input: { file_path: join(root, '.env'), content: '' } }).permissionDecision, 'ask');
  assert.equal(hook(root, { tool_name: 'Bash', tool_input: { command: 'terraform apply' } }), undefined, 'the built-ins are off');
  assert.equal(hook(scratch(), { tool_name: 'Bash', tool_input: { command: 'terraform apply' } }), undefined, 'not set up');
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
  assert.ok(versionOnly('{"expo":{"version":"1","name":"a"}}', '{"expo":{"name":"a","version":"2"}}', 'app.json'), 'in any order');
  assert.ok(!versionOnly('{"expo":{"version":"1"}}', '{"expo":{"version":"2","slug":"b"}}', 'app.json'));
  assert.ok(!versionOnly(pkg, pkg.replace('"a"', '"b"')));
  assert.match(manifestReason(root, 'Write', { file_path: join(root, 'package-lock.json'), content: '{}' }), /lockfile/);
  mkdirSync(join(root, 'ios'), { recursive: true });
  assert.match(manifestReason(root, 'Write', { file_path: join(root, 'ios/App/Info.plist'), content: '' }), /native project/);
  assert.equal(manifestReason(root, 'Write', { file_path: join(root, 'src/ios/view.ts'), content: '' }), undefined, 'a source folder named ios');
  assert.equal(manifestReason(root, 'Edit', { file_path: join(root, 'src/a.ts'), old_string: 'a', new_string: 'b' }), undefined);
  assert.equal(hook(root, { tool_name: 'Write', tool_input: { file_path: join(root, 'yarn.lock'), content: '' } }).permissionDecision, 'ask');
});

test('git that can discard work asks in the session and is refused in a subagent', () => {
  const scripts = () => ({ fresh: 'git clean -fdx && npm ci', again: 'npm run fresh' });
  const reason = (line) => gitReason(line, '/p', false, scripts);
  for (const line of [
    'git stash', 'git stash -u', 'git stash push -m x', 'git stash pop', 'git stash drop', 'git stash clear', 'git reset', 'git reset --hard HEAD~1', 'git reset --soft HEAD~1', 'git reset src/a.ts',
    'git checkout .', 'git checkout -- src/a.ts', 'git checkout HEAD~1 src/a.ts', 'git checkout main', 'git checkout -B x', 'git checkout -f -b x', 'git checkout -b x origin/main', 'git switch main', 'git switch --discard-changes x',
    'git restore src/a.ts', 'git restore --staged --worktree .', 'git restore -SW .', 'git restore -- --staged', 'git clean -fd', 'git clean -f -e node_modules', 'git rebase main', 'git rebase --abort',
    'git branch -D x', 'git branch --delete --force x', 'git worktree remove --force ../x', 'git worktree remove -f ../x',
    'git -C ../app reset --hard', 'git -c core.pager=cat --no-pager -C app stash', '/usr/bin/git reset', 'npm test && git stash; npm run x', "bash -c 'cd app && git clean -f'", 'if git diff --quiet; then git checkout .; fi', '{ git reset --hard; }', '(git stash)', 'git diff --name-only | xargs git checkout --', 'npm run again',
  ]) assert.match(reason(line) ?? '', /can discard uncommitted or unmerged work that is not yours/, line);
  for (const line of [
    'git status', 'git diff', 'git stash list', 'git stash show -p', 'git restore --staged src/a.ts', 'git restore -S .', 'git clean -n', 'git clean -nfd', 'git checkout -b x', 'git switch -q -c x', 'git branch', 'git branch -d x',
    'git worktree remove ../x', 'git worktree add ../x', 'git commit -am "git reset"', 'git log --grep "git stash"', 'git -C app log', 'git add a.ts', 'rg "git reset --hard" docs', 'git reset --help', 'npm test',
  ]) assert.equal(reason(line), undefined, line);
  const root = project();
  const input = { tool_name: 'Bash', tool_input: { command: 'npm test && git -C . stash' } };
  assert.equal(hook(root, input).permissionDecision, 'ask');
  assert.equal(hook(root, { ...input, agent_type: 'hecpack:builder' }).permissionDecision, 'ask', 'a main session started as an agent');
  const denied = hook(root, { ...input, agent_id: 'a1', agent_type: 'general-purpose' });
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /subagent never runs it/);
  assert.equal(hook(project({ guards: { destructiveGit: false } }), { ...input, agent_id: 'a1' }), undefined, 'turned off');
  assert.equal(hook(scratch(), input), undefined, 'not set up');
});

test('the reviewing agents write nothing in the project but their own output', () => {
  const root = project();
  assert.deepEqual(bashWrites('echo x > a.txt 2>&1; cat b >> /tmp/c', root), [join(root, 'a.txt'), '/tmp/c']);
  assert.deepEqual(bashWrites('cat a > /dev/null', root), ['/dev/null']);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'sed -i s/a/b/ src/x.ts' }), /read-only/);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git stash' }), /read-only/);
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git -C . add a.ts' }), /read-only/, 'behind a global flag');
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git -C /tmp/clone checkout main' }), undefined, 'a repository outside');
  assert.match(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'echo x > $OUT' }), /unknown/);
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'git diff HEAD -- src | head' }), undefined);
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: 'node x.mjs > /tmp/out.txt' }), undefined, 'a scratch file outside');
  assert.equal(readOnlyReason(root, 'hecpack:thinker', 'Bash', { command: 'mkdir -p tmp/thinker && echo 1 > tmp/thinker/p.mjs' }), undefined, 'its own probes');
  assert.match(readOnlyReason(root, 'hecpack:thinker', 'Write', { file_path: join(root, 'src/a.ts') }), /except tmp\/thinker/);
  for (const agent of ['hecpack:design-lead', 'hecpack:designer']) {
    assert.equal(readOnlyReason(root, agent, 'Write', { file_path: join(root, 'tmp/design/cart/spec.md') }), undefined, agent);
    assert.match(readOnlyReason(root, agent, 'Write', { file_path: join(root, 'src/Cart.tsx') }), /except tmp\/design/, agent);
  }
  const report = (path) => readOnlyReason(root, 'hecpack:slice-reviewer', 'Write', { file_path: join(root, path) });
  assert.equal(report('tmp/handoff/slice-cart/review-1.md'), undefined, 'a slice review keeps its report in the run folder');
  for (const path of ['tmp/handoff/cart.md', 'tmp/handoff/slice-cart.md', 'src/a.ts']) assert.match(report(path), /except tmp\/handoff\/slice-\*\//, path);
  assert.deepEqual(bashWrites('cd /tmp && echo x > a.txt', root), ['/tmp/a.txt'], 'from the folder the line moved to');
  assert.equal(readOnlyReason(root, 'hecpack:reviewer', 'Bash', { command: "rg 'a > b' src; cat <<'EOF'\nrm -rf src > x\nEOF" }), undefined, 'text that names a write');
  assert.equal(readOnlyReason(root, 'hecpack:builder', 'Bash', { command: 'echo x > a.txt' }), undefined, 'the builder writes');
  assert.equal(hook(root, { tool_name: 'Bash', agent_type: 'hecpack:slice-reviewer', tool_input: { command: 'rm src/a.ts' } }).permissionDecision, 'deny');
});

test('a guard that fails lets the call through and says so, only where hecpack is set up', () => {
  const run = (root, input) => execFileSync('node', [join(PLUGIN, 'scripts/hooks/guard.mjs')], { input, env: { ...process.env, CLAUDE_PROJECT_DIR: root } }).toString();
  assert.match(JSON.parse(run(project(), 'not json')).systemMessage, /^hecpack guard hook failed \(.+\): this call was not checked\.$/);
  assert.equal(run(scratch(), 'not json'), '');
});

test('a subagent hears its real context at its checkpoints, once each', () => {
  let state = agentReminder({ agent: 'hecpack:builder', context: 120000 });
  assert.equal(state.text, undefined);
  state = agentReminder({ agent: 'hecpack:builder', context: 185000, reminded: state.reminded });
  assert.match(state.text, /~185k.*SPLIT/);
  assert.equal(agentReminder({ agent: 'hecpack:builder', context: 190000, reminded: state.reminded }).text, undefined, 'once');
  state = agentReminder({ agent: 'hecpack:builder', context: 305000, reminded: state.reminded });
  assert.match(state.text, /PARTIAL/);
  assert.match(agentReminder({ agent: 'hecpack:reviewer', context: 310000 }).text, /every finding made so far.*«Not reached:» line naming only what you had not begun/);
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
