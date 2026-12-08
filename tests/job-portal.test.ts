import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('portal service is disabled without an explicit local setting and never touches sales records', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-job-portal-'));
  const old = process.env.CENTRAL_DATA_DIR;
  const oldEnabled = process.env.CENTRAL_JOB_PORTAL_ENABLED;
  process.env.CENTRAL_DATA_DIR = dir;
  delete process.env.CENTRAL_JOB_PORTAL_ENABLED;
  try {
    const { runPortalApplications } = await import('../server/job-portal.js');
    assert.equal((await runPortalApplications()).processed, 0);
    assert.equal(fs.existsSync(path.join(dir, 'central_comercial_db.json')), false);
  } finally {
    if (old === undefined) delete process.env.CENTRAL_DATA_DIR; else process.env.CENTRAL_DATA_DIR = old;
    if (oldEnabled === undefined) delete process.env.CENTRAL_JOB_PORTAL_ENABLED; else process.env.CENTRAL_JOB_PORTAL_ENABLED = oldEnabled;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
