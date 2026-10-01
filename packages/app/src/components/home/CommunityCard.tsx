import { LinkButton } from '@backstage/core-components';
import { CardActions, Typography } from '@material-ui/core';

import React from 'react';
import { CollapsibleInfoCard } from './CollapsibleInfoCard';

const actions = () => (
  <CardActions>
    <LinkButton
      size="small"
      variant="text"
      to="https://github.com/radius-project/radius"
    >
      Visit on Github
    </LinkButton>
    <LinkButton
      size="small"
      variant="text"
      to="https://github.com/radius-project/radius/issues?q=is:issue+is:open+label:%22good+first+issue%22"
    >
      Good first issues
    </LinkButton>
    <LinkButton
      size="small"
      variant="text"
      to="https://github.com/radius-project/dashboard/issues?q=is%3Aissue+state%3Aopen+label%3A%22good+first+issue%22"
    >
      Dashboard good first issues
    </LinkButton>
    <LinkButton size="small" variant="text" to="https://aka.ms/radius/discord">
      Join us on Discord
    </LinkButton>
  </CardActions>
);

export const CommunityCard = ({ className }: { className?: string }) => (
  <CollapsibleInfoCard
    cardId="community"
    title="Join the community"
    subheader="Find ways to participate and contribute"
    className={className}
    actions={actions()}
  >
    <Typography variant="body1">
      We welcome and encourage users to contribute to the Radius open-source
      project in various ways. By joining our community, you can make a
      meaningful impact and help shape the future of this project.
    </Typography>
  </CollapsibleInfoCard>
);

export default CommunityCard;
