import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { detect } from '../scripts/lib/detect.mjs';
import { agentsFor, plan, THRESHOLDS, warnings } from '../scripts/lib/plan.mjs';
import { HOOK_PARTS, planParts, specsOf } from '../scripts/hooks/context.mjs';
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
    const { files } = setup('nx-expo', level);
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
  assert.match(file(files, '.claude/hecpack/stack.md').content, /## Validation\n\n- typecheck \+ lint \+ test: `npx nx run-many/);
  assert.match(file(files, '.claude/hecpack/project-map.md').content, /## apps\/mobile \(@demo\/mobile\)\n\nThe phone app/);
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
  assert.match(file(vite.files, '.claude/hecpack/stack.md').content, /## E2E\n\n- `npm run e2e`/);
  const lite = setup('ts-vite', 'lite');
  assert.ok(!Object.keys(json(lite.files, 'context-map').agents).some((name) => name.startsWith('hecpack:') && name !== 'hecpack:checker'));
  const nx = setup('nx-expo', 'deep');
  const nxMap = JSON.parse(file(nx.files, '.claude/hecpack/context-map.json').content);
  assert.ok('hecpack:designer' in nxMap.agents && !('hecpack:e2e-runner' in nxMap.agents));
  assert.match(file(nx.files, '.claude/hecpack/stack.md').content, /## E2E\n\n- No e2e suite found\. Worth adding/);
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
    }
    assert.deepEqual(map.types.docs, ['hecpack:core/session.md'], 'the [docs] set is the session rules only');
    assert.equal(map.tags.docs, 'docs');
    assert.equal(map.types.code.includes('hecpack:core/coordination.md#Audit fix batches'), level === 'deep', level);
    const claude = files.find((item) => item.id === 'claudeMd').content;
    assert.match(claude, /## hecpack\n[\s\S]*### Compact instructions[\s\S]*the builder's behavior list/);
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
  assert.equal(plain.contextReminders, false);
  assert.deepEqual(plain.agentModels['hecpack:builder'], { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] });
  assert.deepEqual(plain.guards, { userRuns: true, manifests: true, readOnlyAgents: true });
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

test('every injected set fits the registered hook parts, with an architecture adopted', () => {
  const root = scratch();
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('.claude/hecpack/architecture.md', `# Architecture\n\n${'- a rule with its why, one line of a typical size for an accepted architecture.\n'.repeat(80)}`);
  for (const level of ['lite', 'standard', 'deep']) {
    const { files } = setup('nx-expo', level);
    for (const item of files) put(item.path, item.content);
    const map = json(files, 'context-map');
    for (const list of [...Object.values(map.types), ...Object.values(map.agents)]) {
      const at = list.indexOf('.claude/hecpack/stack.md');
      if (list.some((spec) => spec.startsWith('hecpack:core/code.md') || spec === 'hecpack:core/workflow.md')) list.splice(at + 1, 0, '.claude/hecpack/architecture.md');
    }
    for (const [name, specs] of [...Object.entries(map.types), ...Object.entries(map.agents)]) {
      const parts = planParts({ manifest: map, specs, root });
      assert.ok(parts.length <= HOOK_PARTS - 1, `${level} ${name}: ${parts.length} parts, keep one spare for the project's own rules`);
    }
    assert.ok(specsOf(['code'], map.types).length);
    // Above lite an [S] is the session's own small change: it carries the code rules the builder would have had.
    if (level !== 'lite') {
      assert.equal(map.tags.s, 'small');
      assert.ok(map.types.small.includes('hecpack:core/code.md') && map.types.small.includes('hecpack:core/workflow.md'));
    } else assert.equal(map.tags.s, 'code');
  }
});
