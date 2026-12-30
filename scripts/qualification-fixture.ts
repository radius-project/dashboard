import fs from 'node:fs';
import path from 'node:path';

export function radiusFixtureResponse(url: string): unknown {
  const applicationId =
    '/planes/radius/local/resourceGroups/demo/providers/Applications.Core/applications/packed-app';
  const environmentId =
    '/planes/radius/local/resourceGroups/demo/providers/Applications.Core/environments/demo';
  const application = {
    id: applicationId,
    name: 'packed-app',
    type: 'Applications.Core/applications',
    properties: { environment: environmentId },
  };
  const environment = {
    id: environmentId,
    name: 'demo',
    type: 'Applications.Core/environments',
    properties: {
      recipes: {
        'Applications.Core/containers': {
          inline: {
            templateKind: 'bicep',
            templatePath: 'fixture.invalid/inline',
          },
        },
      },
    },
  };
  if (url.endsWith('/clusters')) {
    return {
      items: ['packed-cluster', 'isolated-cluster'].map(name => ({
        name,
        authProvider: 'serviceAccount',
      })),
    };
  }
  if (url.includes('/getGraph?')) {
    return JSON.parse(
      fs.readFileSync(
        path.join(
          process.cwd(),
          'packages',
          'app',
          'e2e-tests',
          'fixtures',
          'multi-tier.json',
        ),
        'utf8',
      ),
    );
  }
  const currentApplication = {
    ...application,
    id: applicationId
      .replace('Applications.Core', 'Radius.Core')
      .replace('packed-app', 'current-app'),
    name: 'current-app',
    type: 'Radius.Core/applications',
  };
  if (url.includes(`${currentApplication.id}?`)) return currentApplication;
  if (url.includes('/Radius.Core/applications?'))
    return { value: [currentApplication] };
  if (url.includes('/resourceGroups?')) return { value: [{ name: 'demo' }] };
  if (url.includes('/resources?'))
    return { value: [application, currentApplication, environment] };
  if (url.includes('/providers?')) {
    return {
      value: [
        {
          name: 'Applications.Core',
          resourceTypes: {
            applications: {
              description: 'Applications',
              apiVersions: { '2025-01-01': {}, '2024-01-01': {} },
            },
          },
        },
      ],
    };
  }
  if (url.includes('/resourceTypes/applications?')) {
    return {
      Name: 'applications',
      Description: 'Applications',
      ResourceProviderNamespace: 'Applications.Core',
      APIVersions: { '2025-01-01': {}, '2024-01-01': {} },
      APIVersionList: ['2025-01-01', '2024-01-01'],
    };
  }
  if (url.includes(`${applicationId}?`)) return application;
  if (url.includes(`${environmentId}?`)) return environment;
  if (url.includes('/Applications.Core/applications?'))
    return { value: [application] };
  if (url.includes('/Applications.Core/environments?'))
    return { value: [environment] };
  return { value: [] };
}

export type QualificationScenario = 'normal' | 'empty' | 'partial' | 'slow';

export function isQualificationScenario(
  value: unknown,
): value is QualificationScenario {
  return (
    value === 'normal' ||
    value === 'empty' ||
    value === 'partial' ||
    value === 'slow'
  );
}

// Faults live at the declared HTTP boundary, never in mounted page substitutes.
export async function qualificationResponse(
  url: string,
  scenario: QualificationScenario,
) {
  if (scenario === 'slow' && url.includes('/getGraph?'))
    await new Promise(resolve => setTimeout(resolve, 1500));
  if (scenario === 'partial' && url.includes('/Radius.Core/applications?'))
    return {
      status: 503,
      body: { message: 'Qualification current namespace unavailable' },
    };
  if (scenario === 'empty' && url.includes('/getGraph?'))
    return { status: 200, body: { name: 'empty', resources: [] } };
  if (
    scenario === 'empty' &&
    /\/(?:(?:Applications\.Core|Radius\.Core)\/(?:applications|environments)|resources)\?/.test(
      url,
    )
  )
    return { status: 200, body: { value: [] } };
  return { status: 200, body: radiusFixtureResponse(url) };
}
