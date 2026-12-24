import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { detect } from '../scripts/lib/detect.mjs';
import { agentsFor, guardsText, jsonEdited, markSections, mergeSections, plan, stampJson, THRESHOLDS, warnings } from '../scripts/lib/plan.mjs';
import { HOOK_PARTS, planParts, specsOf } from '../scripts/hooks/context.mjs';
import { parseStack } from '../scripts/lib/validate.mjs';
import { findSources } from '../scripts/lib/sources.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { catalog, FIXTURES, packs, PLUGIN, scratch } from './helpers.mjs';

const setup = (fixture, level, techIds, extra = {}) => {
  const root = join(FIXTURES, fixture);
  const detection = detect(root, catalog());
  const sources = findSources({ techs: detection.techs, packs: packs(), enabled: new Set() });
  const readProject = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined);
  return { detection, files: plan({ detection, sources, level, techIds, readProject, date: '2026-11-03', ...extra }) };
};
const json = (files, name) => JSON.parse(file(files, `.claude/hecpack/${name}.json`).content);
// A project whose release.md exists.
const live = (path) => (path === '.claude/hecpack/release.md' ? '# Release\n' : undefined);
const file = (files, path) => files.find((item) => item.path === path);

test('lite writes no project map and loads only triage from the workflow', () => {
  const { files } = setup('ts-vite', 'lite');
  assert.deepEqual(files.map((item) => item.path), [
    '.claude/hecpack/config.json', '.claude/hecpack/context-map.json', '.claude/hecpack/stack.md', 'CLAUDE.md',
  ]);
  const map = JSON.parse(file(files, '.claude/hecpack/context-map.json').content);
  assert.ok(map.types.code.includes('hecpack:core/workflow.md#Triage'));
  assert.deepEqual(Object.keys(map.agents), ['hecpack:checker', 'general-purpose', 'Plan', 'Explore']);
});

test('every hecpack: path in every level points to a real file and heading', () => {
  for (const level of ['lite', 'standard', 'deep']) {
    const { files } = setup('nx-expo', level, undefined, { readProject: live });
    const map = JSON.parse(file(files, '.claude/hecpack/context-map.json').content);
    const specs = [...Object.values(map.types), ...Object.values(map.agents)].flat().filter((spec) => spec.startsWith('hecpack:'));
    for (const spec of specs) {
      const [path, heading] = spec.slice('hecpack:'.length).split('#');
      const text = readFileSync(join(PLUGIN, path), 'utf8');
      if (heading) assert.ok(text.includes(`\n## ${heading}\n`), `${level}: ${spec}`);
    }
    for (const agent of Object.keys(map.agents).filter((name) => name.startsWith('hecpack:'))) {
      const path = join(PLUGIN, 'agents', `${agent.split(':')[1]}.md`);
      assert.ok(existsSync(path), agent);
    }
  }
});

test('the existing CLAUDE.md gets one section appended; stack.md has Validation for the checker', () => {
  const { files } = setup('nx-expo', 'standard');
  const claude = file(files, '.claude/CLAUDE.md');
  assert.equal(claude.action, 'update');
  assert.ok(claude.content.startsWith('# Project rules\n'));
  assert.equal(claude.content.match(/## hecpack/g).length, 1);
  assert.match(file(files, '.claude/hecpack/stack.md').content, /## Validation\n<!-- hecpack:[0-9a-f]{12} -->\n\n- typecheck \+ lint \+ test: `npx nx run-many/);
  assert.match(file(files, '.claude/hecpack/project-map.md').content, /## apps\/mobile \(@demo\/mobile\)\n<!-- .* -->\n\nThe phone app/);
  assert.match(file(files, '.claude/hecpack/stack.md').content, /## Layout\n[\s\S]*- Platform suffixes: `\.ios`, `\.android`, `\.native`, `\.web`[\s\S]*`\/hecpack:move`/);
});

test('the designer comes with a UI stack and the e2e runner with an e2e suite, above lite', () => {
  const vite = setup('ts-vite', 'standard');
  const map = JSON.parse(file(vite.files, '.claude/hecpack/context-map.json').content);
  assert.deepEqual(Object.keys(map.agents).filter((name) => name.startsWith('hecpack:')), [
    'hecpack:checker', 'hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer', 'hecpack:thinker', 'hecpack:design-lead', 'hecpack:designer', 'hecpack:e2e-runner',
  ]);
  assert.equal(map.tags.design, 'design');
  assert.equal(map.tags.e2e, 'code');
  const config = JSON.parse(file(vite.files, '.claude/hecpack/config.json').content);
  assert.deepEqual(config.agentModels['hecpack:designer'], { model: 'opus', models: ['opus', 'sonnet'] });
  assert.match(file(vite.files, '.claude/hecpack/stack.md').content, /## E2E\n<!-- .* -->\n\n- `npm run e2e`/);
  const lite = setup('ts-vite', 'lite');
  assert.ok(!Object.keys(json(lite.files, 'context-map').agents).some((name) => name.startsWith('hecpack:') && name !== 'hecpack:checker'));
  const nx = setup('nx-expo', 'deep');
  const nxMap = JSON.parse(file(nx.files, '.claude/hecpack/context-map.json').content);
  assert.ok('hecpack:designer' in nxMap.agents && !('hecpack:e2e-runner' in nxMap.agents));
  assert.match(file(nx.files, '.claude/hecpack/stack.md').content, /## E2E\n<!-- .* -->\n\n- No e2e suite found\. Worth adding/);
});

test('deselected techs leave stack.md and config', () => {
  const { files } = setup('ts-vite', 'standard', ['typescript', 'react']);
  const config = JSON.parse(file(files, '.claude/hecpack/config.json').content);
  assert.deepEqual(config.techs, ['typescript', 'react']);
  assert.doesNotMatch(file(files, '.claude/hecpack/stack.md').content, /Vite/);
});

test('overlaps with an existing setup are named', () => {
  const { detection } = setup('nx-expo', 'standard');
  assert.deepEqual(warnings(detection.claude).map((item) => item.id), ['hooks', 'agents']);
});

test('the plugin and package versions match, so an update reaches the users', () => {
  const plugin = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8'));
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(plugin.version, pkg.version);
});

test('the code rules go to whoever writes code: the lite session, else the builder and the agents that plan or review', () => {
  for (const level of ['lite', 'standard', 'deep']) {
    const { files } = setup('nx-expo', level);
    const map = json(files, 'context-map');
    assert.equal(map.types.code.includes('hecpack:core/code.md'), level === 'lite', level);
    for (const agent of ['general-purpose', 'Plan']) assert.ok(map.agents[agent].includes('hecpack:core/code.md'), `${level} ${agent}`);
    assert.ok(!map.agents.Explore.includes('hecpack:core/code.md'), level);
    if (level !== 'lite') {
      assert.ok(map.types.code.includes('hecpack:core/workflow.md'), level);
      for (const agent of ['hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer']) {
        assert.ok(map.agents[agent].includes('hecpack:core/code.md'), `${level} ${agent}`);
      }
      for (const agent of ['hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer', 'hecpack:thinker']) {
        assert.ok(map.agents[agent].includes('hecpack:core/session.md#Search and reading'), `${level} ${agent}`);
      }
    }
    assert.deepEqual(map.types.docs, ['hecpack:core/session.md'], 'the [docs] set is the session rules only');
    assert.equal(map.tags.docs, 'docs');
    assert.equal(map.types.code.includes('hecpack:core/coordination.md#Audit fix batches'), level === 'deep', level);
    for (const type of ['code', 'small']) assert.equal(Boolean(map.types[type]?.includes('hecpack:core/coordination.md#Chain of chats')), level !== 'lite', `${level} ${type}`);
    const claude = files.find((item) => item.id === 'claudeMd').content;
    assert.match(claude, /## hecpack\n[\s\S]*### Compact instructions[\s\S]*the builder's behavior list/);
  }
});

test('the UI rules ride with the code rules when the stack has a UI, the release rules when the project is live', () => {
  const sets = (map) => [...Object.entries(map.types), ...Object.entries(map.agents)];
  const api = ['typescript'];
  for (const level of ['lite', 'standard', 'deep']) {
    const ui = json(setup('ts-vite', level).files, 'context-map');
    const plain = json(setup('ts-vite', level, api).files, 'context-map');
    const released = json(setup('ts-vite', level, api, { readProject: live }).files, 'context-map');
    for (const [name, specs] of sets(ui)) {
      assert.equal(specs.includes('hecpack:core/ui.md'), specs.includes('hecpack:core/code.md'), `${level} ${name}`);
      assert.ok(!specs.includes('hecpack:core/release.md') && !specs.includes('.claude/hecpack/release.md'), `${level} ${name}: not live`);
    }
    for (const [name, specs] of sets(plain)) assert.ok(!specs.includes('hecpack:core/ui.md'), `${level} ${name}: no UI`);
    for (const [name, specs] of sets(released)) {
      const reads = name === 'code' || specs.includes('hecpack:core/code.md');
      for (const spec of ['hecpack:core/release.md', '.claude/hecpack/release.md']) assert.equal(specs.includes(spec), reads, `${level} ${name} ${spec}`);
    }
    const index = sets(plain).filter(([, specs]) => specs.includes('.claude/hecpack/patterns/README.md')).map(([name]) => name);
    assert.deepEqual(index, level === 'lite' ? [] : ['hecpack:builder', 'hecpack:reviewer'], level);
  }
});

test('agents per level and stack; leaving the designer out leaves the design lead too', () => {
  const ui = [{ covers: ['ui'] }, { covers: ['e2e'] }];
  assert.deepEqual(agentsFor('lite', ui), ['hecpack:checker']);
  const standard = agentsFor('standard', ui);
  for (const agent of ['hecpack:builder', 'hecpack:reviewer', 'hecpack:thinker', 'hecpack:slice-reviewer', 'hecpack:design-lead', 'hecpack:designer', 'hecpack:e2e-runner']) {
    assert.ok(standard.includes(agent), agent);
  }
  assert.deepEqual(agentsFor('deep', ui), standard);
  assert.ok(!agentsFor('standard', [{ covers: ['api'] }]).some((agent) => agent.startsWith('hecpack:design')));
  const without = agentsFor('standard', ui, ['hecpack:designer']);
  assert.ok(!without.includes('hecpack:designer') && !without.includes('hecpack:design-lead') && without.includes('hecpack:e2e-runner'));
  const { files } = setup('ts-vite', 'standard', undefined, { without: ['hecpack:designer'] });
  assert.deepEqual(json(files, 'config').without, ['hecpack:designer', 'hecpack:design-lead']);
  assert.ok(!('hecpack:design-lead' in json(files, 'context-map').agents));
});

test('config: thresholds, the backlog path, models with effort and the Fable fallback', () => {
  const plain = json(setup('ts-vite', 'standard').files, 'config');
  assert.deepEqual(plain.thresholds, THRESHOLDS);
  assert.equal(plain.thresholds.builderSplitCalls, 50);
  assert.equal(plain.thresholds.builderPartialCalls, 80);
  assert.equal(plain.paths.backlog, '.claude/hecpack/backlog/');
  assert.equal(plain.fable, false);
  assert.equal(plain.contextReminders, true);
  assert.equal(json(setup('ts-vite', 'lite').files, 'config').contextReminders, false, 'the chain of chats starts at standard');
  // Up to 1: a share of the compaction point; the calls are counts.
  for (const [name, value] of Object.entries(plain.thresholds)) assert.equal(value < 1, !name.endsWith('Calls'), name);
  assert.deepEqual(plain.agentModels['hecpack:builder'], { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] });
  assert.deepEqual(plain.guards, { userRuns: true, manifests: true, readOnlyAgents: true, destructiveGit: true, ...setup('ts-vite', 'standard').detection.guardSeeds }, 'a new config takes the detected guards');
  assert.match(plain.guards.ask[0].reason, /starts the e2e suite/);
  const own = { userRuns: false, ask: [{ pattern: '^x', reason: 'y' }], files: ['.env*'] };
  const again = json(setup('ts-vite', 'standard', undefined, { readProject: (path) => (path.endsWith('config.json') ? JSON.stringify({ guards: own }) : undefined) }).files, 'config');
  assert.deepEqual(again.guards, { ...own, manifests: true, readOnlyAgents: true, destructiveGit: true }, 'a second run keeps the project\'s guards');
  assert.equal(plain.format, true, 'ts-vite is linted');
  assert.deepEqual(plain.agentModels['hecpack:thinker'], { model: 'opus', effort: 'xhigh' });
  assert.deepEqual(plain.agentModels['hecpack:checker'], { model: 'sonnet' });
  const fable = json(setup('ts-vite', 'deep', undefined, { fable: true }).files, 'config');
  assert.equal(fable.contextReminders, true);
  for (const agent of ['hecpack:thinker', 'hecpack:slice-reviewer', 'hecpack:design-lead']) {
    assert.deepEqual(fable.agentModels[agent], { model: 'fable', fallback: { model: 'opus', effort: 'xhigh' } }, agent);
  }
  assert.deepEqual(fable.agentModels['hecpack:builder'], { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] });
  for (const row of Object.values(fable.agentModels)) assert.doesNotMatch(JSON.stringify(row), /claude-/, 'aliases only');
});

test('every injected set fits the registered hook parts, with an architecture, release facts and a patterns index', () => {
  const root = scratch();
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('.claude/hecpack/architecture.md', `# Architecture\n\n${'- a rule with its why, one line of a typical size for an accepted architecture.\n'.repeat(80)}`);
  put('.claude/hecpack/release.md', `# Release\n\n${'- a fact of the live project: an environment, a deploy step, a version rule.\n'.repeat(30)}`);
  put('.claude/hecpack/patterns/README.md', `# Patterns\n\n${'- [topic](topic.md) · when to read it, in one line.\n'.repeat(20)}`);
  for (const level of ['lite', 'standard', 'deep']) {
    const { files } = setup('nx-expo', level, undefined, { readProject: live });
    for (const item of files) put(item.path, item.content);
    const map = json(files, 'context-map');
    for (const list of [...Object.values(map.types), ...Object.values(map.agents)]) {
      const at = list.indexOf('.claude/hecpack/stack.md');
      if (list.some((spec) => spec.startsWith('hecpack:core/code.md') || spec === 'hecpack:core/workflow.md')) list.splice(at + 1, 0, '.claude/hecpack/architecture.md');
    }
    for (const [name, specs] of [...Object.entries(map.types), ...Object.entries(map.agents)]) {
      const parts = planParts({ manifest: map, specs, root });
      assert.ok(parts.length <= HOOK_PARTS - 3, `${level} ${name}: ${parts.length} parts, keep three spare for the project's own rules`);
    }
    assert.ok(specsOf(['code'], map.types).length);
    // Above lite an [S] is the session's own small change: it carries the code rules the builder would have had.
    if (level !== 'lite') {
      assert.equal(map.tags.s, 'small');
      assert.ok(map.types.small.includes('hecpack:core/code.md') && map.types.small.includes('hecpack:core/workflow.md'));
    } else assert.equal(map.tags.s, 'code');
  }
});

// A plan over a detection made by hand.
const planned = (more, options = {}, readProject = () => undefined) => {
  const { detection } = setup('ts-vite', 'standard');
  return plan({ detection: { ...detection, ...more }, sources: [], level: 'standard', readProject, date: '2026-11-03', ...options });
};
const stackOf = (files) => file(files, '.claude/hecpack/stack.md').content;

test('stack.md: checks with where they come from; what validate.mjs must not run is no bullet', () => {
  const row = (command, kinds, more) => ({ command, dir: '', kinds, ...more });
  const suite = row('npm run test:integration', ['test'], { hook: 'pre-push', file: '.husky/pre-push' });
  const text = stackOf(planned({
    validation: [{ check: 'lint', command: 'npm run lint', source: 'package.json scripts.lint' }, { check: 'test', command: 'npm test', source: 'package.json scripts.test' }],
    checks: {
      oneCall: { command: 'npm run check', script: 'check', covers: ['lint', 'typecheck'], source: 'package.json scripts.check' },
      ci: [row('npm run lint', ['lint'], { file: '.github/workflows/ci.yml', job: 'checks' }), row('npm test', ['test'], { file: '.github/workflows/ci.yml', job: 'integration' }), row('npx prettier --check .', ['format'], { file: '.github/workflows/ci.yml', job: 'checks' })],
      hooks: [suite],
      workspaces: [{ dir: 'packages/ui', name: 'ui', scripts: [{ name: 'test', kinds: ['test'] }], targets: ['arch-check'], source: [] }],
      tasks: null,
      related: [{ dir: '', runner: 'jest', command: 'npx jest --findRelatedTests <files>', source: '' }, { dir: 'packages/ui', runner: 'jest', command: 'npx jest --findRelatedTests <files>', source: '' }],
      fullSuites: { ci: [], prePush: [{ ...suite, slow: true }] },
    },
  }));
  assert.match(text, /- lint: `npm run lint` \(from package\.json scripts\.lint; also CI job checks in \.github\/workflows\/ci\.yml\)\./);
  assert.match(text, /Checked beside these: `npx prettier --check \.` \(CI job checks/);
  assert.match(text, /`packages\/ui` \(test, arch-check\)/);
  assert.match(text, /findRelatedTests <files>` in the root, `packages\/ui`; the paths are relative/);
  assert.match(text, /`npm run test:integration` \(pre-push, \.husky\/pre-push, slow\)/);
  const parsed = parseStack(text);
  assert.deepEqual(parsed.map((item) => item.command), ['npm run lint', 'npm test'], 'the one call, CI and suites stay out');
  assert.ok(parsed.every((item) => !item.slow && !item.related), 'a job called integration marks no check slow');
});

test('stack.md names only the sources that exist; a skill to write is a gap', () => {
  const { detection } = setup('ts-vite', 'standard');
  const stack = (more) => stackOf(plan({ detection, sources: findSources({ techs: detection.techs, packs: packs(), ...more }), level: 'standard', readProject: () => undefined, date: '2026-11-03' }));
  const bare = stack({});
  assert.doesNotMatch(bare, /Sources:|not set up\)|to write/);
  assert.match(bare, /^- React \S+ \(\w+\)\.$/m);
  assert.match(bare, /## Docs\n[\s\S]*read the source and types of the installed version[\s\S]*context7 MCP server is not set up/);
  assert.match(bare, /## Gaps\n[\s\S]*- React: /);
  const full = stack({ mcp: ['context7'], exists: (path) => path === '.claude/skills/react/SKILL.md' });
  assert.match(full, /^- React .*Sources: context7; local skill \.claude\/skills\/react\/SKILL\.md\.$/m);
  assert.match(full, /context7: resolve-library-id/);
  assert.doesNotMatch(full, /^- React: /m);
});

test('stack.md: e2e facts, localization, design, pins and verification, each only when found', () => {
  const bare = stackOf(planned({ i18n: null, design: undefined, pins: undefined }));
  for (const title of ['Localization', 'Design', 'Pins', 'Verification']) assert.ok(!bare.includes(`## ${title}\n`), title);
  const text = stackOf(planned({
    e2e: [{ command: 'npm run e2e', source: 's', platforms: ['web'], runner: 'playwright' }, { command: 'node e2e/run.mjs', source: 'e2e/run.mjs', platforms: ['ios'], runner: 'custom' }],
    e2eFacts: {
      projects: [], areas: [], levels: [{ tag: 'smoke', runner: 'playwright', files: 3, source: 'e2e' }],
      needs: [{ kind: 'server', command: 'npm run dev', url: 'http://localhost:3000', source: 'playwright.config.ts' }, { kind: 'emulator', name: 'auth', port: 9099, source: 'firebase.json' }],
    },
    i18n: { libraries: [{ name: 'i18next', version: '25.0.0', source: 'package.json' }], folders: [{ path: 'l', languages: ['de', 'en'], shape: 'l/<lang>.json', keys: 'flat', files: 2 }], languages: ['de', 'en'], sourceLanguage: null, tests: [] },
    design: { tokens: [{ path: 'tailwind.config.ts', kind: 'config', tool: 'tailwind' }], libraries: [], icons: [], iconFolders: [], storybook: null, sharedUi: [], figma: [] },
    pins: { overrides: [{ name: 'a', version: '1.0.0', source: 'package.json overrides' }], patches: [], exact: [], saveExact: false },
  }, { verify: 'in the browser.' }));
  assert.ok(text.indexOf('node e2e/run.mjs') < text.indexOf('npm run e2e'), 'the custom runner comes first');
  assert.match(text, /- Levels by tag: smoke \(playwright, e2e\)\./);
  assert.match(text, /the server `npm run dev` at http:\/\/localhost:3000, set in playwright\.config\.ts; the emulators auth 9099 \(firebase\.json\)/);
  assert.match(text, /- Texts: `l\/<lang>\.json` \(flat keys\); languages: de, en\./);
  assert.match(text, /Source language: the code does not say; ask the user once/);
  assert.match(text, /`tailwind\.config\.ts` \(tailwind config\)[\s\S]*its home is not named yet/);
  assert.match(text, /- Overrides: a 1\.0\.0 \(package\.json overrides\)\./);
  assert.match(text, /How the user checks a change: in the browser\.\n/);
});

test('a live project gets release.md and its rules in the same run; a no leaves both out', () => {
  const release = {
    environments: [{ name: 'prod', project: 'secret-id', source: '.firebaserc' }], envFiles: ['.env.local'], deployTools: [{ tool: 'firebase', source: 'firebase.json' }], stores: [{ tool: 'eas', source: 'eas.json' }],
    deployJobs: [], ciFiles: [], migrations: [], versioning: [{ tool: 'changesets', source: '.changeset/config.json' }], published: [], live: { likely: true, signals: [] },
  };
  const files = planned({ release }, { live: 'both' });
  const text = file(files, '.claude/hecpack/release.md').content;
  assert.match(text, /- Clients already out[\s\S]*- A server with production data/);
  assert.match(text, /- prod \(\.firebaserc\)\.[\s\S]*An agent may touch: none/);
  assert.doesNotMatch(text, /secret-id/);
  assert.match(text, /- Order: first what only widens on the data side/);
  assert.match(text, /changesets \(\.changeset\/config\.json\): a change that ships adds a changeset/);
  assert.ok(json(files, 'context-map').types.code.includes('.claude/hecpack/release.md'), 'the planned file counts');
  const read = (path) => files.find((item) => item.path === path)?.content;
  const again = planned({ release }, {}, read);
  assert.ok(again.every((item) => item.action === 'same' || item.id === 'claudeMd'), 'the answer is kept in the config');
  const no = planned({ release }, { live: 'no' }, read);
  assert.ok(!file(no, '.claude/hecpack/release.md') && !json(no, 'context-map').types.code.includes('.claude/hecpack/release.md'));
});

test('keywords: English in the plugin, the user\'s words from the config or the option', () => {
  assert.deepEqual(json(planned({}), 'context-map').keywords.design, ['design', 'mockup']);
  const files = planned({}, { keywords: { design: ['entwurf'], nothing: ['x'] } });
  assert.deepEqual(json(files, 'context-map').keywords, { design: ['design', 'mockup', 'entwurf'] });
  const again = planned({}, {}, (path) => files.find((item) => item.path === path)?.content);
  assert.ok(json(again, 'context-map').keywords.design.includes('entwurf'));
});

test('sections: untouched ones are replaced or dropped, edited and own ones stay in place, new ones are added', () => {
  const before = markSections('# T\n\nGenerated on 2026-01-01.\n\n## A\n\n- 1\n\n## B\n\n- 1\n\n## Gone\n\n- 1\n');
  const next = markSections('# T\n\nGenerated on 2026-02-02.\n\n## A\n\n- 2\n\n## New\n\n- 2\n\n## B\n\n- 2\n');
  const edited = before.replace(/(## B\n.*\n\n- 1)/, '$1 by hand').replace('## B', '## Mine\n\nown\n\n## B');
  const { text, kept } = mergeSections(edited, next);
  assert.deepEqual(kept, ['B']);
  assert.deepEqual([...text.matchAll(/^## (.*)/gm)].map((match) => match[1]), ['A', 'New', 'Mine', 'B']);
  assert.match(text, /2026-02-02[\s\S]*## A\n<!-- .* -->\n\n- 2[\s\S]*## Mine\n\nown\n\n## B\n<!-- .* -->\n\n- 1 by hand/);
  assert.equal(mergeSections(text, next).text, text, 'a second merge changes nothing');
  assert.equal(mergeSections(before.replace(/\n\n/g, '\n\n\n'), next).kept.length, 0, 'blank lines are no edit');
  assert.deepEqual(mergeSections('# T\n\n## A\n\nfrom before the marks\n', next).kept, ['A']);
  const windows = mergeSections(before.replaceAll('\n', '\r\n'), next);
  assert.ok(windows.kept.length === 0 && !/[^\r]\n/.test(windows.text));
});

test('a generated JSON file is known by its hash, whatever its formatting', () => {
  const text = stampJson({ a: 1, b: [2] });
  assert.equal(jsonEdited(text), false);
  assert.equal(jsonEdited(JSON.stringify(JSON.parse(text))), false);
  assert.equal(jsonEdited(text.replace('1', '3')), true);
  assert.equal(jsonEdited('{"a":1}'), true);
});

// The generated files of a project made of the given files; an object is written as JSON.
const generated = (files, level, extra = {}) => {
  const root = scratch();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  const detection = detect(root, catalog());
  const planned = plan({ detection, sources: [], level, readProject: () => undefined, date: '2026-11-03', ...extra });
  return (name) => file(planned, `.claude/hecpack/${name}`).content;
};

test('stack.md of a project without JavaScript has no import layout or node_modules, and no UI advice', () => {
  const text = generated({ 'go.mod': 'module x\n\ngo 1.23\n', 'main.go': '' }, 'standard')('stack.md');
  assert.doesNotMatch(text, /## Layout|hecpack:move|node_modules|Playwright|Maestro/);
  assert.match(text, /- No e2e suite found; none needed/);
});

test('stack.md names the e2e agent only where the level has it, and the tool of the platform', () => {
  const suite = { 'package.json': { scripts: { e2e: 'playwright test' }, devDependencies: { '@playwright/test': '1' } } };
  assert.doesNotMatch(generated(suite, 'lite')('stack.md'), /e2e-runner/);
  assert.match(generated(suite, 'standard')('stack.md'), /in the `hecpack:e2e-runner` agent/);
  const advice = (dependencies) => /stabilizes: (.*?);/.exec(generated({ 'package.json': { dependencies } }, 'lite')('stack.md'))[1];
  assert.equal(advice({ vue: '3' }), 'Playwright');
  assert.equal(advice({ react: '19', 'react-native': '0.81.0' }), 'Maestro');
  assert.equal(advice({ next: '16', expo: '54' }), 'Playwright for web, Maestro for mobile');
});

test('release.md names a plain migrations folder once', () => {
  const text = generated({ 'go.mod': 'module x\n', 'db/migrations/1_a.sql': '' }, 'standard', { live: 'server' })('release.md');
  assert.match(text, /- Migrations: `db\/migrations`\./);
});

test('the guards in one phrase, only what there is', () => {
  const ask = [{ reason: 'deploys' }];
  assert.equal(guardsText({ ask, files: ['.env*'] }), 'asks before what deploys, and asks before an edit of .env*');
  assert.equal(guardsText({ ask: [], files: ['.env*'] }), 'asks before an edit of .env*');
  assert.equal(guardsText({ ask: [], files: [] }), '');
});
