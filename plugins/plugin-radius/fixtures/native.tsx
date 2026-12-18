import React from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigReader } from '@backstage/config';
import type { ConfigApi } from '@backstage/core-plugin-api';
import { createApp } from '@backstage/frontend-defaults';
import radius, { radiusApiExtension } from '@internal/plugin-radius/alpha';
import kubernetes from '@backstage/plugin-kubernetes/alpha';
import {
  ApiBlueprint,
  PageBlueprint,
  appThemeApiRef,
  useApi,
  createExternalRouteRef,
  createFrontendModule,
  createFrontendPlugin,
  useRouteRef,
} from '@backstage/frontend-plugin-api';
import {
  NavContentBlueprint,
  SignInPageBlueprint,
  ThemeBlueprint,
} from '@backstage/plugin-app-react';
import { compatWrapper } from '@backstage/core-compat-api';
import {
  createBaseThemeOptions,
  createUnifiedTheme,
  palettes,
  UnifiedThemeProvider,
} from '@backstage/theme';
import { useTheme } from '@material-ui/core';
import { type KubernetesApi } from '@backstage/plugin-kubernetes';
import {
  ApplicationListInfoCard,
  EnvironmentListInfoCard,
} from '@internal/plugin-radius';
import { Link } from 'react-router-dom';
import { basePath, mountPath, installed, HostSignIn } from './host';

const host = createFrontendPlugin({
  pluginId: 'qualification-host',
  externalRoutes: { applications: createExternalRouteRef() },
  extensions: [
    PageBlueprint.make({
      name: 'cards',
      params: { path: '/host-cards', loader: async () => <HostCards /> },
    }),
  ],
});

function HostCards() {
  const [cards, setCards] = React.useState(true);
  const themeApi = useApi(appThemeApiRef);
  return (
    <main>
      <h1>Host cards</h1>
      <button onClick={() => themeApi.setActiveThemeId('light')}>
        Use light theme
      </button>
      <button onClick={() => themeApi.setActiveThemeId('dark')}>
        Use dark theme
      </button>
      <button onClick={() => setCards(!cards)}>
        {cards ? 'Hide' : 'Show'} optional cards
      </button>
      {cards && (
        <>
          {compatWrapper(<ApplicationListInfoCard />)}
          {compatWrapper(<EnvironmentListInfoCard />)}
        </>
      )}
    </main>
  );
}

const apiOverride = createFrontendModule({
  pluginId: 'radius',
  extensions: [
    radiusApiExtension.override({
      factory(original) {
        const factory = original().get(ApiBlueprint.dataRefs.factory);
        return [
          ApiBlueprint.dataRefs.factory({
            ...factory,
            factory({
              kubernetesApi,
              config,
            }: {
              kubernetesApi: KubernetesApi;
              config: ConfigApi;
            }) {
              const selected =
                new URLSearchParams(location.search).get('connection') ??
                'packed-cluster';
              document.documentElement.dataset.radiusApiConnection = selected;
              return factory.factory({
                config,
                kubernetesApi: {
                  async getClusters() {
                    const clusters = await kubernetesApi.getClusters();
                    const chosen = clusters.find(
                      cluster => cluster.name === selected,
                    );
                    if (!chosen)
                      throw new Error(
                        `Unknown host-selected Radius connection: ${selected}`,
                      );
                    return [chosen];
                  },
                  proxy: (options: Parameters<KubernetesApi['proxy']>[0]) =>
                    kubernetesApi.proxy(options),
                },
              });
            },
          }),
        ];
      },
    }),
  ],
});

function Navigation() {
  const themeApi = useApi(appThemeApiRef);
  const activeTheme = useTheme();
  const applications = useRouteRef(radius.routes.applications);
  const environments = useRouteRef(radius.routes.environments);
  const recipes = useRouteRef(radius.routes.recipes);
  const resources = useRouteRef(radius.routes.resources);
  const types = useRouteRef(radius.routes.resourceTypes);
  const external = useRouteRef(host.externalRoutes.applications);
  return (
    <nav aria-label="Host navigation">
      <output aria-label="Host theme">{activeTheme.palette.type}</output>
      {[
        ['Applications', applications?.()],
        ['Environments', environments?.()],
        ['Recipes', recipes?.()],
        ['Resources', resources?.()],
        ['Resource Types', types?.()],
        ['External applications', external?.()],
      ].map(([label, href]) => {
        if (!href) throw new Error(`Missing host route binding: ${label}`);
        return (
          <Link key={label} to={href}>
            {label}
          </Link>
        );
      })}
      {(['light', 'dark'] as const).map(theme => (
        <button key={theme} onClick={() => themeApi.setActiveThemeId(theme)}>
          Use {theme} theme
        </button>
      ))}
    </nav>
  );
}

const composition = createFrontendModule({
  pluginId: 'app',
  extensions: [
    ...(['light', 'dark'] as const).map(variant => {
      const theme = createUnifiedTheme(
        createBaseThemeOptions({ palette: palettes[variant] }),
      );
      return ThemeBlueprint.make({
        name: variant,
        params: {
          theme: {
            id: variant,
            title: variant,
            variant,
            Provider: ({ children }) => (
              <UnifiedThemeProvider theme={theme}>
                {children}
              </UnifiedThemeProvider>
            ),
          },
        },
      });
    }),
    NavContentBlueprint.make({ params: { component: Navigation } }),
    ...(installed
      ? [
          SignInPageBlueprint.make({
            params: { loader: async () => HostSignIn },
          }),
        ]
      : []),
  ],
});

const app = createApp({
  features: [
    radius,
    kubernetes,
    host,
    composition,
    ...(installed ? [apiOverride] : []),
  ],
  bindRoutes({ bind }) {
    bind(host.externalRoutes, { applications: radius.routes.applications });
  },
  advanced: {
    configLoader: async () => ({
      config: new ConfigReader({
        app: {
          title: 'External native host',
          baseUrl: `${window.location.origin}${basePath}`,
          extensions: [
            ...(!installed ? [{ 'sign-in-page:app': false }] : []),
            ...Object.entries({
              applications: '/applications',
              environments: '/environments',
              environment: '/environments/:group/:namespace/:type/:name',
              recipes: '/recipes',
              resources: '/resources',
              resource: '/resources/:group/:namespace/:type/:name',
              'resource-types': '/resource-types',
              'resource-type': '/resource-types/:namespace/:typeName',
            }).map(([name, route]) => ({
              [`page:radius/${name}`]: {
                config: { path: `${mountPath}${route}` },
              },
            })),
          ],
        },
        backend: { baseUrl: window.location.origin },
      }),
    }),
  },
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
createRoot(root).render(app.createRoot());
