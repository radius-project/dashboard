import type { QueryFailure } from '../../api/queryContracts';

export function inventoryRefreshError(errors: readonly QueryFailure[] = []) {
  const failures = errors.map(
    failure =>
      `${failure.resourceType || failure.resourceId || 'Radius request'}: ${
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error)
      }`,
  );
  return new Error(
    `Radius inventory refresh failed. Some Radius requests failed.\n${failures.join('\n')}`,
  );
}
