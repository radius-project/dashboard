import { createServer, request as proxyRequest, type Server } from 'node:http';
import { once } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  qualificationResponse,
  isQualificationScenario,
  type QualificationScenario,
} from './qualification-fixture.ts';
import {
  qualifyBackendConnections,
  type ObservedProxyRequest,
} from '../packages/backend/qualificationContract.ts';
import {
  startTestBackend,
  qualifyMissingBackendService,
  testBackendConfig,
  type TestCluster,
  type TestHostOptions,
} from '../packages/backend/testUtils.ts';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Expected a TCP server');
  return address.port;
}

async function close(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

class PortConflictError extends Error {}

// Host networking means the reserved port can be taken between release and
// container start, so a bind failure is retried on a fresh port.
async function startContainer(
  image: string,
  clusters: TestCluster[],
  publicBaseUrl?: string,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await startContainerOnce(image, clusters, publicBaseUrl);
    } catch (error) {
      if (!(error instanceof PortConflictError) || attempt >= 3) throw error;
      console.warn(
        `Container port was taken before start (attempt ${attempt}); retrying`,
      );
    }
  }
}

async function startContainerOnce(
  image: string,
  clusters: TestCluster[],
  publicBaseUrl?: string,
) {
  const evidence = process.env.QUALIFICATION_EVIDENCE_DIRECTORY;
  if (!evidence || !path.isAbsolute(evidence)) {
    throw new Error(
      'Container qualification requires an absolute QUALIFICATION_EVIDENCE_DIRECTORY',
    );
  }
  fs.mkdirSync(evidence, { recursive: true });
  const directory = fs.mkdtempSync(path.join(evidence, 'container-host-'));
  const configFor = (listenPort: number) =>
    testBackendConfig(clusters, listenPort, {
      installedFrontend: Boolean(process.env.QUALIFICATION_INSTALLED_CONSUMER),
      basePath: process.env.QUALIFICATION_APP_BASE_PATH,
      mountPath: process.env.QUALIFICATION_PLUGIN_MOUNT_PATH,
      publicBaseUrl,
    });
  const config = path.join(directory, 'app-config.json');
  const name = `radius-qualification-${randomUUID()}`;
  const docker = (args: string[]) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    }).trim();
  const inspected = JSON.parse(docker(['image', 'inspect', image]))[0];
  const runtimeTuple = JSON.parse(
    docker([
      'run',
      '--rm',
      '--pull=never',
      '--entrypoint',
      'node',
      image,
      '-e',
      `const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
     const names = ${JSON.stringify(['@backstage/backend-defaults', '@backstage/plugin-app-backend', '@backstage/plugin-proxy-backend', '@backstage/plugin-auth-backend', '@backstage/plugin-auth-backend-module-guest-provider', '@backstage/plugin-catalog-backend', '@backstage/plugin-kubernetes-backend'])};
     const dependencies = Object.fromEntries(names.map(name => {
       let directory = path.dirname(require.resolve(name));
       for (;;) {
         const file = path.join(directory, 'package.json');
         if (fs.existsSync(file)) { const manifest = JSON.parse(fs.readFileSync(file, 'utf8')); if (manifest.name === name) return [name, manifest.version]; }
         const parent = path.dirname(directory); if (parent === directory) throw new Error('Missing installed package: ' + name); directory = parent;
       }
     }));
     console.log(JSON.stringify({ node: process.version, lockSha256: crypto.createHash('sha256').update(fs.readFileSync('yarn.lock')).digest('hex'), dependencies }));`,
    ]),
  );
  const args = [
    'run',
    '--detach',
    '--pull=never',
    '--network',
    'host',
    '--name',
    name,
    '--env',
    'NODE_ENV=production',
    '--mount',
    `type=bind,source=${config},target=/app/qualification.json,readonly`,
    image,
    'node',
    'packages/backend',
    '--config',
    'qualification.json',
  ];
  fs.writeFileSync(
    path.join(directory, 'image.json'),
    `${JSON.stringify(
      {
        image,
        id: inspected.Id,
        architecture: inspected.Architecture,
        labels: inspected.Config.Labels,
        runtimeTuple,
        command: ['docker', ...args],
        scope:
          process.env.QUALIFICATION_FULL_HOST_JOURNEYS === 'true'
            ? 'full native standalone production journeys'
            : process.env.QUALIFICATION_INSTALLED_CONSUMER
              ? 'installed external entries with real built container backend; not full Phase 5'
              : 'built container baseline; not full Phase 5 installed-host qualification',
      },
      null,
      2,
    )}\n`,
  );
  let started = false;
  const stop = async () => {
    const failures: unknown[] = [];
    try {
      const log = fs.openSync(path.join(directory, 'backend.log'), 'w');
      try {
        const logs = spawnSync('docker', ['logs', name], {
          stdio: ['ignore', log, log],
          timeout: 30_000,
        });
        if (logs.error) throw logs.error;
        if (logs.status !== 0)
          throw new Error(`Could not capture container logs (${logs.status})`);
      } finally {
        fs.closeSync(log);
      }
    } catch (error) {
      failures.push(error);
    }
    try {
      docker(['rm', '--force', name]);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(failures, 'Container cleanup failed');
  };
  try {
    const invalidConfig = path.join(directory, 'missing-service-config.json');
    const probeConfiguration = configFor(0);
    fs.writeFileSync(
      invalidConfig,
      JSON.stringify({
        ...probeConfiguration,
        kubernetes: {
          clusterLocatorMethods:
            probeConfiguration.kubernetes.clusterLocatorMethods,
        },
      }),
    );
    const probeName = `${name}-startup-negative`;
    const probe = spawnSync(
      'docker',
      [
        'run',
        '--pull=never',
        '--network',
        'host',
        '--name',
        probeName,
        '--env',
        'NODE_ENV=production',
        '--mount',
        `type=bind,source=${invalidConfig},target=/app/qualification.json,readonly`,
        image,
        'node',
        'packages/backend',
        '--config',
        'qualification.json',
      ],
      { encoding: 'utf8', timeout: 30_000 },
    );
    const probeLog = `${probe.stdout ?? ''}${probe.stderr ?? ''}`;
    fs.writeFileSync(path.join(directory, 'startup-negative.log'), probeLog);
    try {
      docker(['rm', '--force', probeName]);
    } catch (cleanupError) {
      if (probe.error)
        throw new AggregateError(
          [probe.error, cleanupError],
          'Startup probe and cleanup failed',
        );
      throw cleanupError;
    }
    if (probe.error) throw probe.error;
    if (
      probe.status === 0 ||
      !/Missing required config value.*kubernetes\.serviceLocatorMethod/.test(
        probeLog,
      )
    ) {
      throw new Error(
        'Production backend must reject missing Kubernetes service-locator configuration',
      );
    }
    fs.writeFileSync(
      path.join(directory, 'startup-negative.json'),
      JSON.stringify(
        {
          result: 'passed',
          exitCode: probe.status,
          scope:
            'missing Kubernetes initialization configuration; not all missing-service combinations',
        },
        null,
        2,
      ),
    );
    // Reserve the port only now, so no container run holds it unbound.
    const reservation = createServer();
    const port = await listen(reservation);
    await close(reservation);
    const baseUrl = `http://127.0.0.1:${port}`;
    fs.writeFileSync(config, `${JSON.stringify(configFor(port), null, 2)}\n`);
    docker(args);
    started = true;
    const deadline = Date.now() + 90_000;
    for (;;) {
      if (
        docker(['inspect', '--format', '{{.State.Running}}', name]) !== 'true'
      ) {
        const logs = spawnSync('docker', ['logs', name], {
          encoding: 'utf8',
          timeout: 30_000,
        });
        if (
          /EADDRINUSE|address already in use/i.test(
            `${logs.stdout ?? ''}${logs.stderr ?? ''}`,
          )
        ) {
          throw new PortConflictError(
            `Built backend port ${port} was already in use; see ${directory}`,
          );
        }
        throw new Error(
          `Built backend exited before readiness; see ${directory}`,
        );
      }
      try {
        const response = await fetch(baseUrl, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.ok && (await response.text()).includes('<div id="root">'))
          break;
      } catch (error) {
        if (
          !(
            error instanceof TypeError &&
            error.cause &&
            typeof error.cause === 'object' &&
            'code' in error.cause &&
            error.cause.code === 'ECONNREFUSED'
          ) &&
          !(error instanceof Error && error.name === 'TimeoutError')
        )
          throw error;
      }
      if (Date.now() >= deadline)
        throw new Error(`Built backend readiness timed out; see ${directory}`);
      await setTimeout(250);
    }
    console.log(`Built-container evidence: ${directory}`);
    return { baseUrl, backend: { stop }, evidenceDirectory: directory };
  } catch (error) {
    const retryable = error instanceof PortConflictError;
    // A retried port conflict must not leave failure evidence behind.
    if (!retryable) {
      fs.writeFileSync(
        path.join(directory, 'failure.txt'),
        `${String(error)}\n`,
      );
    }
    if (started) {
      try {
        await stop();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Container startup and cleanup failed',
        );
      }
    }
    if (retryable) fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  const consumer = process.env.QUALIFICATION_INSTALLED_CONSUMER;
  const fullHost = process.env.QUALIFICATION_FULL_HOST_JOURNEYS === 'true';
  const journeys = Boolean(consumer) || fullHost;
  const image = process.env.QUALIFICATION_CONTAINER_IMAGE;
  const installedBackend = process.env.QUALIFICATION_INSTALLED_BACKEND;
  let backendFactory: TestHostOptions['backendFactory'];
  if (installedBackend) {
    const entry = path.join(
      installedBackend,
      'browser',
      'backend-composition.cjs',
    );
    const composition: {
      createRadiusBackend: NonNullable<TestHostOptions['backendFactory']>;
    } = createRequire(import.meta.url)(entry);
    if (typeof composition.createRadiusBackend !== 'function') {
      throw new Error('Clean built backend is missing its composition export');
    }
    backendFactory = composition.createRadiusBackend;
    const result = await qualifyMissingBackendService(backendFactory);
    const evidence = process.env.QUALIFICATION_EVIDENCE_DIRECTORY;
    if (!evidence || !path.isAbsolute(evidence))
      throw new Error('Clean backend requires persistent evidence');
    fs.mkdirSync(evidence, { recursive: true });
    fs.writeFileSync(
      path.join(evidence, 'missing-service.json'),
      `${JSON.stringify(result, null, 2)}\n`,
    );
  }
  if (consumer && !image)
    throw new Error(
      'Installed frontend/backend journeys require a built container image',
    );
  let forbidden: boolean | 'graph' = false;
  let scenario: QualificationScenario = 'normal';
  let forbiddenConnection: string | undefined;
  const observed: ObservedProxyRequest[] = [];
  const upstreamRequests: { method: string; path: string; status: number }[] =
    [];
  const upstream = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (
      journeys &&
      request.method === 'POST' &&
      request.url === '/__qualification/scenario'
    ) {
      const body: Buffer[] = [];
      for await (const chunk of request) body.push(Buffer.from(chunk));
      const value: unknown = JSON.parse(Buffer.concat(body).toString('utf8'));
      if (!isQualificationScenario(value)) {
        response.writeHead(400).end('Unknown qualification scenario');
        return;
      }
      scenario = value;
      response.end('{}');
      return;
    }
    if (
      journeys &&
      request.method === 'POST' &&
      request.url === '/__qualification/forbidden'
    ) {
      const body: Buffer[] = [];
      for await (const chunk of request) body.push(Buffer.from(chunk));
      const value: unknown = JSON.parse(Buffer.concat(body).toString('utf8'));
      if (typeof value !== 'boolean' && value !== 'graph') {
        response
          .writeHead(400)
          .end('Expected a boolean or graph authorization policy');
        return;
      }
      forbidden = value;
      response.end('{}');
      return;
    }
    const connection = request.url?.startsWith('/isolated-cluster/')
      ? 'isolated-cluster'
      : 'packed-cluster';
    const credential =
      connection === 'isolated-cluster'
        ? 'isolated-test-token'
        : 'standalone-test-token';
    observed.push({
      method: request.method ?? '',
      url: request.url ?? '',
      authorization: request.headers.authorization,
    });
    const result = journeys
      ? await qualificationResponse(
          decodeURIComponent(request.url ?? ''),
          scenario,
        )
      : { status: 200, body: { value: [] } };
    const status =
      journeys && request.headers.authorization !== `Bearer ${credential}`
        ? 401
        : forbidden === true ||
            (forbidden === 'graph' && request.url?.includes('/getGraph')) ||
            request.url?.includes('/forbidden') ||
            forbiddenConnection === connection
          ? 403
          : result.status;
    upstreamRequests.push({
      method: request.method ?? '',
      path: request.url ?? '',
      status,
    });
    if (status !== 200) {
      response.writeHead(status).end(
        JSON.stringify({
          message:
            status === 503
              ? 'Qualification current namespace unavailable'
              : 'Upstream policy denied access to Radius',
        }),
      );
      return;
    }
    response.end(JSON.stringify(result.body));
  });
  const upstreamPort = await listen(upstream);
  let backend: { stop(): Promise<void> } | undefined;
  const failures: unknown[] = [];
  let ingress: Server | undefined;
  let target = '';
  try {
    let publicBaseUrl: string | undefined;
    if (fullHost) {
      const basePath = process.env.QUALIFICATION_APP_BASE_PATH ?? '';
      ingress = createServer((request, response) => {
        if (!target) {
          response.writeHead(503).end('Host backend is starting');
          return;
        }
        let url = request.url ?? '/';
        if (basePath && (url === basePath || url.startsWith(`${basePath}/`))) {
          url = url.slice(basePath.length) || '/';
        }
        const outgoing = proxyRequest(
          new URL(url, target),
          {
            method: request.method,
            headers: request.headers,
          },
          upstreamResponse => {
            if (!upstreamResponse.statusCode) {
              failures.push(
                new Error('Host ingress received no upstream status'),
              );
              response.writeHead(502).end();
              return;
            }
            response.writeHead(
              upstreamResponse.statusCode,
              upstreamResponse.headers,
            );
            upstreamResponse.pipe(response);
          },
        );
        outgoing.on('error', error => {
          failures.push(error);
          response.writeHead(502).end('Host ingress failed');
        });
        request.pipe(outgoing);
      });
      publicBaseUrl = `http://127.0.0.1:${await listen(ingress)}`;
    }
    const clusters: TestCluster[] = [
      {
        name: journeys ? 'packed-cluster' : 'standalone-test-cluster',
        url: `http://127.0.0.1:${upstreamPort}${journeys ? '/packed-cluster' : ''}`,
        authProvider: 'serviceAccount',
        serviceAccountToken: 'standalone-test-token',
      },
      ...(journeys
        ? [
            {
              name: 'isolated-cluster',
              url: `http://127.0.0.1:${upstreamPort}/isolated-cluster`,
              authProvider: 'serviceAccount' as const,
              serviceAccountToken: 'isolated-test-token',
            },
          ]
        : []),
    ];
    const started = image
      ? await startContainer(image, clusters, publicBaseUrl)
      : await startTestBackend(clusters, {
          basePath: process.env.QUALIFICATION_APP_BASE_PATH,
          mountPath: process.env.QUALIFICATION_PLUGIN_MOUNT_PATH,
          publicBaseUrl,
          backendFactory,
        });
    backend = started.backend;
    target = started.baseUrl;
    const baseUrl = publicBaseUrl ?? started.baseUrl;
    const response = await fetch(
      `${baseUrl}${process.env.QUALIFICATION_APP_BASE_PATH ?? ''}`,
    );
    if (!response.ok || !(await response.text()).includes('<div id="root">')) {
      throw new Error('The real backend must serve the built standalone app');
    }
    if (journeys) {
      const result = await qualifyBackendConnections({
        baseUrl,
        clusters,
        requests: observed,
        denyConnection(name) {
          forbiddenConnection = name;
        },
      });
      const directory =
        'evidenceDirectory' in started
          ? started.evidenceDirectory
          : process.env.QUALIFICATION_EVIDENCE_DIRECTORY;
      if (typeof directory !== 'string')
        throw new Error('Backend qualification requires persistent evidence');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(
        path.join(directory, 'connection-isolation.json'),
        `${JSON.stringify(result, null, 2)}\n`,
      );
    }
    const require = createRequire(import.meta.url);
    const child = spawn(
      process.execPath,
      journeys
        ? [
            path.join(process.cwd(), 'scripts', 'qualify-plugin-host.ts'),
            consumer ?? process.cwd(),
            '--installed',
          ]
        : [
            require.resolve('@playwright/test/cli'),
            'test',
            '--workers=1',
            '--retries=0',
            '--reporter=line',
            ...process.argv.slice(2),
          ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          ...(journeys
            ? {
                QUALIFICATION_BACKEND_URL: baseUrl,
                QUALIFICATION_UPSTREAM_URL: `http://127.0.0.1:${upstreamPort}`,
                ...(fullHost
                  ? { QUALIFICATION_STANDALONE_ORIGIN: baseUrl }
                  : {}),
              }
            : {}),
          ...('evidenceDirectory' in started
            ? {
                QUALIFICATION_EVIDENCE_DIRECTORY: started.evidenceDirectory,
              }
            : {}),
          PLAYWRIGHT_URL: baseUrl,
          PLAYWRIGHT_DISABLE_WEBSERVER: 'true',
          PLAYWRIGHT_BROWSER_CHANNEL:
            process.env.PLAYWRIGHT_BROWSER_CHANNEL ?? 'chromium',
          STANDALONE_QUALIFICATION: 'true',
        },
      },
    );
    child.on('error', error => console.error(error));
    const [code] = await once(child, 'exit');
    if (
      'evidenceDirectory' in started &&
      typeof started.evidenceDirectory === 'string'
    ) {
      fs.writeFileSync(
        path.join(started.evidenceDirectory, 'journeys.json'),
        `${JSON.stringify(
          {
            suite: fullHost
              ? 'standalone shared production journeys'
              : consumer
                ? 'installed external legacy/native shared journeys'
                : 'standalone baseline',
            result: code === 0 ? 'passed' : 'failed',
            upstreamRequests,
            phase5Complete: false,
          },
          null,
          2,
        )}\n`,
      );
    }
    if (code !== 0)
      throw new Error(`Standalone browser qualification failed (${code})`);
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await backend?.stop();
    } catch (error) {
      failures.push(error);
    }
    try {
      await close(upstream);
    } catch (error) {
      failures.push(error);
    }
    try {
      if (ingress) await close(ingress);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      'Standalone qualification and cleanup failed',
    );
}

main().then(
  () => process.exit(0),
  error => {
    console.error(error);
    process.exit(1);
  },
);
