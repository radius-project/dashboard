import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import { RecipeListPage } from './RecipeListPage';
import { RadiusApi } from '../../api';
import { radiusApiRef } from '../../plugin';
import {
  EnvironmentProperties,
  RecipePackProperties,
  Resource,
  ResourceList,
} from '../../resources';

/**
 * RE-xx: characterization tests for the recipe list page.
 *
 * The page is the only consumer of `aggregateRecipesFromEnvironment` that
 * exercises the asynchronous half of the feature: the recipe pack ids live on
 * the environment, and each pack is fetched separately. The aggregation itself
 * has its own unit tests; these cover the fetch fan-out, the failure paths and
 * the environment selector, which had no coverage at all.
 */

const PACK_ID =
  '/planes/radius/local/resourceGroups/default/providers/Radius.Core/recipePacks/platform';

const legacyEnvironment: Resource<EnvironmentProperties> = {
  id: '/planes/radius/local/resourceGroups/default/providers/Applications.Core/environments/legacy',
  name: 'legacy',
  type: 'Applications.Core/environments',
  systemData: {},
  properties: {
    provisioningState: 'Succeeded',
    recipes: {
      'Applications.Datastores/redisCaches': {
        default: {
          templateKind: 'bicep',
          templatePath: 'ghcr.io/radius-project/recipes/redis:latest',
        },
      },
    },
  },
};

const packEnvironment: Resource<EnvironmentProperties> = {
  id: '/planes/radius/local/resourceGroups/default/providers/Radius.Core/environments/modern',
  name: 'modern',
  type: 'Radius.Core/environments',
  systemData: {},
  properties: {
    provisioningState: 'Succeeded',
    recipes: {},
    recipePacks: [PACK_ID],
  },
};

const pack: Resource<RecipePackProperties> = {
  id: PACK_ID,
  name: 'platform',
  type: 'Radius.Core/recipePacks',
  systemData: {},
  properties: {
    recipes: {
      'Radius.Data/redisCaches': {
        kind: 'bicep',
        source: 'ghcr.io/radius-project/recipes/redis:latest',
      },
    },
  },
};

const renderPage = async (api: Partial<RadiusApi>) =>
  renderInTestApp(
    <TestApiProvider apis={[[radiusApiRef, api]]}>
      <RecipeListPage />
    </TestApiProvider>,
  );

const apiReturning = (
  environments: Resource<EnvironmentProperties>[],
  packs: Resource<RecipePackProperties>[] = [],
): Pick<RadiusApi, 'listEnvironments' | 'getResourceById'> => ({
  listEnvironments: async <T = EnvironmentProperties,>() =>
    Promise.resolve({
      value: environments,
    } as unknown as ResourceList<T>),
  getResourceById: async <T = { [key: string]: unknown },>(opts: {
    id: string;
  }) => {
    const found = packs.find(p => p.id.toLowerCase() === opts.id.toLowerCase());
    if (!found) {
      throw new Error(`no such resource: ${opts.id}`);
    }
    return found as unknown as Resource<T>;
  },
});

describe('RecipeListPage', () => {
  it('RE-01: renders the page header', async () => {
    await renderPage(apiReturning([]));

    expect(
      screen.getByText('Displaying recipes to create cloud infrastructure.'),
    ).toBeInTheDocument();
  });

  it('RE-02: prompts for an environment when none exist', async () => {
    await renderPage(apiReturning([]));

    expect(
      screen.getByText('Select an environment to display recipes.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('RE-03: renders the error panel when the environment list fails', async () => {
    const api: Pick<RadiusApi, 'listEnvironments'> = {
      listEnvironments: async () => {
        throw new Error('boom');
      },
    };

    await renderPage(api);

    expect((await screen.findAllByText(/boom/)).length).toBeGreaterThan(0);
    expect(
      screen.queryByText('Select an environment to display recipes.'),
    ).not.toBeInTheDocument();
  });

  it('RE-04: shows the inline recipes of a legacy environment', async () => {
    await renderPage(apiReturning([legacyEnvironment]));

    const table = await screen.findByRole('table');
    expect(table).toBeInTheDocument();
    expect(
      screen.getByText('Applications.Datastores/redisCaches'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('ghcr.io/radius-project/recipes/redis:latest'),
    ).toBeInTheDocument();
  });

  it('RE-05: fetches every referenced recipe pack and shows its recipes', async () => {
    const requested: string[] = [];
    const api = apiReturning([packEnvironment], [pack]);
    const spied: Pick<RadiusApi, 'listEnvironments' | 'getResourceById'> = {
      ...api,
      getResourceById: async opts => {
        requested.push(opts.id);
        return api.getResourceById(opts);
      },
    };

    await renderPage(spied);

    await screen.findByRole('table');
    expect(requested).toEqual([PACK_ID]);
    expect(screen.getByText('Radius.Data/redisCaches')).toBeInTheDocument();
    expect(screen.getByText('platform')).toBeInTheDocument();
  });

  it('RE-06 / ER-08 / #369: shows an error when all recipe data is unavailable', async () => {
    await renderPage(apiReturning([packEnvironment], []));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No Radius inventory data is available',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(PACK_ID);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Radius.Data/redisCaches'),
    ).not.toBeInTheDocument();
  });

  it('RE-06b / ER-08 / #369: keeps an environment with a loaded empty pack visible when another pack fails', async () => {
    const emptyPack = {
      ...pack,
      id: PACK_ID.toUpperCase(),
      properties: { recipes: {} },
    };
    const failing = {
      ...packEnvironment,
      id: `${packEnvironment.id}-failing`,
      name: 'failing',
      properties: {
        ...packEnvironment.properties,
        recipePacks: [`${PACK_ID}-missing`],
      },
    };
    await renderPage(apiReturning([packEnvironment, failing], [emptyPack]));

    expect(
      await screen.findByText(/Incomplete Radius inventory/),
    ).toBeVisible();
    expect(
      screen.queryByText('No Radius inventory data is available'),
    ).not.toBeInTheDocument();
  });

  it('RE-06a / ER-08 / #369: retains inline recipes with a warning when a recipe pack fails', async () => {
    await renderPage(
      apiReturning([
        {
          ...legacyEnvironment,
          properties: {
            ...legacyEnvironment.properties,
            recipePacks: [PACK_ID],
          },
        },
      ]),
    );

    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(
      screen.getByText('Applications.Datastores/redisCaches'),
    ).toBeVisible();
    expect(screen.getByText(/Incomplete Radius inventory/)).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Warning: Incomplete Radius inventory',
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(new RegExp(`no such resource: ${PACK_ID}`)),
      ).toBeVisible(),
    );
  });

  it('RE-07: requests each distinct pack id only once across environments', async () => {
    const requested: string[] = [];
    const second: Resource<EnvironmentProperties> = {
      ...packEnvironment,
      id: `${packEnvironment.id}-two`,
      name: 'modern-two',
    };
    const api = apiReturning([packEnvironment, second], [pack]);

    await renderPage({
      ...api,
      getResourceById: async opts => {
        requested.push(opts.id);
        return api.getResourceById(opts);
      },
    });

    await screen.findByRole('table');
    expect(requested).toEqual([PACK_ID]);
  });

  it('RE-08: selects the first environment by default and can switch', async () => {
    await renderPage(
      apiReturning([legacyEnvironment, packEnvironment], [pack]),
    );

    await screen.findByRole('table');
    expect(
      screen.getByText('Applications.Datastores/redisCaches'),
    ).toBeInTheDocument();

    fireEvent.mouseDown(screen.getAllByRole('button')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'modern' }));

    await waitFor(() =>
      expect(screen.getByText('Radius.Data/redisCaches')).toBeInTheDocument(),
    );
    expect(
      screen.queryByText('Applications.Datastores/redisCaches'),
    ).not.toBeInTheDocument();
  });

  it('keeps the selected environment on failed retry and selects available data when that environment is removed', async () => {
    const listEnvironments = jest
      .fn()
      .mockResolvedValueOnce({
        value: [legacyEnvironment, packEnvironment],
        complete: false,
        errors: [
          {
            resourceType: 'Radius.Core/environments',
            error: new Error('Discovery unavailable'),
          },
        ],
      })
      .mockRejectedValueOnce(new Error('Refresh unavailable'))
      .mockResolvedValueOnce({ value: [legacyEnvironment], complete: true });
    await renderPage({
      listEnvironments,
      getResourceById: jest.fn().mockResolvedValue(pack),
    });

    fireEvent.mouseDown(screen.getByRole('button', { name: /^Environment/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'modern' }));
    expect(await screen.findByText('Radius.Data/redisCaches')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));
    expect(
      await screen.findByText(/Radius inventory is out of date/),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: /^Environment/ }),
    ).toHaveTextContent('modern');
    expect(screen.getByText('Radius.Data/redisCaches')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));
    expect(
      await screen.findByText('Applications.Datastores/redisCaches'),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: /^Environment/ }),
    ).toHaveTextContent('legacy');
    expect(
      screen.queryByText('Radius.Data/redisCaches'),
    ).not.toBeInTheDocument();
    expect(listEnvironments).toHaveBeenCalledTimes(3);
  });

  it('keeps loaded pack recipes as stale when every pack fails on retry', async () => {
    const getResourceById = jest
      .fn()
      .mockResolvedValueOnce(pack)
      .mockRejectedValueOnce(new Error('Second pack unavailable'))
      .mockRejectedValue(new Error('Pack refresh unavailable'));
    await renderPage({
      listEnvironments: jest.fn().mockResolvedValue({
        value: [
          {
            ...packEnvironment,
            properties: {
              ...packEnvironment.properties,
              recipePacks: [PACK_ID, `${PACK_ID}-missing`],
            },
          },
        ],
      }),
      getResourceById,
    });

    expect(await screen.findByText('Radius.Data/redisCaches')).toBeVisible();
    expect(screen.getByText(/Incomplete Radius inventory/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));

    expect(
      await screen.findByText(/Radius inventory is out of date/),
    ).toBeVisible();
    expect(screen.getByText('Radius.Data/redisCaches')).toBeVisible();
    expect(
      screen.getAllByText(/Pack refresh unavailable/).length,
    ).toBeGreaterThan(0);
    expect(getResourceById).toHaveBeenCalledTimes(4);
  });

  it('keeps a failed pack as stale while showing newly loaded recipes from another pack', async () => {
    const secondId = `${PACK_ID}-second`;
    const secondPack = {
      ...pack,
      id: secondId,
      properties: {
        recipes: {
          'Radius.Data/sqlDatabases': {
            kind: 'bicep',
            source: 'ghcr.io/test/sql:latest',
          },
        },
      },
    };
    const getResourceById = jest
      .fn()
      .mockResolvedValueOnce({ ...pack, id: PACK_ID.toUpperCase() })
      .mockRejectedValueOnce(new Error('Second pack unavailable'))
      .mockRejectedValueOnce(new Error('First pack refresh failed'))
      .mockResolvedValueOnce(secondPack)
      .mockResolvedValueOnce(pack)
      .mockResolvedValueOnce(secondPack);
    await renderPage({
      listEnvironments: jest.fn().mockResolvedValue({
        value: [
          {
            ...packEnvironment,
            properties: {
              ...packEnvironment.properties,
              recipePacks: [PACK_ID, secondId],
            },
          },
        ],
      }),
      getResourceById,
    });
    expect(await screen.findByText('Radius.Data/redisCaches')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));

    expect(
      await screen.findByText(/Radius inventory is out of date/),
    ).toBeVisible();
    expect(screen.getByText('Radius.Data/redisCaches')).toBeVisible();
    expect(screen.getByText('Radius.Data/sqlDatabases')).toBeVisible();
    expect(screen.getAllByText(/First pack refresh failed/)).not.toHaveLength(
      0,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Radius.Data/redisCaches')).toBeVisible();
    expect(screen.getByText('Radius.Data/sqlDatabases')).toBeVisible();
  });

  it('does not restore a removed environment when the remaining environment pack fails', async () => {
    const remaining = {
      ...packEnvironment,
      id: `${packEnvironment.id}-remaining`,
      name: 'remaining',
      properties: {
        ...packEnvironment.properties,
        recipePacks: [`${PACK_ID}-missing`],
      },
    };
    const listEnvironments = jest
      .fn()
      .mockResolvedValueOnce({ value: [packEnvironment, remaining] })
      .mockResolvedValueOnce({ value: [remaining], complete: true });
    const getResourceById = jest
      .fn()
      .mockResolvedValueOnce(pack)
      .mockRejectedValue(new Error('Remaining pack unavailable'));
    await renderPage({ listEnvironments, getResourceById });
    expect(await screen.findByText('Radius.Data/redisCaches')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry inventory' }));

    await waitFor(() =>
      expect(
        screen.queryByText('Radius.Data/redisCaches'),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Environment/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No Radius inventory data is available',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Remaining pack unavailable',
    );
    expect(getResourceById).toHaveBeenCalledTimes(3);
  });

  it('selects a usable environment when the first environment pack fails', async () => {
    await renderPage(apiReturning([packEnvironment, legacyEnvironment]));

    expect(
      await screen.findByText('Applications.Datastores/redisCaches'),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: /^Environment/ }),
    ).toHaveTextContent('legacy');
    expect(screen.queryByText('No records to display')).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('button', { name: /^Environment/ }));
    expect(await screen.findByRole('option', { name: 'legacy' })).toBeVisible();
    expect(
      screen.queryByRole('option', { name: 'modern' }),
    ).not.toBeInTheDocument();
  });
});
