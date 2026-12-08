# radius

Welcome to the radius plugin!

_This plugin was created through the Backstage CLI_

## Getting started

Your plugin has been added to the example app in this repository, meaning you'll be able to access it by running `yarn start` in the root directory, and then navigating to [/radius](http://localhost:3000/radius).

You can also serve the plugin in isolation by running `yarn start` in the plugin directory.
This method of serving the plugin provides quicker iteration speed and a faster startup and hot reloads.
It is only meant for local development, and the setup for it can be found inside the [/dev](./dev) directory.

## Graph tab and shared libraries

The Application graph tab renders with `RadiusGraph` from `@radius-project/graph-react`, built from ai-extensions `main`. The dashboard owns the connection and query behavior described below.

## Connection selection

The default API exposes one shared selected connection for pages, cards,
resource GETs, and graph POSTs. A connection is a Kubernetes cluster name plus
a Radius plane type and name. One available connection is selected automatically.
With two or more, the user must select one before any resource request.

Hosts can restrict the available cluster/plane pairs through frontend config:

```yaml
radius:
  connections:
    - clusterName: production
      plane:
        type: radius
        name: local
    - clusterName: production
      plane:
        type: radius
        name: team
```

In configured or discovered mode, only cluster names returned by the host Kubernetes API are offered. This list
does not grant access or contain credentials. Without `radius.connections`,
each host cluster is offered with its `radius/local` plane. An empty list offers
no connections. Both frontend registration systems read the same config schema.
The constructor still accepts one Kubernetes API argument. Its optional second
argument pins a host-supplied context; its optional third argument supplies the
approved pairs. Discovery methods retain their explicit cluster and plane
options without changing the selected context.
Malformed resource IDs and IDs outside the selected plane fail before proxy
access.

The selector is shared through the API instance, not a page-local first-cluster
choice. Connection identity travels in the `radiusConnection` query parameter;
route refs still supply the host path and nested mount. Direct links and browser
history restore that exact cluster and plane. Unknown or removed selections
block resource reads and show recovery guidance; the plugin never silently
switches to a remaining connection. Use **Refresh connections** after a host
configuration change. The plugin also checks on window focus and before reads.

Changing or removing the selected connection aborts old transport work and
rejects its result even if the proxy ignores cancellation. Each selection gets
a new context-bound dashboard query client and request queue. Old view data is not reused.
Page and card state remounts when cluster or plane changes. Environment filter
keys include both identities; the default API does not reuse the old global key.

Hosts can still override the public `radiusApiRef`. Existing overrides do not
have to implement the optional `connections` store. Such overrides keep control
of selection, link context, and cancellation, and retain the prior filter key.
Connection-aware overrides can supply `RadiusConnections`: an immutable
`getSnapshot()` value, `subscribe(listener)`, `refresh()`, and `select(key)`.
The key is the JSON array `[connectionId, plane.type, plane.name]`. The snapshot
contains available `connections`, optional `selected` and `selectionKey`, `loaded`,
and an optional recovery `error`. Notify subscribers when the snapshot changes.
The plugin does not replace a host API or bypass it with a Kubernetes request.
Existing overrides also do not
have to implement the new optional `getApplicationGraph({applicationId, signal})`
method. A graph-capable override returns the public `RadiusApplicationGraph`
shape: `{graph, context}`. `graph` is the unmodified query response; `context`
contains only the actual `connectionId`, `{type, name}` plane, and requested
`applicationId`, never credentials. The dashboard query method still returns only the
raw graph response.

## Graph ownership

- `api/api.ts` selects one connection and plane for all queries and adapts the Backstage Kubernetes proxy. The dashboard's `api/query*.ts` modules own resource paths, API-version discovery, namespace merging, response checks, and partial-result errors. Backstage owns authentication and transport.
- `ApplicationTab.tsx` loads the graph through the host's `RadiusApi.getApplicationGraph` override. The default implementation uses the same connection as resource queries. `useApplicationGraph.ts` applies a 10-second limit to the complete load, including discovery and body decoding, and cancels requests on route changes or unmount. For `Radius.Core/applications` API versions dated `2025-08-01` or later (stable or `-preview`), the query client sends `{includeIcons: true}`. All other versions send no body.
- `components/resources/legacyGraph.ts` converts the legacy graph payload (`Applications.Core`, Dapr, and `Radius.Core`) to the live graph that `normalizeLiveGraph` accepts. It applies the old edge direction rule, including the gateway and route reversal, before `normalizeLiveGraph` runs. It passes the raw `provisioningState`, the icon hashes, and the icons through. `normalizeLiveGraph` checks the icons and warns about invalid ones.
- The Open control navigates with the host's route reference. An ID that is not a valid resource ID reports an error and does not navigate.
- The dashboard preloads each normalized SVG, including icons drawn as CSS masks. If decoding fails, it removes that icon, reports a warning, and lets the shared renderer use its generic icon.

The shared core has no query client. The dashboard keeps query behavior locally and wraps the shared `parseResourceId` function to retain its existing `plane: string`, `group`, `type`, and `name` contract. The pinned main libraries accept `Applications.Core/applications` on the live graph path and pass resource-definition icons. That path shows the raw provisioning text, the details status row, and the warnings. See `vendor/shared-libraries/candidate.json` for the limits.

Request, timeout, and graph normalization errors include a **Retry graph** button.
It sends a new graph request without reloading the resource page or changing the
selected tab. The error and retry button are replaced by progress while it loads.

The public `rad-components` `AppGraph` keeps its React Flow 11 compatibility renderer. It updates when graph props change, does not mutate connections, and reports duplicate IDs and invalid edges. `reactflow` is an optional peer for parser-only consumers. Hosts that import the root entry, `AppGraph`, or `ResourceNode` must install `reactflow` `^11.11.4` and use the same provider instance. Both frontend packages require React and ReactDOM `^18.3.1`.

Its topology uses the shared identity parser for Azure ARM, non-Radius planes,
and nested UCP resources. The narrower Radius parser remains the navigation
contract. Null connections produce a warning without hiding usable nodes or
edges, and layout failures retain nodes in a non-overlapping row. Public graph
inputs retain optional `icons`, `icon`, and `iconHash` metadata even though this
compact renderer does not display it.

The plugin imports `@radapp.io/rad-components/resourceId`, a parser-only public entry. This avoids loading the Flow 11 renderer and its CSS into the shared live graph host. The root entry still exports the parser and the compatibility components.

The wrapper returns the existing navigation shape and accepts only IDs that the mounted Radius routes can represent. Queries and graph topology use the same underlying core parser directly because they need structured plane identities or ARM and nested UCP IDs. Using the navigation wrapper for those paths would discard valid identities; using the raw core result for navigation would change the public route contract.

Inventory methods retain the `{value}` envelope and add optional `complete` and `errors` fields. Existing host overrides remain valid. Partial results show usable rows with a warning; a failed query with no usable rows shows an error.

Inventory lists, cards, and tables expose **Retry inventory** after partial or
failed requests. Retry uses the same host API and does not switch connections
after an authorization error. Available data stays visible during refresh.
If the refresh fails, the view marks retained data as out of date and shows the
error. A successful empty result clears old data; an incomplete empty refresh
keeps prior data as out of date. Without prior data, an incomplete empty result
shows an error, not an empty inventory. The environments page uses one request
for both its resource-group filter and table so they cannot disagree.
The environment overview also reports failed recipe-pack discovery instead of
silently dropping packs, and keeps available recipes visible with a retry action.
If a recipe-pack request fails on retry, the overview and recipe list keep that
pack's previously loaded recipes and mark them as out of date. Successful packs
and environment discovery still update; packs no longer requested are removed.
The recipe selector shows only environments with usable data. Inline recipes
stay visible when the initial recipe-pack load fails.

## Page appearance

All eight Radius pages use the native dashboard's light or dark theme inside
the page boundary. They follow the host's current light/dark choice. The plugin
does not change the host's navigation, Catalog, Settings, or global CSS baseline.
No host palette changes are needed. Both the root and `/alpha` entries use the
same page components, including loading and error states.

The public `radiusThemes.light` and `radiusThemes.dark` exports also supply the
native dashboard's app themes. This keeps page colors, typography, and header
backgrounds in sync without a second theme definition.

## Development artifacts

Use `yarn bundle:plugin <new-output-directory-outside-checkout>` to build a
portable private install bundle with this plugin, its exact shared dependencies,
checksums and generated host install settings. The
[bundle guide](../../docs/contributing/contributing-code/contributing-code-building/README.md#plugin-install-bundle)
covers verification, clean-host testing and setup. This avoids manual archive
selection and does not publish an npm package.

Shared library version `0.1.0` is development metadata, not proof of a registry release. Repository builds use two vendored archives, built from ai-extensions `main`, and relative file resolutions. `vendor/shared-libraries/candidate.json` records the source revision, hashes, build commands, and licenses. See the [candidate preflight instructions](../../docs/contributing/contributing-code/contributing-code-building/README.md#shared-library-candidate-preflight) for the checks. Public registry distribution remains unqualified until an approved release.

## Test ownership

- `legacyGraph.test.ts` covers the adapter: edge direction, dropped connections, duplicates, raw status, and icons.
- `ApplicationTab.test.tsx` covers the request body rules, the 10-second limit, navigation, and the live graph and context passed to `RadiusGraph`.
- `graphInvariants.test.ts` and `graphRecords.test.ts` keep the dashboard's repaired topology records. The four entries in `graph-expected-changes.md` retain the approved removal of duplicate nodes and invalid edges.
- `importBoundaries.test.ts`, `packaging.test.ts`, and `packagingArtifact.test.ts` check public entries and the packed plugin.

## Phase 5 installed-host evidence

### Ownership after the main restoration

The Phase 5/6 review uses dashboard main `4da333b1` (#451), not the earlier
extraction plan. The committed development pair comes from ai-extensions
`04d780b7`; `candidate.json` records its exact archive and CSS hashes. Producer
main `ef304d3a` has the same public library sources and archive bytes. A producer
library or Headlamp check is not dashboard host qualification.

The boundary is the **packed public API**, not every symbol in the producer's
source tree. Core exports `/domain` and `/graph`; graph-react exports the live
renderer and its CSS. Core has no public query or recipe client. Graph-react has
no Flow11 compatibility entry. No new library export is required by these gates.

| Behavior and current consumers | Keep or move | Reason to move | Reason not to move; current recommendation |
| --- | --- | --- | --- |
| Connection selection, Kubernetes proxy and authentication; all Radius pages and host API overrides | Keep in dashboard/Backstage | A shared transport port could serve another host | Host credentials, route bindings and connection policy are not domain data. Keep the existing `RadiusApi` seam; do not put Backstage dependencies into core. |
| UCP discovery, scoped inventory, namespace merging and partial results; Radius lists and detail pages | Keep in dashboard | A pure typed query client could remove duplication for a second consumer with the same semantics | There is no packed query API or verified second consumer with this contract. A future proposal would need a host-supplied request port, explicit context and cancellation, and typed partial results; no implementation is approved here. |
| Complete graph-load deadline, cancellation and stale-response suppression; ApplicationTab | Keep in dashboard | A shared lifecycle utility could be reused by another query UI | The ten-second budget and route/unmount behavior belong to this UI, not the pure normalizer. Preserve the current hook and host override. |
| Recipe inventory/aggregation and display rows; environment and recipe pages | Keep in dashboard | Pure recipe data types may help a second inventory consumer | Planned Bicep recipe enrichment is not live environment inventory. Keep inline/pack selection and display policy local; do not depend on source-only orchestration. |
| Legacy gateway direction, duplicate policy and navigation-ID shape; live adapter and public compatibility callers | Keep in dashboard | A versioned legacy adapter might serve another legacy payload consumer | Generic core direction and structured identities intentionally differ. Keep the wrapper/adapter; changing the normalizer would alter other hosts. |
| Public AppGraph/ResourceNode, React Flow 11 provider and topology records; rad-components callers | Keep in dashboard | Another verified Flow11 consumer could justify a separate compatibility package | Current graph-react uses Flow12 and exports no compat API. Preserve the public dashboard contract and its separate browser tests; keep Flow11 out of live plugin bundles. |
| SVG decode fallback; dashboard live graph, potentially other RadiusGraph hosts | Keep local now; consider graph-react later | Both mask and image decoding are renderer concerns shared by hosts such as Canvas | A move needs a stable error/warning callback and lifecycle tests for both render paths. The current preload fallback works. Smallest future contract: renderer-owned decode fallback plus an optional typed diagnostic; no DOM code in core. |

Use the existing core identity parser, graph context key and live normalizer,
and the existing `RadiusGraph` props/callbacks. Keep dashboard data acquisition
and adaptation before that boundary. The installed browser gate requires the
compiled dashboard query client and legacy adapter as well as compiled shared
inputs. Its Flow11 observer separately checks the dashboard compatibility
renderer; banning Flow11 from **all** consumers would break that public contract.

### Qualification and evidence limits

`yarn test:package` remains a linked-dependency smoke
check. Do not use it to qualify a clean external host.

Run `yarn test:e2e:installed` with `QUALIFICATION_EVIDENCE_DIRECTORY` set to a
persistent absolute path outside the checkout. Each run uses the plugin and
forwarding tarballs from the install bundle, installs all frontend dependencies in a new consumer, and
uses the same production browser journeys for the packed root and `/alpha`
entries. Native Radius uses explicit feature registration, not a Radius plugin
converter. The fixture host owns navigation, external route bindings, and its
test identity. No automatic guest sign-in is enabled.

The fresh consumer starts from the repository lockfile to retain the tested
Backstage dependency tuple. Its first install updates that seed for the packed
dependencies, including in CI, then a second immutable install checks the
result. No checkout dependency links or installed modules are copied. Resolving
all transitive ranges from scratch can load two Backstage app-context copies
and does not test the repository's recorded tuple.

The consumer resolutions also route the plugin's forwarding dependency to the
packed `rad-components` archive. Qualification checks that the plugin and host
resolve the same forwarding entry, not a separate registry copy.

The runner retains `commands.json`, command logs, `tuple.json`, archives, an
installed lockfile, production `browser/metafile.json`, HTTP evidence, and graph
records. Before building, it reads the dashboard commit and tree from Git and
rejects tracked changes, non-ignored untracked files, or a mismatched
`QUALIFICATION_SOURCE_REVISION`. Ignored build output is allowed.
The receipt and built image use that checked identity, not a caller's claim.
Only a successful run writes `qualification.json`. By default,
its scope is `installed-external-frontend`; `phase5Complete` stays `false`. Its exact package
versions and lockfile hashes are evidence of one tuple, not a support range or a
decision on D2 or D5. The receipt binds the current shared archive hashes and generated plugin and
compatibility archive hashes. An older receipt does not qualify a changed
dashboard, lockfile or candidate pair. Publication remains out of scope.

Set `QUALIFICATION_CONTAINER_IMAGE` to an already built local dashboard image
to repeat the **same installed legacy/native journeys** through its real
new-system backend and Kubernetes proxy. The controlled upstream verifies the
selected cluster credential and serves the same fixture data. The browser
uses the host-owned fixture identity; the backend accepts its controlled static
token only for the Kubernetes plugin. This pins a test auth tuple, not a
production identity provider. No browser request interception is used.

Container mode also checks explicit startup failure when required Kubernetes
initialization config is missing. Both resource GET and graph POST must reach
the upstream when allowed and return 403 when denied. List and graph errors
must remain visible. Missing authentication must return 401. Evidence includes
the image ID/labels, config, backend stdout/stderr, startup failure, and upstream
request results. The container runs with `NODE_ENV=production`, without source
mounts, package pulls, or the health scaffold. It requires a Linux Docker daemon
with host networking. The existing native standalone suite can also run against
that image, but its four baseline tests do not close the full matrix.

Set `QUALIFICATION_FULL_HOST_MATRIX=true` as well to build and qualify the
complete active matrix. The clean consumer then also contains the actual
standalone app and backend host composition. Only host code is copied: Radius,
the forwarding package, and both shared libraries still come from the four
tarballs. No plugin workspace or source alias is available. The clean host
compiles with the installed compiler and declarations, and the normal Backstage
backend build also builds its frontend. The runner uses that compiled backend
composition for native standalone checks. Root config and logging are controlled
test services; the six actual backend plugins are not mocked.

When a container image is requested in full-matrix mode, the runner builds a
new local `radius-phase5-installed:<plugin-digest>` image from that clean host
with the unchanged production Dockerfile. It does not publish an image or use
the supplied image as a substitute for this build. Both the clean standalone
and this built image run the same eight-route, real-graph journey at root and
`/nested` app base paths, with the plugin at `/plugins/radius`. Their existing
host-feature baseline also runs, including the actual catalog graph-to-entity
external binding.

The shared backend contract checks 24 combinations: two connections, GET and
graph POST, missing/invalid/valid host auth, and allowed/selectively denied
policies. Each forwarded request must use only the selected upstream URL and
its credential. Missing or invalid auth must not reach either upstream.
Discovery and catalog must work, and `/api/radius/health` must remain absent.
The clean backend also rejects a plugin with a missing required service.
Container startup must reject failed Kubernetes initialization.

The installed native fixture decorates the public `radiusApiExtension` factory
without replacing the shipped Radius client. It selects the second real
connection, checks GET/POST and visible denials, mounts/removes/restores the
exported cards, checks card route-ref links, and verifies light/dark host theme
changes in computed card styles. This named extension is exported from `/alpha`
so a host can use the typed override seam even when the inferred plugin
extension map does not expose a typed `getExtension` key.

A successful full-matrix run with the newly built container writes
`phase5Complete: true`. This means the listed Phase 5 gates passed on that exact
test tuple, not that Phase 7/8 accessibility, real Radius/auth, publishing, D2,
or D5 are approved. Full-matrix runs need a working native SQLite build toolchain
and enable dependency build scripts in the clean consumer.

The table maps executable checks, not a claim that every gate has passed.
Full closure below requires full-matrix mode with a container.

| Requirement | Executable evidence                                                                                                                                           | Remaining scope                                                      |
|-------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------|
| HU-01       | `qualify-plugin-host.ts --installed`: actual legacy/native `createApp`; same journey drives clean standalone/container production output; browser errors fail | One pinned tuple, not a support range                                |
| HU-02       | Shared journey visits all eight headings for every active host and base path                                                                                  | None in the controlled matrix                                        |
| HU-03       | External fixture follows a real bound applications ref; standalone/container baseline follows catalog graph's bound entity ref                                | Catalog baseline uses controlled entity responses                    |
| HU-04       | Named host/sidebar links must exist with exact accessible names                                                                                               | Full accessibility audit belongs to Phase 7                          |
| HU-05       | Fixture and real standalone sidebar links call `useRouteRef`; browser checks destinations                                                                     | Host-owned Home/Settings paths are unchanged                         |
| HU-06       | All active hosts mount Radius at `/plugins/radius`                                                                                                            | None in the controlled matrix                                        |
| HU-07       | Each active host runs with root and `/nested` app base paths; real ingress strips the base path for static assets                                             | None in the controlled matrix                                        |
| HU-08       | Same candidate archive supplies packed root and `/alpha`; clean standalone/container use `/alpha`                                                             | No temporary hybrid support promise                                  |
| HU-09       | Host-owned fixture identity supplies HTTP credentials; real backend rejects missing identity                                                                  | Controlled fixture/static auth is not a production provider          |
| HU-10       | Real proxy GET/graph POST return upstream 403; list and graph errors remain visible; shared 24-case connection contract                                       | Controlled auth/upstream only                                        |
| HU-11       | All active hosts reuse one Phase 3/4 journey with host-specific transport and sign-in setup                                                                   | Existing host-feature baseline is additional evidence                |
| HU-12       | Actual six-plugin backend, missing-service rejection, failed initialization exit, discovery/catalog, and two-connection GET/POST isolation; scaffold 404      | Real production providers belong to Phase 8                          |
| IA-01       | Clean consumer installs four tarballs; only app/backend host code is copied; plugin build inputs must stay inside consumer                                    | Private backend is not published as a plugin                         |
| IA-02       | Installed declarations/fixtures and clean host compile; production frontend/backend build; clean production Dockerfile build                                  | `skipLibCheck` is retained, not full dependency declaration checking |
| IA-03       | Exact direct/plugin/forwarding/graph-transitive candidate resolution in the complete clean host tree                                                          | Recorded installed lock is part of the tuple                         |
| IA-04       | Compiled shared inputs are required; workspace source and Flow11 browser inputs fail                                                                          | Continue public forwarding-contract and import-boundary tests        |
| IA-05       | Complete clean host tree must contain one React and one ReactDOM copy; image uses its built frontend                                                          | No React 19 host claim                                               |
| IA-06       | Exact archive CSS bytes, build input/output CSS, loaded browser rules and computed graph controls in all active hosts; altered CSS fails                      | None in the controlled matrix                                        |
| IA-07       | Actual registration/routes, clean six-plugin backend, real Kubernetes proxy and shared connection contract against fake upstream                              | Real Radius belongs to Phase 8                                       |
| IA-08       | Static production bundles and actual built container; no dev server or mocked shared renderer                                                                 | None in the controlled matrix                                        |
| RX-01       | Whole clean dashboard tree has one React 18 pair; duplicate/non-18 host peers fail                                                                            | Exact recorded tuple only                                            |
| RX-02       | Every active host uses shared cards, edges, fit/zoom; forwarding observer also runs                                                                           | No isolated-library result substitutes for a host                    |
| RX-03       | A React 19 negative test fails the host tree check                                                                                                            | No React 19 Backstage support claim                                  |

`scripts/installed-host.test.ts` checks duplicate resolution, duplicate React,
React 19, missing shared/CSS build inputs, old renderer inputs, and inputs outside
the clean host. `shared-library-candidate.test.ts` retains the exact-byte and
missing-file checks. `observe-shared-graph.ts` retains actual missing-CSS and
stub-renderer browser controls. These negative tests must not be replaced with
successful imports or a placeholder graph.

The temporary hybrid host is not a permanent support requirement. An
external-only run or standalone/container baseline is not full qualification.
Use the full-matrix receipt and its command results, not a packed smoke test,
to determine which gates passed.

### Phase 7 accessibility and reliability start

The application graph now has a semantic **Graph resource information** table.
It uses the same normalized live response as the graph. Each row gives the full
resource ID, type, reported state, outgoing connection IDs and a mounted
resource link. Missing states are not treated as success. Empty graphs and
normalization warnings remain visible.

Radius page colors and backgrounds stay inside the page boundary and follow
the host's light/dark choice. Links, secondary text and graph links use readable
theme colors. Select controls include their current value in their accessible
name. Table headers retain sorting, but column dragging is disabled: the
upstream table places a focusable drag handle inside its sort button.

`QUALIFICATION_PHASE7=true` extends `qualify-plugin-host.ts --installed`, rather
than creating another mounted-page suite. It runs in each active host/base-path
row of the existing installed matrix.

| Added executable checks | Evidence and limits |
| --- | --- |
| Eight routed pages and the real graph, in both host-selected themes | Full axe JSON, no serious/critical findings allowed; screenshots and computed page styles are unreviewed |
| Sidebar, list links, detail tabs and resource-type version anchors | Tab, arrow keys and Enter use real document focus and mounted routes |
| Graph details and controls | Keyboard open, Escape, restored focus, zoom and fit |
| Legacy and existing `Radius.Core` application routes | Controlled HTTP corpus only; no new namespace policy or D6 approval |
| Partial inventory and recovery | Successful legacy data stays visible with the current-namespace 503; Retry inventory recovers without navigation |
| Empty inventory/graph and slow graph response | Faults are injected at the declared HTTP boundary, not by replacing UI |
| Repeated navigation and simultaneous graphs | Three local navigation cycles and two separate browser pages; not same-document graph isolation or scheduled-run evidence |

This is not the complete E2E-01--E2E-20 or Appendix D exit record. Remaining work
includes the real Home journey, full recipe-pack aggregation, nested breadcrumb
assertions, in-flight connection changes, feature-flag variants, same-document
simultaneous graphs, all deployment-status/single-resource visual scenes,
Catalog/Settings before-and-after style comparisons, and human visual review.
Existing graph Open, history, refresh and nested-mount checks remain in the
shared runner; they are not substitutes for the remaining plan scenes.

The weekly full-matrix workflow uploads only validated revision/run identifiers
and fixed stage outcomes, at most 1 KiB, retained for one day. Detailed logs,
configuration, screenshots and browser reports stay on the disposable runner;
they are not uploaded or available for later visual review. A separately
approved sanitized-evidence policy is needed before publishing such captures.
The workflow does not publish or deploy packages. Its schedule is not active
until it reaches the default branch. Its clean-consumer
install and inherited Jest-type prerequisites landed in #440. Earlier results
from main `1222701` are external-only and do not qualify the current full matrix.
D6 and three consecutive stable scheduled full-matrix runs remain open. No local repetition,
fixture pass or generated screenshot closes those gates. Resource-icon
receipts under #405 remain separate. Production authentication and public
release belong to Phase 8.

Local validation after main `edf928a7` passed all four external host/path rows
and both clean standalone root/nested rows: 108 page/theme axe scans with no
serious or critical findings. The full matrix then failed while the unchanged
production Dockerfile fetched packages (`EPROTO`, TLS handshake failure).
A host-network build attempt failed at the same step. Container journeys did
not run in that initial attempt.

The blocked stages were later resumed using the user's approved registry in
the isolated consumer's Yarn configuration, with TLS verification enabled.
The unchanged production Dockerfile then built successfully. Docker Desktop's
host network differs from WSL's, so the container checks ran in a task-owned
runner on the Docker host network. The baseline, root/nested production
journeys, and external entries using the built backend all passed. Across the
original and recovered stages, 216 page/theme axe scans had no serious or
critical findings. Container log capture now streams to the evidence file,
so large logs do not exceed the child-process output buffer.

Recovery evidence is under `installed-host-o4ZEoI/registry-recovery`, including
the registry configuration hash, built image identity, runner-source hash,
individual command results and `recovery-summary.json`. The original failed
attempts remain unchanged. This is a staged local recovery, not a new
uninterrupted full-matrix receipt or a scheduled run.

The retained run is `installed-host-o4ZEoI`, built from local Linux validation
snapshot `ec4f3b74bb2fc7365d33916c0fc9fdd3f55b071f`. Its product and runner
source bytes were checked against this worktree before recovery. The recovery
summary separately records the later standalone-runner log-capture fix. The
snapshot is not a pushed implementation commit. Keep its `source-files.json`, package bundle, command logs and failed
build evidence together. All 542 active plugin tests and 59 runner tests
passed; the existing 25 skipped plugin tests remain skipped. Type checking,
full lint, runner type checking, workflow ShellCheck and 17 CI policy tests
also passed. These local results do not replace the scheduled or human-review
requirements above.
