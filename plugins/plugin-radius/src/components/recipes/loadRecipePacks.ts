import { RadiusApi } from '../../api';
import type { QueryFailure } from '../../api/queryContracts';
import { RecipePackProperties, Resource } from '../../resources';
import { inventoryRefreshError } from '../queryresult/inventoryRefreshError';

export async function loadRecipePacks(
  api: Pick<RadiusApi, 'getResourceById'>,
  packIds: Iterable<string>,
  previous?: Record<string, Resource<RecipePackProperties>>,
) {
  const requested = Array.from(new Set(packIds));
  const results = await Promise.allSettled(
    requested.map(id => api.getResourceById<RecipePackProperties>({ id })),
  );
  const packsById: Record<string, Resource<RecipePackProperties>> = {};
  const errors: QueryFailure[] = [];
  const previousById = new Map(
    Object.values(previous ?? {}).map(pack => [pack.id.toLowerCase(), pack]),
  );
  let retainedPack = false;

  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      packsById[result.value.id] = result.value;
    } else {
      errors.push({ resourceId: requested[index], error: result.reason });
      const previousPack = previousById.get(requested[index].toLowerCase());
      if (previousPack) {
        packsById[previousPack.id] = previousPack;
        retainedPack = true;
      }
    }
  }

  return {
    packsById,
    errors,
    refreshError: retainedPack ? inventoryRefreshError(errors) : undefined,
  };
}
