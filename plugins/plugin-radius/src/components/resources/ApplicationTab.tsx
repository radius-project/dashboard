import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { parseResourceId } from '@radapp.io/rad-components/resourceId';
import type { LiveGraph } from '@radius-project/core/graph';
import { RadiusGraph } from '@radius-project/graph-react';
import '@radius-project/graph-react/styles.css';
import {
  InfoCard,
  Progress,
  ResponseErrorPanel,
  Link,
  WarningPanel,
} from '@backstage/core-components';
import { errorApiRef, useApi } from '@backstage/core-plugin-api';
import {
  Box,
  Button,
  makeStyles,
  useTheme,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@material-ui/core';
import { radiusApiRef } from '../../api/ref';
import { useResourceRoute } from '../resourcelink/useResourceRoute';
import { legacyGraphToLive } from './legacyGraph';
import { useApplicationGraph } from './useApplicationGraph';

const graphOptions = { showLegend: true, enablePopup: true };

const useStyles = makeStyles({
  container: {
    height: '500px',
    width: '100%',
  },
});

export const ApplicationTab = ({ application }: { application: string }) => {
  const styles = useStyles();
  const theme = useTheme();
  const navigate = useNavigate();
  const resourceRoute = useResourceRoute();
  const radiusApi = useApi(radiusApiRef);
  const errorApi = useApi(errorApiRef);
  const { value, loading, error, retry } = useApplicationGraph(
    radiusApi,
    application,
  );
  const [failedIcons, setFailedIcons] = useState<Record<string, string>>({});
  const normalized = useMemo(() => {
    if (!value) {
      return {};
    }
    try {
      return {
        graph: legacyGraphToLive(value.graph, value.context),
        skippedResources: value.graph.resources.filter(
          resource => !resource.id || !resource.type,
        ).length,
      };
    } catch (failure) {
      return {
        error: failure instanceof Error ? failure : new Error(String(failure)),
      };
    }
  }, [value]);
  useEffect(() => {
    const images: HTMLImageElement[] = [];
    for (const resource of normalized.graph?.resources ?? []) {
      const { icon } = resource;
      if (!icon) {
        continue;
      }
      const image = new Image();
      image.onerror = () => {
        setFailedIcons(previous => ({ ...previous, [resource.id]: icon }));
      };
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon)}`;
      images.push(image);
    }
    return () => {
      for (const image of images) {
        image.onerror = null;
        image.removeAttribute('src');
      }
    };
  }, [normalized.graph]);
  const graph = useMemo<LiveGraph | undefined>(() => {
    if (!normalized.graph) {
      return undefined;
    }
    const failed = normalized.graph.resources.filter(
      resource => resource.icon && failedIcons[resource.id] === resource.icon,
    );
    if (!failed.length) {
      return normalized.graph;
    }
    const failedIds = new Set(failed.map(resource => resource.id));
    return {
      ...normalized.graph,
      resources: normalized.graph.resources.map(resource => {
        if (!failedIds.has(resource.id)) {
          return resource;
        }
        const { icon: _icon, ...fallback } = resource;
        return fallback;
      }),
      warnings: [
        ...normalized.graph.warnings,
        ...failed.map(resource => ({
          code: 'invalid-icon' as const,
          severity: 'warning' as const,
          resourceId: resource.id,
          message: `Unreadable resource icon ignored: ${resource.id}`,
        })),
      ],
    };
  }, [normalized.graph, failedIcons]);
  const failure = error ?? normalized.error;

  if (loading) {
    return <Progress />;
  } else if (failure) {
    return (
      <>
        <ResponseErrorPanel error={failure} />
        <Box mt={2}>
          <Button variant="outlined" color="primary" onClick={retry}>
            Retry graph
          </Button>
        </Box>
      </>
    );
  } else if (!graph) {
    return <Progress />;
  }

  const canNavigate = (id: string) => {
    const resource = parseResourceId(id);
    return (
      resource !== undefined &&
      graph.context.plane.type.toLowerCase() === 'radius' &&
      resource.plane.toLowerCase() === graph.context.plane.name.toLowerCase()
    );
  };

  return (
    <>
      <InfoCard
        title={`Application Graph: ${parseResourceId(application)?.name}`}
      >
        <div className={styles.container}>
          <RadiusGraph
            graph={graph}
            options={graphOptions}
            theme={{
              colorScheme: theme.palette.type,
              accent: theme.palette.primary.main,
            }}
            callbacks={{
              onNavigate: node => {
                if (canNavigate(node.id)) {
                  navigate(resourceRoute(node.id, 'overview'));
                } else {
                  errorApi.post(
                    new Error(
                      `Cannot open "${node.id}": invalid resource id or a different Radius plane.`,
                    ),
                  );
                }
              },
            }}
          />
        </div>
      </InfoCard>
      <InfoCard title="Graph resource information">
        <Typography paragraph>
          Read resource IDs, types, reported states and outgoing connections
          without using the graph. Connections point from this row to the listed
          resource IDs.
        </Typography>
        {(graph.warnings.length > 0 || !!normalized.skippedResources) && (
          <WarningPanel title="Incomplete graph information">
            <ul>
              {!!normalized.skippedResources && (
                <li>
                  {normalized.skippedResources} resource records were skipped
                  because an ID or type was missing.
                </li>
              )}
              {graph.warnings.map((warning, index) => (
                <li key={`${warning.resourceId}-${index}`}>
                  {warning.message}
                </li>
              ))}
            </ul>
          </WarningPanel>
        )}
        {graph.resources.length === 0 ? (
          <Typography>
            {value?.graph.resources.length
              ? 'No usable resources were returned for this application.'
              : 'No resources were returned for this application.'}
          </Typography>
        ) : (
          <TableContainer>
            <Table aria-label="Graph resource information">
              <TableHead>
                <TableRow>
                  <TableCell scope="col">Resource</TableCell>
                  <TableCell scope="col">Type</TableCell>
                  <TableCell scope="col">Reported state</TableCell>
                  <TableCell scope="col">Outgoing connections</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {graph.resources.map(resource => (
                  <TableRow key={resource.id}>
                    <TableCell component="th" scope="row" role="rowheader">
                      {canNavigate(resource.id) ? (
                        <Link to={resourceRoute(resource.id, 'overview')}>
                          {resource.name}
                        </Link>
                      ) : (
                        resource.name
                      )}
                      <Typography variant="body2">{resource.id}</Typography>
                    </TableCell>
                    <TableCell>{resource.type}</TableCell>
                    <TableCell>
                      {resource.provisioningState || 'Not reported'}
                    </TableCell>
                    <TableCell>
                      {resource.connections.length ? (
                        <ul>
                          {resource.connections.map(connection => (
                            <li key={connection.id}>{connection.id}</li>
                          ))}
                        </ul>
                      ) : (
                        'None reported'
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </InfoCard>
    </>
  );
};
