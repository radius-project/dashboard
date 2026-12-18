import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  qualificationResponse,
  isQualificationScenario,
} from './qualification-fixture.ts';

test('partial namespace faults keep legacy data and the failure status distinct', async () => {
  const legacy = await qualificationResponse(
    '/Applications.Core/applications?api-version=fixture',
    'partial',
  );
  const current = await qualificationResponse(
    '/Radius.Core/applications?api-version=fixture',
    'partial',
  );
  assert.equal(legacy.status, 200);
  assert.deepEqual(current, {
    status: 503,
    body: { message: 'Qualification current namespace unavailable' },
  });
  assert.notDeepEqual(legacy.body, { value: [] });
  const recovered = await qualificationResponse(
    '/Radius.Core/applications?api-version=fixture',
    'normal',
  );
  assert.equal(recovered.status, 200);
  assert.notDeepEqual(recovered.body, { value: [] });
});

test('empty inventory and graph do not replace detail resources or metadata', async () => {
  assert.deepEqual(
    await qualificationResponse(
      '/Applications.Core/applications?api-version=fixture',
      'empty',
    ),
    {
      status: 200,
      body: { value: [] },
    },
  );
  assert.deepEqual(
    await qualificationResponse(
      '/packed-app/getGraph?api-version=fixture',
      'empty',
    ),
    {
      status: 200,
      body: { name: 'empty', resources: [] },
    },
  );
  const detail =
    '/planes/radius/local/resourceGroups/demo/providers/Applications.Core/applications/packed-app?api-version=fixture';
  assert.deepEqual(
    await qualificationResponse(detail, 'empty'),
    await qualificationResponse(detail, 'normal'),
  );
  const metadata =
    '/planes/radius/local/providers/Applications.Core/resourceTypes/applications?api-version=fixture';
  const normalMetadata = await qualificationResponse(metadata, 'normal');
  assert.notDeepEqual(normalMetadata.body, { value: [] });
  assert.deepEqual(
    await qualificationResponse(metadata, 'empty'),
    normalMetadata,
  );
});

test('scenario control rejects unknown and non-string values', () => {
  for (const value of ['normal', 'empty', 'partial', 'slow'])
    assert.equal(isQualificationScenario(value), true);
  for (const value of ['', 'skip', {}, undefined, true])
    assert.equal(isQualificationScenario(value), false);
});
