import React, { useState, useEffect, useCallback } from 'react';
import {
  Grid,
  Typography,
  Box,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
} from '@material-ui/core';
import {
  Header,
  Page,
  Content,
  Breadcrumbs,
  Link,
} from '@backstage/core-components';
import { ResourceDataTable } from '../resourcetable';
import { useApi } from '@backstage/core-plugin-api';
import { radiusApiRef } from '../../api/ref';
import { Resource } from '../../resources';
import { parseResourceId } from '@radapp.io/rad-components/resourceId';
import { withRadiusPage, useRadiusConnection } from '../../connection';
import { connectionKey } from '../../api/connections';
import { ResourceQueryResult } from '../queryresult/ResourceQueryResult';
import { useInventoryQuery } from '../queryresult/useInventoryQuery';

const EnvironmentListPageContent = ({
  environments,
}: {
  environments: Resource[];
}) => {
  // Extract unique resource groups and sort them in ascending order
  const resourceGroups = Array.from(
    new Set(
      environments
        .map(env => parseResourceId(env.id)?.group)
        .filter((group): group is string => !!group),
    ),
  ).sort((a, b) => a.localeCompare(b));

  const allGroupsOption = 'all';
  const connection = useRadiusConnection();
  const storageKey = `radius-environment-filter-resource-group${connection ? `:${connectionKey(connection)}` : ''}`;

  // Initialize state from localStorage or default to 'all'
  const [selectedGroup, setSelectedGroup] = useState<string>(() => {
    const saved = localStorage.getItem(storageKey);
    return saved && resourceGroups.includes(saved) ? saved : allGroupsOption;
  });

  // Save to localStorage whenever the selection changes
  useEffect(() => {
    localStorage.setItem(storageKey, selectedGroup);
  }, [selectedGroup, storageKey]);

  const handleGroupChange = (value: string) => {
    setSelectedGroup(value);
  };

  return (
    <>
      <Box mb={3}>
        <Breadcrumbs aria-label="breadcrumb">
          <Link to="/">Home</Link>
          <Typography>Environments</Typography>
        </Breadcrumbs>
      </Box>
      <Grid container spacing={3} direction="column">
        {resourceGroups.length > 0 && (
          <Grid item xs={12}>
            <FormControl fullWidth>
              <InputLabel id="environment-filter-resource-group">
                Filter by Resource Group
              </InputLabel>
              <Select
                id="environment-resource-group"
                labelId="environment-filter-resource-group"
                value={selectedGroup}
                onChange={evt => handleGroupChange(evt.target.value as string)}
                style={{ fontSize: '0.875rem' }}
              >
                <MenuItem
                  value={allGroupsOption}
                  style={{ fontSize: '0.875rem' }}
                >
                  All Resource Groups
                </MenuItem>
                {resourceGroups.map(group => (
                  <MenuItem
                    key={group}
                    value={group}
                    style={{ fontSize: '0.875rem' }}
                  >
                    {group}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Grid>
        )}
        <Grid item>
          <ResourceDataTable
            resources={environments}
            title="Environments"
            resourceType="Applications.Core/environments"
            resourceGroupFilter={
              selectedGroup === allGroupsOption ? undefined : selectedGroup
            }
          />
        </Grid>
      </Grid>
    </>
  );
};

export const EnvironmentListPage = withRadiusPage(() => {
  const radiusApi = useApi(radiusApiRef);
  const { value, loading, error, retry } = useInventoryQuery(
    useCallback(
      async () =>
        radiusApi.listResources<{ [key: string]: unknown }>({
          resourceType: 'Applications.Core/environments',
        }),
      [radiusApi],
    ),
  );

  return (
    <Page themeId="radius-environment-list">
      <Header
        title="Environments"
        subtitle="Displaying environments where applications can be deployed."
      />
      <Content>
        <ResourceQueryResult
          result={value}
          loading={loading}
          error={error}
          retry={retry}
        >
          <EnvironmentListPageContent environments={value?.value || []} />
        </ResourceQueryResult>
      </Content>
    </Page>
  );
});
