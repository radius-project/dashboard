import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'ghcr.io/radius-project/dashboard';
const revisionLabel = 'org.opencontainers.image.revision';
const versionLabel = 'org.opencontainers.image.version';
const releasePlatforms = ['linux/amd64', 'linux/arm64'];
const manifestTypes = new Set([
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
]);

export type CommandResult = { status: number; stdout: string; stderr: string };
export type CommandRunner = (
  command: string,
  args: string[],
  stream?: boolean,
) => CommandResult;

const runCommand: CommandRunner = (command, args, stream = false) => {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: stream ? 'inherit' : 'pipe',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status === null) {
    throw new Error(
      `${command} terminated without an exit code (${result.signal})`,
    );
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

function checked(
  run: CommandRunner,
  command: string,
  args: string[],
  stream = false,
): string {
  const result = run(command, args, stream);
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout.trim();
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(object: unknown, key: string): string {
  if (!record(object) || typeof object[key] !== 'string' || !object[key]) {
    throw new Error(`Image metadata is missing ${key}`);
  }
  return object[key];
}

function platform(metadata: unknown): string {
  const os = requiredString(metadata, 'os');
  const architecture = requiredString(metadata, 'architecture');
  if (
    os === 'linux' &&
    architecture === 'arm64' &&
    record(metadata) &&
    metadata.variant === 'v8'
  ) {
    return 'linux/arm64';
  }
  if (
    record(metadata) &&
    metadata.variant !== undefined &&
    metadata.variant !== ''
  ) {
    return `${os}/${architecture}/${requiredString(metadata, 'variant')}`;
  }
  return `${os}/${architecture}`;
}

type Provenance = { revision: string; version: string };

function verifyImage(
  run: CommandRunner,
  image: string,
  expected: Provenance,
  releasePlatform?: string,
): void {
  const inspected: unknown = JSON.parse(
    checked(run, 'docker', ['image', 'inspect', image]),
  );
  if (
    !Array.isArray(inspected) ||
    inspected.length !== 1 ||
    !record(inspected[0])
  ) {
    throw new Error(`Expected one image when inspecting ${image}`);
  }
  const metadata = inspected[0];
  const labels = record(metadata.Config) ? metadata.Config.Labels : undefined;
  for (const [label, value] of [
    [revisionLabel, expected.revision],
    [versionLabel, expected.version],
  ]) {
    const actual = requiredString(labels, label);
    if (actual !== value) {
      throw new Error(
        `${image}: ${label} is ${actual}, expected ${value}; refusing to replace release output`,
      );
    }
  }
  const actualPlatform = platform({
    os: metadata.Os,
    architecture: metadata.Architecture,
    variant: metadata.Variant,
  });
  if (releasePlatform && actualPlatform !== releasePlatform) {
    throw new Error(
      `${image}: platform is ${actualPlatform}, expected ${releasePlatform}`,
    );
  }
}

function releaseReference(version: string, ref: string | undefined): string {
  const match =
    /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
      version,
    );
  const invalidPrerelease = match?.[4]
    ?.split('.')
    .some(identifier => /^0[0-9]+$/.test(identifier));
  if (
    !match ||
    invalidPrerelease ||
    version.length > 128 ||
    ref !== `refs/tags/v${version}`
  ) {
    throw new Error(
      `Release staging requires a full Docker-compatible REL_VERSION matching GITHUB_REF, got ${version} / ${ref}`,
    );
  }
  return `${repository}:${version}`;
}

function stagingReference(version: string, architecture: string): string {
  const tag = `staging-${architecture}-${version}`;
  if (tag.length > 128) {
    throw new Error('Release image tag exceeds 128 characters');
  }
  return `${repository}:${tag}`;
}

// `docker manifest inspect` also fetches index members, and reports a missing
// member or an authorization failure as a missing tag. Resolve only the
// top-level tag, and treat nothing but its explicit 404 as absence.
function releaseExists(run: CommandRunner, reference: string): boolean {
  const result = run('docker', [
    'buildx',
    'imagetools',
    'inspect',
    '--raw',
    reference,
  ]);
  if (result.status === 0) {
    return true;
  }
  if (result.stderr.trim() === `ERROR: ${reference}: not found`) {
    return false;
  }
  throw new Error(
    `Cannot query ${reference}: ${result.stderr || result.stdout}`,
  );
}

function existingRelease(
  run: CommandRunner,
  reference: string,
  expected: Provenance,
  releasePlatform = 'linux/amd64',
  expectedPlatforms = [releasePlatform],
): string | undefined {
  if (!releaseExists(run, reference)) {
    return undefined;
  }
  // The tag exists, so any failure to read its members must fail closed.
  const manifest: unknown = JSON.parse(
    checked(run, 'docker', ['manifest', 'inspect', '--verbose', reference]),
  );
  const entries = Array.isArray(manifest) ? manifest : [manifest];
  const runnableDigests = new Map<string, string>();
  for (const entry of entries) {
    if (!record(entry) || !record(entry.Descriptor)) {
      throw new Error(`${reference}: invalid image manifest descriptor`);
    }
    const descriptor = entry.Descriptor;
    const mediaType = requiredString(descriptor, 'mediaType');
    const digest = requiredString(descriptor, 'digest');
    if (
      !manifestTypes.has(mediaType) ||
      !/^sha256:[0-9a-f]{64}$/.test(digest)
    ) {
      throw new Error(`${reference}: invalid image manifest descriptor`);
    }
    const declaredPlatform =
      Array.isArray(manifest) || descriptor.platform !== undefined
        ? platform(descriptor.platform)
        : releasePlatform;
    // BuildKit attestation manifests are not runnable platforms. Validate their
    // descriptors before filtering; reuse never rewrites the original index.
    if (Array.isArray(manifest) && declaredPlatform === 'unknown/unknown') {
      continue;
    }
    if (
      !expectedPlatforms.includes(declaredPlatform) ||
      runnableDigests.has(declaredPlatform)
    ) {
      throw new Error(
        `${reference}: expected platforms ${expectedPlatforms.join(', ')}`,
      );
    }
    runnableDigests.set(declaredPlatform, digest);
  }
  if (runnableDigests.size !== expectedPlatforms.length) {
    throw new Error(
      `${reference}: expected platforms ${expectedPlatforms.join(', ')}`,
    );
  }

  for (const [imagePlatform, digest] of runnableDigests) {
    const pinned = `${repository}@${digest}`;
    checked(run, 'docker', ['pull', '--platform', imagePlatform, pinned], true);
    verifyImage(run, pinned, expected, imagePlatform);
  }
  return `${repository}@${runnableDigests.get(releasePlatform)}`;
}

export function runReleaseImage(
  action: 'build' | 'stage' | 'publish',
  env: NodeJS.ProcessEnv = process.env,
  run: CommandRunner = runCommand,
  log: (message: string) => void = console.log,
): void {
  const release = env.CI_PUBLISH_RELEASE === 'true';
  const version = env.REL_VERSION ?? 'edge';
  const builtImage = env.BUILT_IMAGE ?? `${repository}:edge`;
  if (!version || version.trim() !== version) {
    throw new Error(
      'REL_VERSION must be nonempty and have no surrounding whitespace',
    );
  }
  const architecture = env.RELEASE_ARCH;
  if (
    architecture !== undefined &&
    architecture !== 'amd64' &&
    architecture !== 'arm64'
  ) {
    throw new Error(`Unsupported RELEASE_ARCH: ${architecture}`);
  }
  const releasePlatform = `linux/${architecture ?? 'amd64'}`;
  const fullReference = release
    ? releaseReference(version, env.GITHUB_REF)
    : undefined;
  const reference =
    fullReference && architecture
      ? stagingReference(version, architecture)
      : fullReference;
  if ((action === 'stage' || action === 'publish') && !reference) {
    throw new Error('Release staging requires CI_PUBLISH_RELEASE=true');
  }

  // GITHUB_SHA can differ from the checked-out merge commit or selected ref.
  const revision = checked(run, 'git', ['rev-parse', '--verify', 'HEAD']);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) {
    throw new Error(`Invalid checked-out Git revision: ${revision}`);
  }
  const expected = { revision, version };

  if (action === 'publish' && fullReference) {
    if (architecture !== undefined) {
      throw new Error('Multi-platform publication must not set RELEASE_ARCH');
    }
    if (
      existingRelease(
        run,
        fullReference,
        expected,
        releasePlatform,
        releasePlatforms,
      )
    ) {
      log(
        `Keeping immutable multi-platform release ${fullReference}; no push needed`,
      );
      return;
    }
    const sources = releasePlatforms.map(imagePlatform => {
      const arch = imagePlatform.split('/')[1];
      const staging = stagingReference(version, arch);
      const source = existingRelease(run, staging, expected, imagePlatform);
      if (!source) {
        throw new Error(
          `${staging} is missing; both validated images are required`,
        );
      }
      return source;
    });
    // Recheck after validating the members; never replace an existing release.
    if (
      existingRelease(
        run,
        fullReference,
        expected,
        releasePlatform,
        releasePlatforms,
      )
    ) {
      log(
        `Keeping immutable multi-platform release ${fullReference}; no push needed`,
      );
      return;
    }
    checked(
      run,
      'docker',
      ['buildx', 'imagetools', 'create', '--tag', fullReference, ...sources],
      true,
    );
    if (
      !existingRelease(
        run,
        fullReference,
        expected,
        releasePlatform,
        releasePlatforms,
      )
    ) {
      throw new Error(`${fullReference} is missing after publication`);
    }
    log(
      `Staged immutable multi-platform release ${fullReference}; channel promotion is deferred`,
    );
    return;
  }

  if (action === 'build') {
    const existing = reference
      ? existingRelease(run, reference, expected, releasePlatform)
      : undefined;
    if (existing) {
      checked(run, 'docker', ['tag', existing, builtImage]);
      log(`Reusing ${reference} (${existing}) for image validation`);
      return;
    }
    checked(
      run,
      'docker',
      [
        'build',
        '.',
        '-f',
        join('packages', 'backend', 'Dockerfile'),
        '-t',
        builtImage,
        '--label',
        `${revisionLabel}=${revision}`,
        '--label',
        `${versionLabel}=${version}`,
        ...(release ? ['--platform', releasePlatform] : []),
      ],
      true,
    );
    verifyImage(
      run,
      builtImage,
      expected,
      release || architecture ? releasePlatform : undefined,
    );
    return;
  }

  if (reference) {
    verifyImage(run, builtImage, expected, releasePlatform);
    const existing = existingRelease(run, reference, expected, releasePlatform);
    if (existing) {
      log(
        `Keeping immutable release ${reference} (${existing}); no push needed`,
      );
      return;
    }
    checked(run, 'docker', ['tag', builtImage, reference]);
    checked(run, 'docker', ['push', reference], true);
    const published = existingRelease(
      run,
      reference,
      expected,
      releasePlatform,
    );
    if (!published) {
      throw new Error(`${reference} is missing after publication`);
    }
    log(
      `Staged immutable release ${reference} (${published}); channel promotion is deferred`,
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const action = process.argv[2];
    if (
      process.argv.length !== 3 ||
      (action !== 'build' && action !== 'stage' && action !== 'publish')
    ) {
      throw new Error(
        'Usage: node scripts/release-image.ts <build|stage|publish>',
      );
    }
    runReleaseImage(action);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
