import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('remote search includes public job posts and follows individual vacancies from job boards', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'central-job-sources-'));
  const previous = process.env.CENTRAL_DATA_DIR;
  process.env.CENTRAL_DATA_DIR = directory;
  try {
    const {jobSearchLinks, jobListingLinks} = await import('../server/job-search.js');
    const results = `<rss><channel>
      <item><title>Asistente remoto</title><link>https://ar.linkedin.com/jobs/view/asistente-remoto-123</link></item>
      <item><title>Perfil personal</title><link>https://www.linkedin.com/in/persona/</link></item>
      <item><title>Oferta social pública</title><link>https://www.instagram.com/p/ABC123/</link></item>
      <item><title>Perfil social</title><link>https://www.instagram.com/empresa/</link></item>
    </channel></rss>`;
    assert.deepEqual(jobSearchLinks(results), [
      'https://ar.linkedin.com/jobs/view/asistente-remoto-123',
      'https://www.instagram.com/p/ABC123/',
    ]);
    const listing = `<a href="/ofertas-de-trabajo/oferta-de-trabajo-de-administrativo-123">Postular</a>
      <a href="/ofertas-de-trabajo/oferta-de-trabajo-de-administrativo-123">Duplicado</a>
      <a href="https://otra-empresa.com/jobs/123">Anuncio ajeno</a>`;
    assert.deepEqual(jobListingLinks(listing, 'https://ar.computrabajo.com/trabajo-de-administrativo-en-remoto'), [
      'https://ar.computrabajo.com/ofertas-de-trabajo/oferta-de-trabajo-de-administrativo-123',
    ]);
  } finally {
    if (previous === undefined) delete process.env.CENTRAL_DATA_DIR;
    else process.env.CENTRAL_DATA_DIR = previous;
    fs.rmSync(directory, {recursive:true, force:true});
  }
});
