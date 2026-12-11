import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {commercialInterest} from '../src/reply-intent.js';

test('only explicit positive commercial replies count as interest', () => {
  assert.equal(commercialInterest('Me interesa probar Open Voley'), 'positive');
  assert.equal(commercialInterest('How much does it cost?'), 'positive');
  assert.equal(commercialInterest('No me interesa el precio ni la demo'), 'negative');
  assert.equal(commercialInterest('Not interested in a trial'), 'negative');
  assert.equal(commercialInterest('Gracias, enviamos la información al sector correspondiente'), 'unknown');
  assert.equal(commercialInterest('Recibimos su mensaje. Nos comunicaremos pronto'), 'unknown');
});
