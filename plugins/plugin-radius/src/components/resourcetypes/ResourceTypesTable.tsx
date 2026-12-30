import React, { useCallback, useState } from 'react';
import { Table, TableColumn, Link } from '@backstage/core-components';
import { Checkbox, FormControlLabel, Box, Typography } from '@material-ui/core';
import { useApi, useRouteRef } from '@backstage/core-plugin-api';
import { radiusApiRef } from '../../api/ref';
import { resourceTypeDetailPageRouteRef } from '../../routes';
import { useConnectionLink } from '../../connection';
import { ResourceQueryResult } from '../queryresult/ResourceQueryResult';
import { useInventoryQuery } from '../queryresult/useInventoryQuery';

type RT = {
  id: string;
  name: string;
  type: string;
  properties: {
    namespace: string;
    type: string;
    apiVersion: string;
    apiVersions?: string[];
  };
};

export const ResourceTypesTable = (props: { title: string }) => {
  const [showOtherResourceTypes, setShowOtherResourceTypes] = useState(false);
  const radiusApi = useApi(radiusApiRef);
  const detailRoute = useRouteRef(resourceTypeDetailPageRouteRef);
  const scopeLink = useConnectionLink();
  const { value, loading, error, retry } = useInventoryQuery(
    useCallback(() => radiusApi.listResourceTypes(), [radiusApi]),
  );

  // Filter resource types based on checkbox state
  // Hide commonly built-in namespaces by default to reduce clutter
  const EXCLUDED_NAMESPACES = ['Applications.', 'Microsoft.'];
  const allData = value?.value || [];
  const filteredData = showOtherResourceTypes
    ? allData
    : allData.filter(rt => {
        const namespace = rt.properties?.namespace ?? '';
        return !EXCLUDED_NAMESPACES.some(prefix =>
          namespace.startsWith(prefix),
        );
      });

  const columns: TableColumn<RT>[] = [
    {
      title: 'Type',
      field: 'properties.type',
      type: 'string',
      render: (row: RT) => (
        <Link
          to={scopeLink(
            detailRoute({
              namespace: row.properties.namespace,
              typeName: row.properties.type,
            }),
          )}
        >
          {row.properties.type}
        </Link>
      ),
    },
    { title: 'Namespace', field: 'properties.namespace', type: 'string' },
    {
      title: 'API Versions',
      field: 'properties.apiVersion',
      type: 'string',
      render: (row: RT) => (
        <div style={{ whiteSpace: 'pre-line', lineHeight: '1.6' }}>
          {row.properties.apiVersion}
        </div>
      ),
    },
  ];

  return (
    <ResourceQueryResult
      result={value}
      loading={loading}
      error={error}
      retry={retry}
    >
      <Box>
        <Table
          key={`table-${showOtherResourceTypes}`}
          title={props.title}
          options={{ search: false, paging: false, draggable: false }}
          columns={columns}
          data={filteredData}
        />
        <Box mt={2}>
          <FormControlLabel
            control={
              <Checkbox
                checked={showOtherResourceTypes}
                onChange={e => setShowOtherResourceTypes(e.target.checked)}
                color="primary"
              />
            }
            label={
              <Typography
                component="span"
                color="textSecondary"
                variant="body2"
              >
                Show all resource types
              </Typography>
            }
          />
        </Box>
      </Box>
    </ResourceQueryResult>
  );
};
