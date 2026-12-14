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

test('Todo Trabajo descubre avisos administrativos de Tucumán y verifica el destino', async () => {
  const { todoTrabajoTucumanLinks, reviewJobPage } = await import('../server/job-search.js');
  const retail = 'https://supernorte-fixture.com.ar/carreras/asistente';
  const transport = 'https://transportenorte-fixture.com.ar/carreras/administracion';
  const ofertas = [
    { empresa:'Supermercado del Norte', posicion:'Asistente administrativo', provincia:'Tucumán', pais:'Argentina', redirect_url:retail },
    { empresa:'Transporte del Norte', posicion:'Administrativo/a', provincia:'Tucumán', pais:'Argentina', redirect_url:transport },
    { empresa:'Otro comercio', posicion:'Administrativo', provincia:'Salta', pais:'Argentina', redirect_url:'https://otro.example.org/avisos/1' },
    { empresa:'Transporte del Norte', posicion:'Chofer', provincia:'Tucumán', pais:'Argentina', redirect_url:'https://transportenorte-fixture.com.ar/carreras/chofer' },
  ];
  const row = ['$', 'section', null, {id:'busquedas-externas', children:['$', '$L23', null, {jobs:ofertas}]}];
  const page = `<script>self.__next_f.push(${JSON.stringify([1, `1f:${JSON.stringify(row)}\n`])})</script>`;
  assert.deepEqual(todoTrabajoTucumanLinks(page), [
    {url:retail, target:'tucuman_administracion'},
    {url:transport, target:'tucuman_administracion'},
  ]);

  const job = `<title>Asistente administrativo</title><h1>Asistente administrativo</h1>
    <p>Supermercado del Norte en San Miguel de Tucumán. Vacante activa.</p>
    <p>Consultas generales: info@supernorte-fixture.com.ar</p>
    <a href="/postular/asistente">Postularme</a>`;
  const result = reviewJobPage(job, retail, 'tucuman_administracion');
  assert.equal(result.application?.email, undefined);
  assert.equal(result.application?.portalUrl, 'https://supernorte-fixture.com.ar/postular/asistente');
  assert.equal(reviewJobPage(job.replace('San Miguel de Tucumán', 'Salta'), retail, 'tucuman_administracion').application, null);
  assert.equal(reviewJobPage(job.replace('Vacante activa', 'Vacante vencida'), retail, 'tucuman_administracion').application, null);

  const direct = `<title>Administrativo/a</title><h1>Empresa de transporte del Norte</h1>
    <p>Vacante en San Miguel de Tucumán. Enviar CV a rrhh@transportenorte-fixture.com.ar.</p>`;
  assert.equal(reviewJobPage(direct, transport, 'tucuman_administracion').application?.email, 'rrhh@transportenorte-fixture.com.ar');
});
