import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';

test('an incomplete release cannot overwrite the active version and can be activated after repair', async t => {
  const directory = mkdtempSync(join(tmpdir(),'central-updater-'));
  const original = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = directory;
  t.after(() => {
    if (original === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = original;
    rmSync(directory,{recursive:true,force:true});
  });

  const runtime = join(directory,'CentralComercial','runtime');
  const installed = 'a'.repeat(40), update = 'b'.repeat(40);
  const write = (target, data = '') => {
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,data);
  };
  const prepare = sha => {
    for (const file of ['dist/index.html','desktop/start.mjs','server.ts']) {
      write(join(runtime,'releases',sha,file));
    }
  };
  const {activeRelease, activatePreparedRelease, activateRelease, rememberPreparedRelease} = await import('../desktop/auto-update.mjs');
  prepare(installed);
  activateRelease(installed);
  prepare(update);
  rememberPreparedRelease(update,installed);
  rmSync(join(runtime,'releases',update,'desktop','start.mjs'));
  assert.throws(activatePreparedRelease,/actualización preparada está incompleta/);
  assert.equal(activeRelease(),installed);
  assert.ok(existsSync(join(runtime,'pending-release.json')));

  prepare(update);
  assert.equal(activatePreparedRelease(),update);
  assert.equal(activeRelease(),update);
  assert.equal(activatePreparedRelease(),null);
});
