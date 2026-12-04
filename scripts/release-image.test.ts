import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runReleaseImage } from './release-image.ts';
import type { CommandResult, CommandRunner } from './release-image.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'ghcr.io/radius-project/dashboard';
const builtImage = `${repository}:edge`;
const revisionLabel = 'org.opencontainers.image.revision';
const versionLabel = 'org.opencontainers.image.version';
const digest = `sha256:${'d'.repeat(64)}`;
const pinned = `${repository}@${digest}`;
let fixture: string;
let revision: string;

function git(args: string[]): CommandResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(fixture, 'gitconfig'),
    GIT_CONFIG_COUNT: '0',
  };
  for (const name of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_CONFIG_PARAMETERS',
  ]) {
    delete env[name];
  }
  const result = spawnSync('git', args, {
    cwd: fixture,
    encoding: 'utf8',
    env,
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, 'Git must exit normally');
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

before(() => {
  fixture = mkdtempSync(join(tmpdir(), 'dashboard-release-image-'));
  for (const args of [
    ['init', '--quiet'],
    [
      '-c',
      'user.name=Image test',
      '-c',
      'user.email=image-test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      'fixture',
    ],
  ]) {
    const result = git(args);
    assert.equal(result.status, 0, result.stderr);
  }
  const result = git(['rev-parse', '--verify', 'HEAD']);
  assert.equal(result.status, 0, result.stderr);
  revision = result.stdout.trim();
});

after(() => {
  if (fixture) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function releaseEnv(version = '0.60.0'): NodeJS.ProcessEnv {
  return {
    REL_VERSION: version,
    REL_CHANNEL: '0.60',
    GITHUB_REF: `refs/tags/v${version}`,
    GITHUB_SHA: 'b'.repeat(40),
    CI_PUBLISH_RELEASE: 'true',
    BUILT_IMAGE: builtImage,
  };
}

type Metadata = {
  Id: string;
  Os: string;
  Architecture: string;
  Variant?: string;
  Config: { Labels: Record<string, string> };
};

function metadata(version: string, id = 'different-local-build'): Metadata {
  return {
    Id: id,
    Os: 'linux',
    Architecture: 'amd64',
    Config: { Labels: { [revisionLabel]: revision, [versionLabel]: version } },
  };
}

function manifestDescriptor() {
  return {
    Descriptor: {
      mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
      digest,
      platform: { os: 'linux', architecture: 'amd64' },
    },
  };
}

function attestationDescriptor() {
  return {
    Descriptor: {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: `sha256:${'e'.repeat(64)}`,
      platform: { os: 'unknown', architecture: 'unknown' },
      annotations: {
        'vnd.docker.reference.type': 'attestation-manifest',
        'vnd.docker.reference.digest': digest,
      },
    },
  };
}

type ScenarioOptions = {
  architecture?: 'amd64' | 'arm64';
  present?: boolean;
  remote?: Metadata;
  local?: Metadata;
  manifest?: unknown;
  manifestOutput?: string;
  queryError?: string;
  memberError?: string;
  gitError?: string;
  missingAfterPush?: boolean;
  missingMessage?: string;
};

function scenario(version = '0.60.0', options: ScenarioOptions = {}) {
  const reference = `${repository}:${options.architecture ? `staging-${options.architecture}-` : ''}${version}`;
  let present = options.present ?? false;
  let remote = options.remote ?? metadata(version, 'original-published-build');
  let local = options.local ?? metadata(version);
  const calls: { command: string; args: string[] }[] = [];
  const logs: string[] = [];
  const ok = (value = ''): CommandResult => ({
    status: 0,
    stdout: value,
    stderr: '',
  });
  const run: CommandRunner = (command, args) => {
    calls.push({ command, args });
    if (command === 'git') {
      assert.deepEqual(args, ['rev-parse', '--verify', 'HEAD']);
      return options.gitError
        ? { status: 1, stdout: '', stderr: options.gitError }
        : git(args);
    }
    assert.equal(command, 'docker');
    if (args[0] === 'buildx') {
      assert.deepEqual(args, [
        'buildx',
        'imagetools',
        'inspect',
        '--raw',
        reference,
      ]);
      if (options.queryError) {
        return { status: 1, stdout: '', stderr: options.queryError };
      }
      return present
        ? ok('{}')
        : {
            status: 1,
            stdout: '',
            stderr:
              options.missingMessage ?? `ERROR: ${reference}: not found\n`,
          };
    }
    if (args[0] === 'manifest') {
      assert.deepEqual(args, ['manifest', 'inspect', '--verbose', reference]);
      assert.ok(present, 'Members are inspected only for an existing tag');
      if (options.memberError) {
        return { status: 1, stdout: '', stderr: options.memberError };
      }
      return ok(
        options.manifestOutput ??
          JSON.stringify(options.manifest ?? manifestDescriptor()),
      );
    }
    if (args[0] === 'image') {
      assert.equal(args[1], 'inspect');
      assert.ok(args[2] === builtImage || args[2] === pinned);
      return ok(JSON.stringify([args[2] === builtImage ? local : remote]));
    }
    if (args[0] === 'pull') {
      assert.deepEqual(args, [
        'pull',
        '--platform',
        `linux/${options.architecture ?? 'amd64'}`,
        pinned,
      ]);
      return ok();
    }
    if (args[0] === 'tag' && args[1] === pinned) {
      assert.equal(args[2], builtImage);
      local = remote;
      return ok();
    }
    if (args[0] === 'push') {
      assert.equal(args[1], reference);
      present = !options.missingAfterPush;
      remote = local;
      return ok();
    }
    assert.ok(
      args[0] === 'build' || args[0] === 'tag',
      `Unexpected command: docker ${args.join(' ')}`,
    );
    return ok();
  };
  return {
    run,
    calls,
    logs,
    log: (message: string) => logs.push(message),
    setRemote: (value: Metadata) => {
      present = true;
      remote = value;
    },
  };
}

function dockerCalls(
  state: ReturnType<typeof scenario>,
  verb: string,
): string[][] {
  return state.calls
    .filter(call => call.command === 'docker' && call.args[0] === verb)
    .map(call => call.args);
}

function parsedEnvironment(ref: string): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), 'dashboard-release-version-'));
  try {
    const environmentFile = join(directory, 'github-env');
    const result = spawnSync(
      process.platform === 'win32' ? 'python' : 'python3',
      [join(root, '.github', 'scripts', 'get_release_version.py')],
      {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_REF: ref, GITHUB_ENV: environmentFile },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(
      readFileSync(environmentFile, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const entry of [
  {
    name: 'RC',
    ref: 'refs/tags/v0.60.0-rc.1',
    version: '0.60.0-rc.1',
    channel: '0.60.0-rc.1',
    release: true,
  },
  {
    name: 'final',
    ref: 'refs/tags/v0.60.0',
    version: '0.60.0',
    channel: '0.60',
    release: true,
  },
  {
    name: 'patch',
    ref: 'refs/tags/v0.60.1',
    version: '0.60.1',
    channel: '0.60',
    release: true,
  },
  {
    name: 'fork release',
    ref: 'refs/tags/v0.60.0',
    version: '0.60.0',
    channel: '0.60',
    release: false,
  },
  {
    name: 'main edge',
    ref: 'refs/heads/main',
    version: 'edge',
    channel: 'edge',
    release: false,
  },
  {
    name: 'pull request',
    ref: 'refs/pull/123/merge',
    version: 'pr-123',
    channel: 'edge',
    release: false,
  },
]) {
  test(`${entry.name}: actual build receives checkout provenance and only releases stage full-version tags`, () => {
    const parsed = parsedEnvironment(entry.ref);
    assert.equal(parsed.REL_VERSION, entry.version);
    assert.equal(parsed.REL_CHANNEL, entry.channel);
    const env: NodeJS.ProcessEnv = {
      ...releaseEnv(entry.version),
      ...parsed,
      GITHUB_REF: entry.ref,
      CI_PUBLISH_RELEASE: String(entry.release),
    };
    const state = scenario(entry.version);
    runReleaseImage('build', env, state.run, state.log);
    const [build] = dockerCalls(state, 'build');
    assert.deepEqual(build, [
      'build',
      '.',
      '-f',
      join('packages', 'backend', 'Dockerfile'),
      '-t',
      builtImage,
      '--label',
      `${revisionLabel}=${revision}`,
      '--label',
      `${versionLabel}=${entry.version}`,
      ...(entry.release ? ['--platform', 'linux/amd64'] : []),
    ]);
    assert.notEqual(revision, env.GITHUB_SHA);
    if (entry.release) {
      runReleaseImage('stage', env, state.run, state.log);
      assert.deepEqual(dockerCalls(state, 'tag'), [
        ['tag', builtImage, `${repository}:${entry.version}`],
      ]);
      assert.deepEqual(dockerCalls(state, 'push'), [
        ['push', `${repository}:${entry.version}`],
      ]);
      assert.equal(
        dockerCalls(state, 'buildx').length,
        3,
        'Probe before build, before push, and after publication',
      );
      assert.equal(
        dockerCalls(state, 'manifest').length,
        1,
        'Inspect members only after publication creates the tag',
      );
    } else {
      assert.equal(dockerCalls(state, 'buildx').length, 0);
      assert.equal(dockerCalls(state, 'manifest').length, 0);
      assert.throws(
        () => runReleaseImage('stage', env, state.run, state.log),
        /requires CI_PUBLISH_RELEASE=true/,
      );
      assert.equal(dockerCalls(state, 'push').length, 0);
    }
  });
}

for (const version of ['0.60.0', '0.60.0-amd64', '0.60.0-arm64']) {
  for (const architecture of ['amd64', 'arm64'] as const) {
    test(`${version} ${architecture}: build, stage and reuse a tag outside the release namespace`, () => {
      const image = metadata(version);
      image.Architecture = architecture;
      if (architecture === 'arm64') {
        image.Variant = 'v8';
      }
      const manifest = manifestDescriptor();
      manifest.Descriptor.platform.architecture = architecture;
      const state = scenario(version, {
        architecture,
        local: image,
        remote: image,
        manifest,
      });
      const env = { ...releaseEnv(version), RELEASE_ARCH: architecture };
      runReleaseImage('build', env, state.run, state.log);
      runReleaseImage('stage', env, state.run, state.log);
      runReleaseImage('build', env, state.run, state.log);
      assert.deepEqual(dockerCalls(state, 'build')[0].slice(-2), [
        '--platform',
        `linux/${architecture}`,
      ]);
      assert.equal(dockerCalls(state, 'build').length, 1);
      assert.deepEqual(dockerCalls(state, 'push'), [
        ['push', `${repository}:staging-${architecture}-${version}`],
      ]);
      assert.deepEqual(dockerCalls(state, 'tag').at(-1), [
        'tag',
        pinned,
        builtImage,
      ]);
    });
  }
}

test('staging tags reject versions that exceed the Docker tag length limit', () => {
  const version = `0.60.0-${'a'.repeat(110)}`;
  const state = scenario(version);
  assert.throws(
    () =>
      runReleaseImage(
        'build',
        { ...releaseEnv(version), RELEASE_ARCH: 'arm64' },
        state.run,
      ),
    /tag exceeds 128 characters/,
  );
  assert.equal(state.calls.length, 0);
});

test('unsupported release architectures fail before invoking Docker', () => {
  const state = scenario();
  assert.throws(
    () =>
      runReleaseImage(
        'build',
        { ...releaseEnv(), RELEASE_ARCH: 's390x' },
        state.run,
      ),
    /Unsupported RELEASE_ARCH/,
  );
  assert.equal(state.calls.length, 0);
});

test('ARM64 pull request builds verify the native image without publishing', () => {
  const image = metadata('pr-123');
  image.Architecture = 'arm64';
  const state = scenario('pr-123', { local: image });
  const env = { REL_VERSION: 'pr-123', RELEASE_ARCH: 'arm64' };
  runReleaseImage('build', env, state.run, state.log);
  assert.equal(dockerCalls(state, 'buildx').length, 0);
  assert.equal(dockerCalls(state, 'push').length, 0);
  image.Variant = 'v9';
  assert.throws(
    () => runReleaseImage('build', env, state.run, state.log),
    /platform is .*expected linux\/arm64/,
  );
});

type PublicationOptions = {
  existing?: boolean;
  missingArm?: boolean;
  conflictingArm?: boolean;
  finalPlatforms?: string[];
  missingAfterCreate?: boolean;
  queryError?: boolean;
  createError?: boolean;
};

function publicationScenario(options: PublicationOptions = {}) {
  const reference = `${repository}:0.60.0`;
  const digests = { amd64: digest, arm64: `sha256:${'a'.repeat(64)}` };
  let published = options.existing ?? false;
  const creates: string[][] = [];
  const run: CommandRunner = (command, args) => {
    const ok = (value: unknown = ''): CommandResult => ({
      status: 0,
      stdout: typeof value === 'string' ? value : JSON.stringify(value),
      stderr: '',
    });
    if (command === 'git') {
      return git(args);
    }
    assert.equal(command, 'docker');
    if (args.slice(0, 3).join(' ') === 'buildx imagetools create') {
      creates.push(args);
      if (options.createError) {
        return { status: 1, stdout: '', stderr: 'registry write denied' };
      }
      assert.deepEqual(args.slice(3), [
        '--tag',
        reference,
        `${repository}@${digests.amd64}`,
        `${repository}@${digests.arm64}`,
      ]);
      published = !options.missingAfterCreate;
      return ok();
    }
    if (args.slice(0, 3).join(' ') === 'buildx imagetools inspect') {
      const target = args[4];
      assert.ok(
        [
          reference,
          `${repository}:staging-amd64-0.60.0`,
          `${repository}:staging-arm64-0.60.0`,
        ].includes(target),
      );
      if (options.queryError) {
        return { status: 1, stdout: '', stderr: 'unauthorized' };
      }
      return (
        target === reference
          ? published
          : !(target.includes(':staging-arm64-') && options.missingArm)
      )
        ? ok('{}')
        : { status: 1, stdout: '', stderr: `ERROR: ${target}: not found` };
    }
    if (args[0] === 'manifest') {
      const target = args[3];
      const architectures =
        target === reference
          ? (options.finalPlatforms ?? ['amd64', 'arm64'])
          : [target.includes(':staging-arm64-') ? 'arm64' : 'amd64'];
      return ok(
        architectures.map(architecture => ({
          Descriptor: {
            ...manifestDescriptor().Descriptor,
            digest: digests[architecture as keyof typeof digests] ?? digest,
            platform: { os: 'linux', architecture },
          },
        })),
      );
    }
    const architecture =
      args[2] === `${repository}@${digests.arm64}` ||
      args[3] === `${repository}@${digests.arm64}`
        ? 'arm64'
        : 'amd64';
    if (args[0] === 'pull') {
      assert.deepEqual(args, [
        'pull',
        '--platform',
        `linux/${architecture}`,
        `${repository}@${digests[architecture]}`,
      ]);
      return ok();
    }
    assert.deepEqual(args.slice(0, 2), ['image', 'inspect']);
    const image = metadata('0.60.0');
    image.Architecture = architecture;
    if (architecture === 'arm64' && options.conflictingArm) {
      image.Config.Labels[revisionLabel] = 'wrong-revision';
    }
    return ok([image]);
  };
  return { run, creates };
}

test('publish both validated platform digests, then reuse the complete release on retry', () => {
  const state = publicationScenario();
  runReleaseImage('publish', releaseEnv(), state.run, () => {});
  assert.equal(state.creates.length, 1);
  runReleaseImage('publish', releaseEnv(), state.run, () => {});
  assert.equal(state.creates.length, 1);
});

for (const entry of [
  {
    name: 'missing ARM64 image',
    options: { missingArm: true },
    error: /both validated images are required/,
  },
  {
    name: 'conflicting ARM64 provenance',
    options: { conflictingArm: true },
    error: /refusing to replace/,
  },
  {
    name: 'registry query failure',
    options: { queryError: true },
    error: /Cannot query/,
  },
  {
    name: 'legacy single-platform release',
    options: { existing: true, finalPlatforms: ['amd64'] },
    error: /expected platforms/,
  },
  {
    name: 'duplicate platform',
    options: { existing: true, finalPlatforms: ['amd64', 'amd64'] },
    error: /expected platforms/,
  },
  {
    name: 'extra platform',
    options: { existing: true, finalPlatforms: ['amd64', 'arm64', 's390x'] },
    error: /expected platforms/,
  },
]) {
  test(`multi-platform publication refuses ${entry.name} without writing a release`, () => {
    const state = publicationScenario(entry.options);
    assert.throws(
      () => runReleaseImage('publish', releaseEnv(), state.run, () => {}),
      entry.error,
    );
    assert.equal(state.creates.length, 0);
  });
}

for (const options of [
  { missingAfterCreate: true },
  { createError: true },
  { finalPlatforms: ['amd64'] },
]) {
  test(`failed multi-platform publication cannot report success: ${JSON.stringify(options)}`, () => {
    const state = publicationScenario(options);
    assert.throws(
      () => runReleaseImage('publish', releaseEnv(), state.run, () => {}),
      /missing after publication|registry write denied|expected platforms/,
    );
    assert.equal(state.creates.length, 1);
  });
}

test('the required container check reports the matrix result under its stable name', t => {
  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'build.yaml'),
    'utf8',
  );
  const gate = workflow
    .split('\n  container-check:')[1]
    .split('\n  publish-release-image:')[0];
  assert.match(gate, /name: Build and Publish Container\r?\n/);
  assert.match(gate, /needs: build-and-publish-container/);
  assert.match(
    gate,
    /if: \$\{\{ always\(\) && github\.event_name != 'release' \}\}/,
  );
  assert.match(
    gate,
    /CONTAINER_RESULT: \$\{\{ needs\.build-and-publish-container\.result \}\}/,
  );
  const script = gate.split('run: |')[1].replace(/^ {10}/gm, '');
  const available = spawnSync('bash', ['--version']);
  if (available.error) {
    assert.ok('code' in available.error);
    assert.equal(available.error.code, 'ENOENT');
    t.skip('Container gate shell test requires bash');
    return;
  }
  for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
    const execution = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
      encoding: 'utf8',
      env: { ...process.env, CONTAINER_RESULT: result },
    });
    assert.ifError(execution.error);
    assert.equal(execution.status, result === 'success' ? 0 : 1, result);
    if (result !== 'success') {
      assert.match(execution.stdout, /::error::Container matrix finished with/);
    }
  }
});

test('local builds stamp edge and the checkout revision without querying the registry', () => {
  const state = scenario('edge');
  runReleaseImage('build', {}, state.run, state.log);
  assert.ok(dockerCalls(state, 'build')[0].includes(`${versionLabel}=edge`));
  assert.equal(dockerCalls(state, 'buildx').length, 0);
  assert.equal(dockerCalls(state, 'manifest').length, 0);
});

for (const version of ['0.60.0-rc.1', '0.60.0', '0.60.1']) {
  test(`${version}: reuse matching immutable output by digest, without rebuilding or comparing build IDs`, () => {
    const state = scenario(version, { present: true });
    runReleaseImage('build', releaseEnv(version), state.run, state.log);
    runReleaseImage('stage', releaseEnv(version), state.run, state.log);
    assert.equal(dockerCalls(state, 'build').length, 0);
    assert.equal(dockerCalls(state, 'push').length, 0);
    assert.deepEqual(dockerCalls(state, 'tag'), [['tag', pinned, builtImage]]);
    assert.ok(state.logs.some(message => message.includes('no push needed')));
  });
}

test('a matching single-platform OCI index is reusable', () => {
  const manifest = manifestDescriptor();
  manifest.Descriptor.mediaType = 'application/vnd.oci.image.manifest.v1+json';
  const state = scenario('0.60.0', { present: true, manifest: [manifest] });
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  assert.equal(dockerCalls(state, 'build').length, 0);
});

test('reuse an attestation-bearing index without pushing or replacing the original index', () => {
  const state = scenario('0.60.0', {
    present: true,
    manifest: [attestationDescriptor(), manifestDescriptor()],
  });
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  runReleaseImage('stage', releaseEnv(), state.run, state.log);
  assert.equal(dockerCalls(state, 'build').length, 0);
  assert.equal(dockerCalls(state, 'push').length, 0);
  assert.deepEqual(dockerCalls(state, 'tag'), [['tag', pinned, builtImage]]);
  assert.deepEqual(dockerCalls(state, 'pull'), [
    ['pull', '--platform', 'linux/amd64', pinned],
    ['pull', '--platform', 'linux/amd64', pinned],
  ]);
});

test('post-push verification accepts an attestation-bearing index without a second push', () => {
  const state = scenario('0.60.0', {
    manifest: [manifestDescriptor(), attestationDescriptor()],
  });
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  runReleaseImage('stage', releaseEnv(), state.run, state.log);
  assert.deepEqual(dockerCalls(state, 'push'), [
    ['push', `${repository}:0.60.0`],
  ]);
  assert.deepEqual(dockerCalls(state, 'tag'), [
    ['tag', builtImage, `${repository}:0.60.0`],
  ]);
});

for (const entry of [
  { name: 'attestation-only', manifest: [attestationDescriptor()] },
  {
    name: 'extra runnable platform',
    manifest: [
      manifestDescriptor(),
      attestationDescriptor(),
      {
        Descriptor: {
          ...manifestDescriptor().Descriptor,
          platform: { os: 'linux', architecture: 'arm64' },
        },
      },
    ],
  },
  { name: 'missing descriptor', manifest: [manifestDescriptor(), {}] },
  {
    name: 'missing attestation architecture',
    manifest: [
      manifestDescriptor(),
      {
        Descriptor: {
          ...attestationDescriptor().Descriptor,
          platform: { os: 'unknown' },
        },
      },
    ],
  },
  {
    name: 'partially unknown platform',
    manifest: [
      manifestDescriptor(),
      {
        Descriptor: {
          ...attestationDescriptor().Descriptor,
          platform: { os: 'unknown', architecture: 'amd64' },
        },
      },
    ],
  },
  {
    name: 'unexpected attestation variant',
    manifest: [
      manifestDescriptor(),
      {
        Descriptor: {
          ...attestationDescriptor().Descriptor,
          platform: { os: 'unknown', architecture: 'unknown', variant: 'v2' },
        },
      },
    ],
  },
  {
    name: 'malformed attestation digest',
    manifest: [
      manifestDescriptor(),
      {
        Descriptor: {
          ...attestationDescriptor().Descriptor,
          digest: 'not-a-digest',
        },
      },
    ],
  },
  {
    name: 'unsupported attestation media type',
    manifest: [
      manifestDescriptor(),
      {
        Descriptor: {
          ...attestationDescriptor().Descriptor,
          mediaType: 'application/octet-stream',
        },
      },
    ],
  },
]) {
  test(`reject malformed or incompatible attestation indexes: ${entry.name}`, () => {
    const state = scenario('0.60.0', {
      present: true,
      manifest: entry.manifest,
    });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /expected|invalid|missing/,
    );
    assert.equal(dockerCalls(state, 'build').length, 0);
    assert.equal(dockerCalls(state, 'pull').length, 0);
    assert.equal(dockerCalls(state, 'tag').length, 0);
    assert.equal(dockerCalls(state, 'push').length, 0);
  });
}

for (const label of [revisionLabel, versionLabel]) {
  for (const missing of [false, true]) {
    test(`existing tag with ${missing ? 'missing' : 'conflicting'} ${label} fails without overwriting`, () => {
      const remote = metadata('0.60.0');
      if (missing) {
        delete remote.Config.Labels[label];
      } else {
        remote.Config.Labels[label] = 'conflict';
      }
      const state = scenario('0.60.0', { present: true, remote });
      assert.throws(
        () => runReleaseImage('build', releaseEnv(), state.run, state.log),
        /Image metadata is missing|refusing to replace/,
      );
      assert.equal(dockerCalls(state, 'build').length, 0);
      assert.equal(dockerCalls(state, 'tag').length, 0);
      assert.equal(dockerCalls(state, 'push').length, 0);
    });
  }

  test(`the built image must actually contain ${label}`, () => {
    const local = metadata('0.60.0');
    delete local.Config.Labels[label];
    const state = scenario('0.60.0', { local });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /Image metadata is missing/,
    );
    assert.equal(dockerCalls(state, 'push').length, 0);
  });
}

for (const remotePlatform of [
  { Os: 'linux', Architecture: 'arm64' },
  { Os: 'windows', Architecture: 'amd64' },
  { Os: 'linux', Architecture: 'amd64', Variant: 'v2' },
]) {
  test(`reject incompatible image configuration ${JSON.stringify(remotePlatform)}`, () => {
    const remote = { ...metadata('0.60.0'), ...remotePlatform };
    const state = scenario('0.60.0', { present: true, remote });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /platform is .*expected linux\/amd64/,
    );
    assert.equal(dockerCalls(state, 'tag').length, 0);
  });
}

for (const manifest of [
  [],
  [manifestDescriptor(), manifestDescriptor()],
  {
    Descriptor: {
      ...manifestDescriptor().Descriptor,
      platform: { os: 'linux', architecture: 'arm64' },
    },
  },
  {
    Descriptor: { ...manifestDescriptor().Descriptor, digest: 'not-a-digest' },
  },
  {
    Descriptor: {
      ...manifestDescriptor().Descriptor,
      mediaType: 'application/vnd.oci.image.index.v1+json',
    },
  },
  {},
]) {
  test(`reject unsupported or incomplete manifest ${JSON.stringify(manifest)}`, () => {
    const state = scenario('0.60.0', { present: true, manifest });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /expected|invalid/,
    );
    assert.equal(dockerCalls(state, 'pull').length, 0);
    assert.equal(dockerCalls(state, 'build').length, 0);
    assert.equal(dockerCalls(state, 'push').length, 0);
  });
}

for (const queryError of [
  'unauthorized: authentication required',
  'denied: access forbidden',
  'TLS handshake timeout',
  'connection refused',
  '429 Too Many Requests',
  'no matching manifest for linux/amd64',
  'unauthorized: manifest unknown',
  'manifest unknown\nTLS handshake timeout',
  'manifest unknown: connection refused',
  'manifest unknown',
  `no such manifest: ${repository}:0.60.0`,
  `ERROR: ${repository}:0.60.1: not found`,
]) {
  test(`registry failure does not authorize a new tag: ${queryError}`, () => {
    const state = scenario('0.60.0', { queryError });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /Cannot query/,
    );
    assert.equal(dockerCalls(state, 'build').length, 0);
    assert.equal(dockerCalls(state, 'push').length, 0);
  });
}

for (const memberError of [
  'manifest unknown',
  `no such manifest: ${repository}:0.60.0`,
]) {
  test(`an existing index with a missing member is never replaced: ${memberError}`, () => {
    const state = scenario('0.60.0', { present: true, memberError });
    assert.throws(
      () => runReleaseImage('build', releaseEnv(), state.run, state.log),
      /docker manifest inspect --verbose .* failed/,
    );
    assert.throws(
      () => runReleaseImage('stage', releaseEnv(), state.run, state.log),
      /docker manifest inspect --verbose .* failed/,
    );
    assert.equal(dockerCalls(state, 'build').length, 0);
    assert.equal(dockerCalls(state, 'tag').length, 0);
    assert.equal(dockerCalls(state, 'push').length, 0);
  });
}

test('only an explicit top-level not-found response permits building a missing release', () => {
  const state = scenario('0.60.0');
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  assert.equal(dockerCalls(state, 'build').length, 1);
  assert.equal(dockerCalls(state, 'manifest').length, 0);
});

test('invalid manifest JSON fails closed', () => {
  const state = scenario('0.60.0', {
    present: true,
    manifestOutput: 'invalid json',
  });
  assert.throws(
    () => runReleaseImage('build', releaseEnv(), state.run, state.log),
    SyntaxError,
  );
  assert.equal(dockerCalls(state, 'push').length, 0);
});

for (const version of [
  'edge',
  '0.60',
  'v0.60.0',
  '0.60.0+build.1',
  '0.60.0-01',
  '00.60.0',
  '0.60.0/other',
]) {
  test(`invalid release version ${version} never reaches Docker`, () => {
    const state = scenario(version);
    assert.throws(
      () => runReleaseImage('build', releaseEnv(version), state.run, state.log),
      /full Docker-compatible REL_VERSION/,
    );
    assert.equal(state.calls.length, 0);
  });
}

test('release version must match the source tag', () => {
  const state = scenario();
  assert.throws(
    () =>
      runReleaseImage(
        'build',
        { ...releaseEnv(), GITHUB_REF: 'refs/tags/v0.60.1' },
        state.run,
        state.log,
      ),
    /matching GITHUB_REF/,
  );
  assert.equal(state.calls.length, 0);
});

test('Git failure cannot fall back to GITHUB_SHA', () => {
  const state = scenario('0.60.0', { gitError: 'not a git repository' });
  assert.throws(
    () => runReleaseImage('build', releaseEnv(), state.run, state.log),
    /not a git repository/,
  );
  assert.equal(dockerCalls(state, 'build').length, 0);
});

test('a conflicting tag appearing after the build is not overwritten at publication', () => {
  const state = scenario();
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  const conflicting = metadata('0.60.0');
  conflicting.Config.Labels[revisionLabel] = 'a'.repeat(40);
  state.setRemote(conflicting);
  assert.throws(
    () => runReleaseImage('stage', releaseEnv(), state.run, state.log),
    /refusing to replace/,
  );
  assert.equal(dockerCalls(state, 'push').length, 0);
});

test('a matching tag appearing after the build is reused despite different build output', () => {
  const state = scenario();
  runReleaseImage('build', releaseEnv(), state.run, state.log);
  state.setRemote(metadata('0.60.0', 'different-existing-image-id'));
  runReleaseImage('stage', releaseEnv(), state.run, state.log);
  assert.equal(dockerCalls(state, 'push').length, 0);
});

test('a missing release after push cannot be reported as successfully staged', () => {
  const state = scenario('0.60.0', { missingAfterPush: true });
  assert.throws(
    () => runReleaseImage('stage', releaseEnv(), state.run, state.log),
    /missing after publication/,
  );
});

test('the CLI rejects unknown commands without attempting a build', () => {
  const result = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'release-image.ts'), 'invalid'],
    { encoding: 'utf8' },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Usage: node scripts\/release-image.ts <build\|stage\|publish>/,
  );
});

test('release asset preparation binds the transfer archive to its sidecar and qualification manifest', t => {
  const tools = spawnSync(
    'bash',
    ['-c', 'command -v jq && command -v sha256sum'],
    { encoding: 'utf8' },
  );
  if (tools.error || tools.status !== 0) {
    t.skip('Release shell test requires bash, jq and sha256sum');
    return;
  }
  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'build.yaml'),
    'utf8',
  );
  const block = workflow
    .split('- name: Prepare Plugin Release Assets')[1]
    ?.split('\n      - name:')[0];
  assert.ok(block);
  const script = block
    .split('run: |')[1]
    .trimEnd()
    .replace(/^ {10}/gm, '');
  const directory = mkdtempSync(join(tmpdir(), 'plugin-release-preparation-'));
  try {
    const evidence = join(directory, 'evidence');
    const record = join(evidence, 'installed-host-fixture');
    const assets = join(directory, 'assets');
    mkdirSync(record, { recursive: true });
    const revision = 'a'.repeat(40);
    const transfer = (payload: string) => {
      const manifest = Buffer.from(
        JSON.stringify({ source: { revision, dirty: false }, payload }),
      );
      writeFileSync(join(record, 'bundle.json'), manifest);
      execFileSync('tar', [
        '-czf',
        join(record, 'transfer.tar.gz'),
        '-C',
        record,
        './bundle.json',
      ]);
      return {
        bytes: readFileSync(join(record, 'transfer.tar.gz')),
        manifestSha256: createHash('sha256').update(manifest).digest('hex'),
      };
    };
    const first = transfer('tested payload');
    const second = transfer('another payload from the same commit');
    rmSync(join(record, 'bundle.json'));
    rmSync(join(record, 'transfer.tar.gz'));
    const original = first.bytes;
    const digest = createHash('sha256').update(original).digest('hex');
    const receipt = {
      stage: 'installed-external-frontend',
      bundle: {
        source: { revision, dirty: false },
        manifestSha256: first.manifestSha256,
        packages: Object.fromEntries(
          [
            '@internal/plugin-radius',
            '@radius-project/core',
            '@radius-project/graph-react',
            '@radapp.io/rad-components',
          ].map((name, i) => [
            name,
            {
              path: `archives/package-${i}.tgz`,
              version: '0.1.0',
              sha256: digest,
            },
          ]),
        ),
      },
      entries: ['@internal/plugin-radius', '@internal/plugin-radius/alpha'],
      node: 'v24.22.0',
      packageManager: 'yarn@4.18.1',
      compiler: '6.0.3',
      installedLockSha256: digest,
    };
    writeFileSync(join(record, 'qualification.json'), JSON.stringify(receipt));
    writeFileSync(join(record, 'bundle-build.tar.gz'), original);
    writeFileSync(
      join(record, 'bundle-build.tar.gz.sha256'),
      `${digest}  bundle-build.tar.gz\n`,
    );
    const run = () =>
      spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          BUNDLE_EVIDENCE: evidence,
          BUNDLE_ASSETS: assets,
          GITHUB_SHA: revision,
          GITHUB_REF_NAME: 'v0.63.0-rc.1',
        },
      });
    const passed = run();
    assert.ifError(passed.error);
    assert.equal(passed.status, 0, passed.stderr);
    const archive = 'radius-backstage-plugin-v0.63.0-rc.1.tar.gz';
    assert.deepEqual(readFileSync(join(assets, archive)), original);
    assert.equal(
      readFileSync(join(assets, `${archive}.sha256`), 'utf8'),
      `${digest}  ${archive}\n`,
    );
    assert.notDeepEqual(second.bytes, first.bytes);
    writeFileSync(
      join(record, 'qualification.json'),
      JSON.stringify({
        ...receipt,
        bundle: { ...receipt.bundle, manifestSha256: second.manifestSha256 },
      }),
    );
    const swappedReceipt = run();
    assert.ifError(swappedReceipt.error);
    assert.notEqual(
      swappedReceipt.status,
      0,
      'Another qualified payload from the same commit must not match this archive',
    );
    assert.deepEqual(
      readFileSync(join(record, 'bundle-build.tar.gz')),
      original,
    );
    for (const invalid of [
      {
        ...receipt,
        installedLockSha256: undefined,
      },
      { ...receipt, installedLockSha256: null },
      {
        ...receipt,
        bundle: { ...receipt.bundle, manifestSha256: undefined },
      },
      ...Object.keys(receipt.bundle.packages).map(name => ({
        ...receipt,
        bundle: {
          ...receipt.bundle,
          packages: { ...receipt.bundle.packages, [name]: undefined },
        },
      })),
      { ...receipt, compiler: null },
      { ...receipt, entries: [] },
    ]) {
      writeFileSync(
        join(record, 'qualification.json'),
        JSON.stringify(invalid),
      );
      const rejected = run();
      assert.ifError(rejected.error);
      assert.notEqual(rejected.status, 0, JSON.stringify(invalid));
      assert.deepEqual(readFileSync(join(assets, archive)), original);
    }
    writeFileSync(join(record, 'qualification.json'), JSON.stringify(receipt));
    writeFileSync(
      join(record, 'bundle-build.tar.gz'),
      'changed after extraction',
    );
    const failed = run();
    assert.ifError(failed.error);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stdout + failed.stderr, /FAILED|did NOT match/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('release uploads stay bound to the event release and qualified commit on retry', t => {
  const tools = spawnSync(
    'bash',
    ['-c', 'command -v jq && command -v sha256sum'],
    { encoding: 'utf8' },
  );
  if (tools.error || tools.status !== 0) {
    t.skip('Release shell test requires bash, jq and sha256sum');
    return;
  }
  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'build.yaml'),
    'utf8',
  );
  const block = workflow.split('- name: Attach Bundle to Dashboard Release')[1];
  assert.ok(block);
  const script = block
    .split('run: |')[1]
    .trimEnd()
    .replace(/^ {10}/gm, '');
  const directory = mkdtempSync(join(tmpdir(), 'plugin-release-upload-'));
  try {
    const tag = 'v0.63.0-rc.1+build.1#test';
    const archive = `radius-backstage-plugin-${tag}.tar.gz`;
    const bytes = Buffer.from('qualified archive');
    writeFileSync(join(directory, archive), bytes);
    writeFileSync(
      join(directory, `${archive}.sha256`),
      `${createHash('sha256').update(bytes).digest('hex')}  ${archive}\n`,
    );
    writeFileSync(
      join(directory, `radius-backstage-plugin-${tag}.qualification.json`),
      JSON.stringify({
        bundle: { source: { revision: 'a'.repeat(40), dirty: false } },
      }),
    );
    const trace = join(directory, 'requests.log');
    const fakeGh = `
      gh() {
        printf '%s\\n' "$*" >> "$GH_TRACE"
        test "$1" = api || return 1
        if [ "$2" = "repos/$GH_REPO/releases/$RELEASE_ID" ]; then
          test "$SCENARIO" != deleted || return 1
          id="$RELEASE_ID"
          if [ "$SCENARIO" = replacement ]; then id=456; fi
          printf '{"id":%s,"tag_name":"%s","draft":false}\\n' "$id" "$GITHUB_REF_NAME"
        elif [[ "$2" == "repos/$GH_REPO/commits/refs/tags/"* ]]; then
          test "$SCENARIO" != tag-error || return 1
          if [ "$SCENARIO" = moved ]; then
            printf '%040d\\n' 0
          else
            printf '%s\\n' "$GITHUB_SHA"
          fi
        elif [ "$2" = --method ] && [ "$3" = POST ]; then
          case "\${!#}" in
            "https://uploads.github.com/repos/$GH_REPO/releases/$RELEASE_ID/assets?name="*) ;;
            *) return 1 ;;
          esac
        else
          return 1
        fi
      }
    `;
    for (const scenario of [
      'same',
      'deleted',
      'replacement',
      'moved',
      'tag-error',
    ]) {
      writeFileSync(trace, '');
      const result = spawnSync(
        'bash',
        ['-euo', 'pipefail', '-c', `${fakeGh}\n${script}`],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            BUNDLE_ASSETS: directory,
            GITHUB_REF_NAME: tag,
            GITHUB_SHA: 'a'.repeat(40),
            GH_REPO: 'radius-project/dashboard',
            RELEASE_ID: '123',
            GH_TRACE: trace,
            SCENARIO: scenario,
          },
        },
      );
      assert.ifError(result.error);
      const requests = readFileSync(trace, 'utf8').trim().split('\n');
      for (const request of requests.filter(value =>
        value.startsWith(`api repos/radius-project/dashboard/commits/`),
      )) {
        const endpoint = new URL(
          request.split(' ')[1],
          'https://api.github.com/',
        );
        assert.equal(endpoint.hash, '');
        assert.equal(
          decodeURIComponent(endpoint.pathname),
          `/repos/radius-project/dashboard/commits/refs/tags/${tag}`,
        );
      }
      const uploads = requests.filter(request =>
        request.startsWith('api --method POST'),
      );
      if (scenario === 'same') {
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(uploads.length, 3);
        for (const file of [
          archive,
          `${archive}.sha256`,
          `radius-backstage-plugin-${tag}.qualification.json`,
        ]) {
          assert(
            uploads.some(request => {
              const endpoint = new URL(
                request.slice(request.lastIndexOf(' ') + 1),
              );
              return (
                endpoint.pathname.endsWith('/releases/123/assets') &&
                endpoint.searchParams.get('name') === file &&
                request.includes(`--input ${file} --silent`)
              );
            }),
          );
        }
      } else {
        assert.notEqual(result.status, 0, scenario);
        assert.deepEqual(
          uploads,
          [],
          `${scenario}: retries must upload nothing`,
        );
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the actual build chain, offline CI tests, validation gates, and edge publishing remain wired', () => {
  const rootPackage = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  const backendPackage = JSON.parse(
    readFileSync(join(root, 'packages', 'backend', 'package.json'), 'utf8'),
  );
  assert.equal(
    rootPackage.scripts['build-image'],
    'yarn workspace @internal/backend build-image',
  );
  assert.equal(
    backendPackage.scripts['build-image'],
    'node ../../scripts/release-image.ts build',
  );
  assert.equal(
    rootPackage.scripts['test:release-images'],
    'node --test scripts/release-image.test.ts',
  );
  assert.equal(
    rootPackage.scripts['test:qualification-runners'],
    'node --test scripts/qualify-plugin-host.test.ts scripts/shared-library-candidate.test.ts scripts/installed-host.test.ts scripts/plugin-install-bundle.test.ts scripts/qualification-fixture.test.ts',
  );
  assert.match(
    rootPackage.scripts['test:all'],
    /^yarn test:release-images && yarn test:qualification-runners && backstage-cli repo test --coverage$/,
  );

  const workflow = readFileSync(
    join(root, '.github', 'workflows', 'build.yaml'),
    'utf8',
  );
  const browserInstall = workflow.indexOf(
    'run: yarn exec playwright install --with-deps chromium',
  );
  assert.ok(browserInstall >= 0);
  assert.ok(browserInstall < workflow.indexOf('- name: Run Tests'));
  assert.match(
    workflow,
    /run: yarn run test:all --coverageThreshold='\{\}' --coverageDirectory=coverage --coverageReporters=lcov --coverageReporters=text --coverageReporters=json-summary\r?\n/,
  );
  for (const name of [
    'Compare base coverage policy (advisory)',
    'Compare measured coverage against the clean base (advisory)',
    'Upload coverage to Codecov',
  ]) {
    const step = workflow
      .split(`- name: ${name}`)[1]
      ?.split('\n      - name:')[0];
    assert.ok(step, `Missing advisory coverage step: ${name}`);
    assert.match(step, /continue-on-error: true/);
    if (
      name === 'Compare measured coverage against the clean base (advisory)'
    ) {
      const timeout = step.match(/^\s+timeout-minutes: (\d+)\r?$/m);
      const jobTimeout = workflow.match(/^    timeout-minutes: (\d+)\r?$/m);
      assert.ok(timeout, 'The advisory base run needs a separate timeout');
      assert.ok(jobTimeout);
      assert.ok(Number(timeout[1]) > 0 && Number(timeout[1]) <= 10);
      assert.ok(Number(timeout[1]) < Number(jobTimeout[1]));
      assert.match(step, /corepack yarn exec playwright install chromium/);
      assert.match(
        step,
        /trap 'git worktree remove --force "\$\{base_directory\}"' EXIT/,
      );
      assert.ok(step.indexOf('trap ') < step.indexOf('git worktree add'));
    }
  }
  for (const name of ['Test CI policy helpers', 'Run Tests']) {
    const step = workflow
      .split(`- name: ${name}`)[1]
      ?.split('\n      - name:')[0];
    assert.ok(step, `Missing required test step: ${name}`);
    assert.doesNotMatch(step, /continue-on-error/);
  }
  const coverageUpload = workflow
    .split('- name: Upload coverage to Codecov')[1]
    ?.split('\n      - name:')[0];
  assert.ok(coverageUpload, 'The workflow must upload coverage to Codecov');
  assert.match(
    coverageUpload,
    /if: \$\{\{ github\.repository == 'radius-project\/dashboard' \}\}/,
  );
  assert.match(coverageUpload, /uses: codecov\/codecov-action@[a-f0-9]{40}/);
  assert.match(coverageUpload, /cleanup: true/);
  assert.match(coverageUpload, /files: \.\/coverage\/lcov\.info/);
  assert.match(coverageUpload, /disable_search: true/);
  assert.match(coverageUpload, /fail_ci_if_error: true/);
  assert.match(workflow, /release:\s+types:\s+- published/);
  assert.match(
    workflow,
    /GRAPH_RECORD_BASE_REF: \$\{\{ github\.event_name == 'release' && github\.sha \|\| github\.event\.pull_request\.base\.sha \}\}/,
  );
  assert.match(
    workflow,
    /CI_PUBLISH_PLUGIN: \$\{\{ github\.repository == 'radius-project\/dashboard' && startsWith\(github\.ref, 'refs\/tags\/v'\) && github\.event_name == 'release' \}\}/,
  );
  const bundleQualification = workflow
    .split('- name: Qualify Plugin Install Bundle')[1]
    ?.split('\n  build-and-publish-container:')[0];
  assert.ok(bundleQualification, 'CI must qualify the plugin install bundle');
  assert.match(
    bundleQualification,
    /if: \$\{\{ env\.CI_TEST == 'true' \|\| env\.CI_PUBLISH_PLUGIN == 'true' \}\}/,
  );
  assert.match(
    bundleQualification,
    /QUALIFICATION_EVIDENCE_DIRECTORY: \$\{\{ runner\.temp \}\}\/radius-plugin-bundle-evidence/,
  );
  assert.match(bundleQualification, /run: yarn run test:e2e:installed/);
  assert.match(
    bundleQualification,
    /cp "\$\{record\}\/bundle-build\.tar\.gz" "\$\{BUNDLE_ASSETS\}\/\$\{archive\}"/,
  );
  const bundleUploader = workflow
    .split('- name: Retain Qualified Plugin Release Assets')[1]
    ?.split('\n      - name:')[0];
  assert.ok(
    bundleUploader,
    'The qualified release assets need their own uploader',
  );
  assert.match(bundleUploader, /uses: actions\/upload-artifact@[a-f0-9]{40}/);
  assert.match(bundleUploader, /if-no-files-found: error/);
  const uploaderId = /id: ([a-z0-9-]+)/.exec(bundleUploader)?.[1];
  assert.equal(uploaderId, 'plugin-bundle-upload');
  assert(
    workflow.includes(
      `plugin-bundle-artifact-id: \${{ steps.${uploaderId}.outputs.artifact-id }}`,
    ),
  );
  assert.match(bundleUploader, /name: radius-plugin-release-assets/);
  assert.match(
    bundleUploader,
    /path: \$\{\{ runner\.temp \}\}\/radius-plugin-release-assets\//,
  );
  assert.match(bundleQualification, /id: bundle/);
  assert.match(workflow, /PHASE6_BUNDLE: \$\{\{ steps\.bundle\.outcome \}\}/);
  assert.match(
    bundleQualification,
    /if: \$\{\{ env\.CI_PUBLISH_PLUGIN == 'true' \}\}/,
  );
  const bundlePublication = workflow.split('\n  publish-plugin-bundle:')[1];
  assert.ok(bundlePublication, 'Dashboard must publish its own plugin bundle');
  assert.match(bundlePublication, /needs: build\r?\n/);
  assert.match(bundlePublication, /github\.event_name == 'release'/);
  assert.match(bundlePublication, /permissions:\s+contents: write/);
  assert.match(
    bundlePublication,
    /artifact-ids: \$\{\{ needs\.build\.outputs\.plugin-bundle-artifact-id \}\}/,
  );
  assert.match(
    bundlePublication,
    /sha256sum -c "radius-backstage-plugin-\$\{GITHUB_REF_NAME\}\.tar\.gz\.sha256"/,
  );
  assert.match(
    bundlePublication,
    /RELEASE_ID: \$\{\{ github\.event\.release\.id \}\}/,
  );
  assert.match(bundlePublication, /releases\/\$\{RELEASE_ID\}\/assets\?name=/);
  assert.match(bundlePublication, /commits\/refs\/tags\/\$\{encoded_tag\}/);
  assert.match(bundlePublication, /GH_REPO: \$\{\{ github\.repository \}\}/);
  assert.doesNotMatch(
    bundlePublication,
    /actions\/checkout|yarn install|bundle:plugin|--clobber|gh release (create|upload)/,
  );
  assert.match(
    workflow,
    /name: Build and Publish Container\s+if: \$\{\{ github\.event_name != 'release' \}\}/,
  );
  assert.match(workflow, /- name: Build Image\s+run: yarn run build-image/);
  assert.match(workflow, /run: node scripts\/release-image.ts stage/);
  const containerJob = workflow
    .split('\n  build-and-publish-container:')[1]
    .split('\n  container-check:')[0];
  assert.match(
    containerJob,
    /arch: .*github\.event_name == 'pull_request'.*\["amd64","arm64"\].*\["amd64"\]/,
  );
  assert.match(
    containerJob,
    /runs-on: .*matrix\.arch == 'arm64' && 'ubuntu-24.04-arm'/,
  );
  assert.match(containerJob, /RELEASE_ARCH: \$\{\{ matrix\.arch \}\}/);
  assert.match(containerJob, /group: dashboard-container-.*matrix\.arch/);
  assert.match(
    containerJob,
    /- name: Qualify image rollback\s+if: \$\{\{ matrix\.arch == 'amd64' \}\}/,
  );
  const publisher = workflow
    .split('\n  publish-release-image:')[1]
    .split('\n  attest-release-image:')[0];
  assert.match(publisher, /needs: build-and-publish-container/);
  assert.match(publisher, /run: node scripts\/release-image.ts publish/);
  assert.doesNotMatch(publisher, /RELEASE_ARCH:/);
  assert.match(workflow, /needs: publish-release-image/);
  assert.match(
    workflow,
    /subject-digest: \$\{\{ needs\.publish-release-image\.outputs\.release-digest \}\}/,
  );
  assert.doesNotMatch(workflow, /REL_CHANNEL/);
  assert.match(
    workflow,
    /group: dashboard-container-.*github\.ref \|\| github\.run_id/,
  );
  assert.match(workflow, /cancel-in-progress: false/);
  assert.ok(
    workflow.indexOf('- name: Login to ghcr.io') <
      workflow.indexOf('- name: Build Image'),
  );
  assert.ok(
    workflow.indexOf('- name: Build Image') <
      workflow.indexOf('- name: Start built container'),
  );
  assert.ok(
    workflow.indexOf('- name: Run E2E Tests Against Built Container') <
      workflow.indexOf('- name: Stage immutable image'),
  );
  assert.ok(
    workflow.indexOf('- name: Analyze Image') <
      workflow.indexOf('- name: Stage immutable image'),
  );
  assert.match(
    workflow,
    /run: docker run -d --rm --name dashboard-e2e -p 7007:7007 "\$\{BUILT_IMAGE\}"/,
  );
  assert.match(
    workflow,
    /PLAYWRIGHT_URL=http:\/\/localhost:7007 PLAYWRIGHT_DISABLE_WEBSERVER=true yarn run test:e2e/,
  );
  assert.match(
    workflow,
    /- name: Push Image to ghcr.io \(push to main\)\s+if: \$\{\{ env.CI_PUBLISH_EDGE == 'true' \}\}\s+run: \|\s+docker push "\$\{BUILT_IMAGE\}"/,
  );
  assert.match(
    workflow,
    /BUILT_IMAGE: ghcr\.io\/radius-project\/dashboard:edge/,
  );
  // `latest` names the newest stable release, promoted only by the Radius finalizer.
  assert.doesNotMatch(workflow, /dashboard:latest|CI_PUBLISH_LATEST/);
  for (const command of ['test:e2e', 'test:e2e:components', 'test:package']) {
    assert.ok(workflow.includes(`run: yarn run ${command}`));
  }
});
