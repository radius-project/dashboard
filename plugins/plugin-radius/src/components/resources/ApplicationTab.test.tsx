import React from 'react';
import { createHash } from 'node:crypto';
import { renderInTestApp, TestApiProvider } from '@backstage/test-utils';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { errorApiRef } from '@backstage/core-plugin-api';
import { useLocation } from 'react-router-dom';
import {
  RadiusGraph,
  RadiusGraphProps,
  GraphNodeData,
} from '@radius-project/graph-react';
import { RadiusApi } from '../../api';
import { RadiusApiImpl } from '../../api/api';
import { radiusApiRef } from '../../api/ref';
import { ApplicationTab } from './ApplicationTab';
import { environmentPageRouteRef, resourcePageRouteRef } from '../../routes';
import { withRadiusConnection } from '../../connection';
import { connectionKey } from '../../api/connections';

// Renderer behavior is covered in Chromium; this suite checks the host adapter.
jest.mock('@radius-project/graph-react', () => ({
  RadiusGraph: jest.fn(({ graph }: RadiusGraphProps) => (
    <div data-testid="graph-adapter">
      {graph.resources.map(resource => (
        <div
          key={resource.id}
          className="react-flow__node"
          data-id={resource.id}
        >
          {resource.icon && (
            <img
              data-radius-part="icon"
              alt={`${resource.name} icon`}
              src={resource.icon}
            />
          )}
        </div>
      ))}
    </div>
  )),
}));

const resourceGroup = '/planes/radius/local/resourceGroups/test-group';
const application = `${resourceGroup}/providers/Applications.Core/applications/test-app`;
const container = `${resourceGroup}/providers/Applications.Core/containers/frontend`;
const gateway = `${resourceGroup}/providers/Applications.Core/gateways/edge`;
const graphResponse = {
  name: 'test-app',
  resources: [
    {
      id: container,
      name: 'frontend',
      type: 'Applications.Core/containers',
      provider: 'radius',
      provisioningState: 'Succeeded',
      connections: [{ id: gateway, direction: 'Inbound' }],
    },
    {
      id: gateway,
      name: 'edge',
      type: 'Applications.Core/gateways',
      provider: 'radius',
      provisioningState: 'Pending',
    },
  ],
};

const LocationProbe = () => {
  const { pathname, search } = useLocation();
  return (
    <output>
      {pathname}
      {search}
    </output>
  );
};

const errorApi = { post: jest.fn(), error$: jest.fn() };

const renderTab = (
  api: Pick<RadiusApi, 'getApplicationGraph' | 'connections'>,
  id = application,
  prefix = '',
) => {
  const Tab = withRadiusConnection(() => <ApplicationTab application={id} />);
  return renderInTestApp(
    <TestApiProvider
      apis={[
        [radiusApiRef, api],
        [errorApiRef, errorApi],
      ]}
    >
      <Tab />
      <LocationProbe />
    </TestApiProvider>,
    {
      mountedRoutes: {
        [`${prefix}/resources/:group/:namespace/:type/:name`]:
          resourcePageRouteRef,
        [`${prefix}/environments/:group/:namespace/:type/:name`]:
          environmentPageRouteRef,
      },
    },
  );
};

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe('ApplicationTab host adapter', () => {
  const iconSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#2874a6" d="M4 4h24v24H4z"/></svg>';
  const iconHash = createHash('sha256').update(iconSvg).digest('hex');

  it.each(['<svg not-valid-image', '<svg fill="currentColor"><path'])(
    'falls back after a decode error and permits a replacement icon: %s',
    async invalidSvg => {
      const probes: HTMLImageElement[] = [];
      jest.spyOn(window, 'Image').mockImplementation(() => {
        const probe = document.createElement('img');
        probes.push(probe);
        return probe;
      });
      const invalidHash = createHash('sha256').update(invalidSvg).digest('hex');
      const customId = `${resourceGroup}/providers/Radius.Test/widgets/custom`;
      const response = (
        svg: string,
        hash: string,
        applicationId = application,
      ) => ({
        graph: {
          resources: [
            {
              id: customId,
              name: 'custom',
              type: 'Radius.Test/widgets',
              iconHash: hash,
            },
            {
              id: `${customId}-healthy`,
              name: 'healthy',
              type: 'Radius.Test/widgets',
              iconHash,
            },
          ],
          icons: { [hash]: svg, [iconHash]: iconSvg },
        },
        context: {
          connectionId: 'host',
          plane: { type: 'radius', name: 'local' },
          applicationId,
        },
      });
      const getApplicationGraph = jest
        .fn()
        .mockResolvedValue(response(invalidSvg, invalidHash));
      const api = { getApplicationGraph };
      const view = await renderTab(api);
      await screen.findByAltText('custom icon');
      expect(probes[0].src).toContain(encodeURIComponent(invalidSvg));
      fireEvent.error(probes[0]);
      await waitFor(() => {
        const { graph } = jest.mocked(RadiusGraph).mock.calls.at(-1)![0];
        expect(graph.resources[0].icon).toBeUndefined();
        expect(graph.resources[1].icon).toBe(iconSvg);
        expect(graph).toMatchObject({
          kind: 'live',
          warnings: expect.arrayContaining([
            expect.objectContaining({
              code: 'invalid-icon',
              resourceId: customId,
            }),
          ]),
        });
      });
      expect(screen.getByText('custom')).toBeVisible();

      const nextApplication = application.replace('test-app', 'next-app');
      getApplicationGraph.mockResolvedValue(
        response(iconSvg, iconHash, nextApplication),
      );
      view.rerender(
        <TestApiProvider
          apis={[
            [radiusApiRef, api],
            [errorApiRef, errorApi],
          ]}
        >
          <ApplicationTab application={nextApplication} />
        </TestApiProvider>,
      );
      expect(await screen.findByAltText('custom icon')).toHaveAttribute(
        'src',
        iconSvg,
      );
      expect(probes[0].onerror).toBeNull();
      expect(
        jest.mocked(RadiusGraph).mock.calls.at(-1)![0].graph,
      ).toMatchObject({
        kind: 'live',
        warnings: [],
      });
      view.unmount();
      expect(probes.at(-1)!.onerror).toBeNull();
    },
  );

  it.each([
    ['registered SVG', iconHash, { [iconHash]: iconSvg }, iconSvg],
    ['missing SVG', iconHash, {}, undefined],
    ['non-SVG string', iconHash, { [iconHash]: 'not an svg' }, undefined],
    ['invalid hash', 'not-an-icon-hash', { [iconHash]: iconSvg }, undefined],
  ])(
    'passes resource-type icon metadata through shared normalization: %s',
    async (_label, hash, icons, expectedIcon) => {
      const applicationId = application.replace(
        'Applications.Core',
        'Radius.Core',
      );
      const resource = {
        id: `${resourceGroup}/providers/Radius.Test/widgets/custom`,
        name: 'custom',
        type: 'Radius.Test/widgets',
        iconHash: hash,
        connections: [],
      };
      await renderTab(
        {
          getApplicationGraph: jest.fn().mockResolvedValue({
            graph: { resources: [resource], icons },
            context: {
              connectionId: 'selected-cluster',
              plane: { type: 'radius', name: 'local' },
              applicationId,
            },
          }),
        },
        applicationId,
      );

      expect(await screen.findByText('custom')).toBeVisible();
      const normalized = jest.mocked(RadiusGraph).mock.calls.at(-1)![0].graph;
      expect(normalized.resources[0]).toMatchObject({
        id: resource.id,
        name: 'custom',
        type: 'Radius.Test/widgets',
      });
      expect(normalized.resources[0].icon).toBe(expectedIcon);
    },
  );
  it('provides resource information and mounted links without reading graph cards', async () => {
    await renderTab(
      {
        getApplicationGraph: jest.fn().mockResolvedValue({
          graph: graphResponse,
          context: {
            connectionId: 'host',
            plane: { type: 'radius', name: 'local' },
            applicationId: application,
          },
        }),
      },
      application,
      '/nested/plugins/radius',
    );
    const table = await screen.findByRole('table', {
      name: 'Graph resource information',
    });
    const edge = within(table).getByRole('row', { name: /edge.*Pending/ });
    expect(within(edge).getByRole('rowheader')).toHaveTextContent(gateway);
    expect(edge).toHaveTextContent('Applications.Core/gateways');
    expect(within(edge).getByRole('listitem')).toHaveTextContent(container);
    expect(within(edge).getByRole('link', { name: 'edge' })).toHaveAttribute(
      'href',
      '/nested/plugins/radius/resources/test-group/Applications.Core/gateways/edge/overview',
    );
    expect(
      within(table).getByRole('row', { name: /frontend.*Succeeded/ }),
    ).toHaveTextContent('None reported');
  });

  it.each([
    '/subscriptions/test-subscription/resourceGroups/test-group/providers/Microsoft.Storage/storageAccounts/storage',
    `${container}/replicas/replica`,
    container.replace('/radius/local/', '/radius/other/'),
  ])('renders non-routable graph resources as plain text: %s', async id => {
    await renderTab({
      getApplicationGraph: jest.fn().mockResolvedValue({
        graph: {
          resources: [
            ...graphResponse.resources,
            { id, name: 'external-resource', type: 'Radius.Test/widgets' },
          ],
        },
        context: {
          connectionId: 'host',
          plane: { type: 'radius', name: 'local' },
          applicationId: application,
        },
      }),
    });
    const table = await screen.findByRole('table', {
      name: 'Graph resource information',
    });
    const row = within(table).getByRole('row', { name: /external-resource/ });
    expect(row).toHaveTextContent(id);
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'frontend' })).toBeVisible();
    expect(screen.getByTestId('graph-adapter')).toBeVisible();
  });

  it.each([false, true])(
    'reports skipped records without claiming the response was empty (mixed=%s)',
    async mixed => {
      await renderTab({
        getApplicationGraph: jest.fn().mockResolvedValue({
          graph: {
            resources: [
              { name: 'missing-id', type: 'Applications.Core/containers' },
              { id: gateway, name: 'missing-type' },
              ...(mixed ? graphResponse.resources : []),
            ],
          },
          context: {
            connectionId: 'host',
            plane: { type: 'radius', name: 'local' },
            applicationId: application,
          },
        }),
      });
      await userEvent.click(
        await screen.findByRole('button', {
          name: /Incomplete graph information/,
        }),
      );
      expect(
        screen.getByText(
          '2 resource records were skipped because an ID or type was missing.',
        ),
      ).toBeVisible();
      expect(
        screen.queryByText('No resources were returned for this application.'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryAllByRole('table', { name: 'Graph resource information' }),
      ).toHaveLength(mixed ? 1 : 0);
      expect(screen.queryAllByRole('link', { name: 'frontend' })).toHaveLength(
        mixed ? 1 : 0,
      );
      expect(
        screen.queryAllByText(
          'No usable resources were returned for this application.',
        ),
      ).toHaveLength(mixed ? 0 : 1);
    },
  );

  it('distinguishes an empty graph from a graph retrieval failure', async () => {
    await renderTab({
      getApplicationGraph: jest.fn().mockResolvedValue({
        graph: { name: 'test-app', resources: [] },
        context: {
          connectionId: 'host',
          plane: { type: 'radius', name: 'local' },
          applicationId: application,
        },
      }),
    });
    expect(
      await screen.findByText(
        'No resources were returned for this application.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('distinguishes records rejected by normalization from an empty response', async () => {
    await renderTab({
      getApplicationGraph: jest.fn().mockResolvedValue({
        graph: {
          resources: [
            {
              id: 'not-a-resource-id',
              name: 'invalid',
              type: 'Radius.Test/widgets',
            },
          ],
        },
        context: {
          connectionId: 'host',
          plane: { type: 'radius', name: 'local' },
          applicationId: application,
        },
      }),
    });
    expect(
      await screen.findByText(
        'No usable resources were returned for this application.',
      ),
    ).toBeVisible();
    expect(
      screen.queryByText('No resources were returned for this application.'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Incomplete graph information/ }),
    ).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it.each(['Applications.Core', 'Radius.Core'])(
    'GU-10 / E2E-19: renders %s with real context and the single legacy direction policy',
    async namespace => {
      const applicationId = application.replace('Applications.Core', namespace);
      const context = {
        connectionId: 'explicit-host-connection',
        plane: { type: 'radius', name: 'local' },
        applicationId,
      };
      await renderTab(
        {
          getApplicationGraph: jest.fn().mockResolvedValue({
            graph: graphResponse,
            context,
          }),
        },
        applicationId,
      );

      expect(
        await screen.findByText('Application Graph: test-app'),
      ).toBeVisible();
      expect(screen.getByText('frontend')).toBeVisible();
      const props = jest.mocked(RadiusGraph).mock.calls.at(-1)![0];
      expect(props.graph).toMatchObject({
        kind: 'live',
        context,
        resources: expect.arrayContaining([
          expect.objectContaining({
            id: gateway,
            provisioningState: 'Pending',
            connections: [{ id: container, direction: 'Outbound' }],
          }),
        ]),
      });
      expect(props.options).toMatchObject({
        showLegend: true,
        enablePopup: true,
      });
      expect(graphResponse.resources[0].connections?.[0].direction).toBe(
        'Inbound',
      );
    },
  );

  it.each([
    ['', 'Applications.Core', 'frontend'],
    ['/plugins/radius', 'Radius.Compute', 'my.frontend_2'],
    ['/nested/plugins/radius', 'Custom.Provider', 'my.frontend_2'],
  ])(
    'opens the selected resource overview through the host route at %s',
    async (prefix, namespace, name) => {
      await renderTab(
        {
          getApplicationGraph: jest.fn().mockResolvedValue({
            graph: graphResponse,
            context: {
              connectionId: 'host',
              plane: { type: 'radius', name: 'local' },
              applicationId: application,
            },
          }),
        },
        application,
        prefix,
      );
      await screen.findByText('frontend');
      const callbacks = jest.mocked(RadiusGraph).mock.calls.at(-1)![0]
        .callbacks;
      const selected: GraphNodeData = {
        id: `${resourceGroup}/providers/${namespace}/containers/${name}`,
        nodeName: 'not-the-resource-name',
        resourceType: 'not-the-resource-type',
        borderColor: '',
        borderWidth: 1,
        bgColor: '',
        icon: '',
        typeLabel: '',
        concreteType: '',
        codeRef: '',
        sourceUrl: '',
        srcPath: '',
        srcLine: 0,
        defFile: '',
        defLine: 0,
        diffStatus: '',
        deployStatus: '',
        portalUrl: '',
        cloudResources: '',
      };
      act(() => callbacks?.onNavigate?.(selected));
      expect(
        await screen.findByText(
          `${prefix}/resources/test-group/${namespace}/containers/${name}/overview`,
        ),
      ).toBeInTheDocument();
    },
  );

  it.each([
    'resource-0',
    container.replace('/radius/local/', '/radius/other/'),
  ])(
    'reports an error instead of opening an unsupported graph node: %s',
    async id => {
      await renderTab({
        getApplicationGraph: jest.fn().mockResolvedValue({
          graph: graphResponse,
          context: {
            connectionId: 'host',
            plane: { type: 'radius', name: 'local' },
            applicationId: application,
          },
        }),
      });

      await screen.findByText('frontend');
      const callbacks = jest.mocked(RadiusGraph).mock.calls.at(-1)![0]
        .callbacks;
      const bare = { id } as GraphNodeData;
      expect(() => act(() => callbacks?.onNavigate?.(bare))).not.toThrow();
      expect(screen.queryByText(/overview$/)).not.toBeInTheDocument();
      expect(errorApi.post).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(id),
        }),
      );
    },
  );

  it('CN-03 / CN-04 / #356: GET and the mounted graph POST use the same resolved cluster and plane', async () => {
    const kube = {
      getClusters: jest.fn().mockResolvedValue([
        { name: 'first-cluster', authProvider: 'test' },
        { name: 'last-cluster', authProvider: 'test' },
      ]),
      proxy: jest.fn().mockImplementation(({ init, path }) => {
        let body: unknown = {
          id: application,
          name: 'test-app',
          type: 'Applications.Core/applications',
          properties: {},
        };
        if (path.includes('/resourceTypes/')) {
          body = {
            Name: 'Applications.Core/applications',
            APIVersionList: ['2025-01-01'],
            APIVersions: {},
          };
        } else if (init.method === 'POST') {
          body = graphResponse;
        }
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    };
    const api = new RadiusApiImpl(kube);
    await api.connections.refresh();
    api.connections.select(
      connectionKey({
        connectionId: 'last-cluster',
        plane: { type: 'radius', name: 'local' },
      }),
    );
    await api.getResourceById({ id: application });
    await renderTab(api);
    await screen.findByText('frontend');

    expect(kube.getClusters.mock.calls.length).toBeGreaterThan(1);
    expect(
      kube.proxy.mock.calls.every(
        ([request]) => request.clusterName === 'last-cluster',
      ),
    ).toBe(true);
    expect(kube.proxy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/apis/api.ucp.dev/v1alpha3${application}/getGraph?api-version=2025-01-01`,
        init: expect.objectContaining({ method: 'POST' }),
      }),
    );
  });

  it('CN-06: keeps the overview tab before the connection query when opening a graph node', async () => {
    const context = {
      connectionId: 'selected-cluster',
      plane: { type: 'radius', name: 'local' },
    };
    const api = new RadiusApiImpl(
      { getClusters: jest.fn(), proxy: jest.fn() },
      context,
    );
    jest.spyOn(api, 'getApplicationGraph').mockResolvedValue({
      graph: graphResponse,
      context: { ...context, applicationId: application },
    });
    await renderTab(api, application, '/nested/plugins/radius');
    await screen.findByText('frontend');
    const callbacks = jest.mocked(RadiusGraph).mock.calls.at(-1)![0].callbacks;
    act(() => callbacks?.onNavigate?.({ id: container } as GraphNodeData));
    const query = new URLSearchParams({
      radiusConnection: connectionKey(context),
    });
    expect(
      await screen.findByText(
        `/nested/plugins/radius/resources/test-group/Applications.Core/containers/frontend/overview?${query}`,
      ),
    ).toBeInTheDocument();
  });

  it('CN-07: displays an unsupported-operation error for an old API override without a Kubernetes fallback', async () => {
    await renderTab({});
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The host must provide getApplicationGraph',
    );
    expect(RadiusGraph).not.toHaveBeenCalled();
  });

  it('CN-07: rejects a result for another application before rendering', async () => {
    await renderTab({
      getApplicationGraph: jest.fn().mockResolvedValue({
        graph: graphResponse,
        context: {
          connectionId: 'override',
          plane: { type: 'radius', name: 'local' },
          applicationId: application.replace('test-app', 'other-app'),
        },
      }),
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'does not match',
    );
    expect(RadiusGraph).not.toHaveBeenCalled();
  });

  it.each([
    ['request failure', new Error('Request failed: 503')],
    ['normalization failure', { resources: null }],
  ])(
    'GU-16 / #370: retries a %s without navigation',
    async (_label, failure) => {
      const user = userEvent.setup();
      const context = {
        connectionId: 'host',
        plane: { type: 'radius', name: 'local' },
        applicationId: application,
      };
      let resolveRetry!: (result: {
        graph: typeof graphResponse;
        context: typeof context;
      }) => void;
      const getGraph = jest.fn();
      if (failure instanceof Error) {
        getGraph.mockRejectedValueOnce(failure);
      } else {
        getGraph.mockResolvedValueOnce({ graph: failure, context });
      }
      getGraph.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveRetry = resolve;
          }),
      );
      await renderTab({ getApplicationGraph: getGraph });
      expect(await screen.findByRole('alert')).toBeVisible();
      const location = screen.getByRole('status').textContent;
      const retry = screen.getByRole('button', { name: 'Retry graph' });
      retry.focus();
      await user.keyboard('{Enter}');

      expect(getGraph).toHaveBeenCalledTimes(2);
      expect(getGraph.mock.calls[1][0].applicationId).toBe(application);
      expect(getGraph.mock.calls[1][0].signal).not.toBe(
        getGraph.mock.calls[0][0].signal,
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Retry graph' }),
      ).not.toBeInTheDocument();
      expect(await screen.findByRole('progressbar')).toBeVisible();
      await act(async () => resolveRetry({ graph: graphResponse, context }));
      expect(await screen.findByText('frontend')).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent(location!);
    },
  );

  it('GU-16 / #370: keeps retry available after another failed request', async () => {
    const user = userEvent.setup();
    const getGraph = jest
      .fn()
      .mockRejectedValueOnce(new Error('Request failed: 503'))
      .mockRejectedValueOnce(new Error('Request failed: 502'));
    await renderTab({ getApplicationGraph: getGraph });
    await user.click(
      await screen.findByRole('button', { name: 'Retry graph' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Request failed: 502',
    );
    expect(screen.getByRole('button', { name: 'Retry graph' })).toBeEnabled();
    expect(getGraph).toHaveBeenCalledTimes(2);
  });

  it.each([
    `${resourceGroup}/providers/Applications.Core/containers/absent`,
    'not-a-resource-id',
  ])(
    '#353: passes unresolved connection diagnostics to the shared renderer without losing valid topology (%s)',
    async target => {
      await renderTab({
        getApplicationGraph: jest.fn().mockResolvedValue({
          graph: {
            ...graphResponse,
            resources: [
              {
                ...graphResponse.resources[0],
                connections: [
                  ...graphResponse.resources[0].connections!,
                  { id: target, direction: 'Outbound' },
                ],
              },
              graphResponse.resources[1],
            ],
          },
          context: {
            connectionId: 'override',
            plane: { type: 'radius', name: 'local' },
            applicationId: application,
          },
        }),
      });

      expect(await screen.findByText('frontend')).toBeVisible();
      expect(screen.getByText('edge')).toBeVisible();
      const { graph } = jest.mocked(RadiusGraph).mock.calls.at(-1)![0];
      expect(graph).toMatchObject({
        warnings: [
          expect.objectContaining({
            code: 'unresolved-connection',
            severity: 'warning',
            message: expect.stringContaining(target),
          }),
        ],
        resources: expect.arrayContaining([
          expect.objectContaining({
            id: gateway,
            connections: [{ id: container, direction: 'Outbound' }],
          }),
          expect.objectContaining({ id: container, connections: [] }),
        ]),
      });
      expect(
        await screen.findByText(/Incomplete graph information/),
      ).toBeVisible();
      expect(
        screen.getByText(/Unresolved or self connection ignored:/),
      ).toHaveTextContent(target);
    },
  );

  it('surfaces malformed graph responses instead of rendering a successful empty graph', async () => {
    await renderTab({
      getApplicationGraph: jest.fn().mockResolvedValue({
        graph: { resources: null },
        context: {
          connectionId: 'override',
          plane: { type: 'radius', name: 'local' },
          applicationId: application,
        },
      }),
    });
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(RadiusGraph).not.toHaveBeenCalled();
  });
});
