'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parse } = require('yaml');
const { validate } = require('@forge/manifest');

const { app } = require('./helpers/forge');

const root = join(__dirname, '..');
const manifest = parse(readFileSync(join(root, 'manifest.yml'), 'utf8'));
const { modules } = manifest;
const functions = new Map(modules.function.map((entry) => [entry.key, entry.handler]));

test('every declared Forge function handler is exported', () => {
  for (const handler of functions.values()) {
    const [file, name] = handler.split('.');
    assert.equal(file, 'index');
    assert.equal(typeof app[name], 'function', handler);
  }
});

test('project page module points at existing packaged Custom UI directory and resolver', () => {
  const page = modules['jira:projectPage'][0];
  assert.equal(page.title, 'Empty Shelf');
  assert.ok(functions.has(page.resolver.function));
  const resource = manifest.resources.find((entry) => entry.key === page.resource);
  assert.ok(resource, 'resource declared');
  const distDir = join(root, resource.path);
  assert.ok(existsSync(join(distDir, 'index.html')), 'packaged index.html exists');
  assert.ok(existsSync(join(distDir, 'styles.css')), 'packaged styles.css exists');
  assert.ok(existsSync(join(distDir, 'app.js')), 'packaged app.js exists');
});

const FORGE_APP_ID_RE =
  /^ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('manifest enforces least scopes, declares bin-state entity, and uses a valid Forge app ARI (placeholder or registered UUID)', () => {
  assert.deepEqual(manifest.permissions, {
    scopes: ['read:jira-work', 'write:jira-work', 'storage:app'],
  });
  assert.match(manifest.app.id, FORGE_APP_ID_RE);
  assert.equal(manifest.app.runtime.name, 'nodejs24.x');
  const entities = manifest.app?.storage?.entities ?? [];
  const binEntity = entities.find((e) => e.name === 'bin-state');
  assert.ok(binEntity, 'bin-state custom entity declared for atomic KVS transactions');
  assert.equal(binEntity.attributes.version.type, 'integer');
  assert.equal(binEntity.attributes.cycle.type, 'integer');
  assert.equal(binEntity.attributes.pendingOwner.type, 'string');
});

test('the Rovo agent and MCP share one read-only action', () => {
  const [action] = modules.action;
  assert.equal(modules.action.length, 1);
  assert.equal(action.actionVerb, 'GET');
  assert.ok(functions.has(action.function));
  assert.deepEqual(modules['rovo:agent'][0].actions, [action.key]);
  assert.deepEqual(modules['rovo:mcp'][0].tools, [action.key]);
});

test('manifest passes the shipped offline @forge/manifest validator', async () => {
  const result = await validate(false, join(root, 'manifest.yml'));
  assert.deepEqual(
    (result.errors ?? []).map((error) => error.message),
    [],
  );
  assert.equal(result.success, true);
});
