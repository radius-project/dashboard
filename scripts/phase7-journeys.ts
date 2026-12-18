import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import type { QualificationScenario } from './qualification-fixture.ts';

// Extend the production host journey; never render a replacement page here.
export async function runPhase7Journeys({
  page,
  origin,
  prefix,
  basePath,
  standalone,
  output,
  navigate,
  setScenario,
}: {
  page: Page;
  origin: string;
  prefix: string;
  basePath: string;
  standalone: boolean;
  output: string;
  navigate: (url: string, target?: Page) => Promise<void>;
  setScenario: (scenario: QualificationScenario) => Promise<void>;
}) {
  fs.mkdirSync(output, { recursive: true });
  const audits: { route: string; theme: string; violations: unknown[] }[] = [];
  const checks: string[] = [];
  const application = `${origin}${prefix}/resources/demo/Applications.Core/applications/packed-app`;
  const graphUrl = `${application}/application`;
  const save = () =>
    fs.writeFileSync(
      path.join(output, 'checks.json'),
      `${JSON.stringify({ checks, audits, visualReview: 'pending', phase7Complete: false }, null, 2)}\n`,
    );
  const keyboardActivate = async (target: Locator) => {
    const tab = (await target.getAttribute('role')) === 'tab';
    const entry = tab ? page.getByRole('tab', { selected: true }) : target;
    // Start from host navigation, then use the real document tab order.
    const first = page
      .getByRole('navigation', {
        name: standalone ? 'sidebar nav' : 'Host navigation',
      })
      .getByRole('link')
      .first();
    await first.focus();
    for (let count = 0; count < 160; count++) {
      if (await entry.evaluate(element => element === document.activeElement)) {
        if (tab) {
          for (
            let index = 0;
            index < (await page.getByRole('tab').count());
            index++
          ) {
            if (
              await target.evaluate(
                element => element === document.activeElement,
              )
            )
              break;
            await page.keyboard.press('ArrowRight');
          }
          await expect(target).toBeFocused();
        }
        await page.keyboard.press('Enter');
        return;
      }
      await page.keyboard.press('Tab');
    }
    throw new Error(`Control is not reachable with Tab: ${target.toString()}`);
  };
  try {
    for (const theme of ['light', 'dark']) {
      if (standalone) {
        await navigate(`${origin}${basePath}/settings`);
        await page
          .getByRole('button', {
            name: theme === 'light' ? 'Light' : 'Dark',
            exact: true,
          })
          .click();
        await expect(page.locator('body')).toHaveAttribute(
          'data-theme-mode',
          theme,
        );
      } else {
        await navigate(`${origin}${prefix}/applications`);
        await page
          .getByRole('button', { name: `Use ${theme} theme`, exact: true })
          .click();
      }
      for (const [route, title] of [
        ['/applications', 'Applications'],
        ['/environments', 'Environments'],
        ['/recipes', 'Recipes'],
        ['/resources', 'Resources'],
        ['/resource-types', 'Resource Types'],
        ['/resource-types/Applications.Core/applications', 'applications'],
        [
          '/resources/demo/Applications.Core/applications/packed-app/overview',
          'Resource',
        ],
        [
          '/environments/demo/Applications.Core/environments/demo/overview',
          'Environment',
        ],
        [
          '/resources/demo/Applications.Core/applications/packed-app/application',
          'Resource',
        ],
      ]) {
        await navigate(`${origin}${prefix}${route}`);
        await expect(
          page.getByRole('heading', { name: title, level: 1, exact: true }),
        ).toBeVisible();
        await expect(page.getByRole('progressbar')).toHaveCount(0, {
          timeout: 15_000,
        });
        await expect(
          page.getByRole('button', { name: 'Retry inventory', exact: true }),
        ).toHaveCount(0);
        const fixtureRow = new Map([
          ['/applications', /packed-app/],
          ['/environments', /demo/],
          [
            '/recipes',
            /Applications\.Core\/containers.*bicep.*fixture\.invalid\/inline/,
          ],
          ['/resources', /packed-app/],
          ['/resource-types', /applications.*Applications\.Core/],
        ]).get(route);
        if (route === '/resource-types') {
          await page
            .getByRole('checkbox', { name: 'Show all resource types' })
            .check();
        }
        if (fixtureRow) {
          await expect(
            page
              .getByRole('table')
              .getByRole('row')
              .filter({ hasText: fixtureRow })
              .first(),
          ).toBeVisible();
        }
        if (standalone) {
          await expect(page.locator('body')).toHaveAttribute(
            'data-theme-mode',
            theme,
          );
        } else {
          await expect(
            page.getByRole('status', { name: 'Host theme' }),
          ).toHaveText(theme);
        }
        if (route.endsWith('/application'))
          await expect(
            page.getByRole('table', { name: 'Graph resource information' }),
          ).toBeVisible();
        // Keep the entire report, including lower-impact and incomplete checks.
        // Do not exclude the graph, host shell, or a failing rule from the scan.
        const report = await new AxeBuilder({ page }).analyze();
        const key = `${theme}-${route.replace(/[^a-zA-Z0-9]+/g, '-')}`;
        fs.writeFileSync(
          path.join(output, `${key}-axe.json`),
          `${JSON.stringify(report, null, 2)}\n`,
        );
        audits.push({
          route,
          theme,
          violations: report.violations.filter(
            item => item.impact === 'serious' || item.impact === 'critical',
          ),
        });
        await page.screenshot({
          path: path.join(output, `${key}.png`),
          fullPage: true,
          animations: 'disabled',
        });
        fs.writeFileSync(
          path.join(output, `${key}-styles.json`),
          `${JSON.stringify(
            await page.locator('[data-radius-page]').evaluate(element => {
              const style = getComputedStyle(element);
              return {
                color: style.color,
                background: style.backgroundColor,
                fontFamily: style.fontFamily,
                bodyAttributes: Array.from(document.body.attributes).map(
                  attribute => [attribute.name, attribute.value],
                ),
              };
            }),
            null,
            2,
          )}\n`,
        );
        save();
      }
    }
    checks.push(
      'Page and graph axe scans and unapproved captures in both host-selected themes',
    );

    await navigate(`${origin}${prefix}/applications`);
    const nav = page.getByRole('navigation', {
      name: standalone ? 'sidebar nav' : 'Host navigation',
    });
    for (const name of [
      'Environments',
      'Recipes',
      'Resources',
      'Resource Types',
      'Applications',
    ]) {
      const link = nav.getByRole('link', { name, exact: true });
      await keyboardActivate(link);
      await expect(
        page.getByRole('heading', { name, level: 1, exact: true }),
      ).toBeVisible();
    }
    await keyboardActivate(
      page.getByRole('link', { name: 'packed-app', exact: true }),
    );
    await expect(page).toHaveURL(
      url => url.pathname === new URL(application).pathname,
    );
    for (const name of ['Details', 'Resources', 'Overview', 'App Graph']) {
      await keyboardActivate(page.getByRole('tab', { name, exact: true }));
      await expect(
        page.getByRole('tab', { name, exact: true }),
      ).toHaveAttribute('aria-selected', 'true');
    }
    await expect(
      page.getByRole('table', { name: 'Graph resource information' }),
    ).toBeVisible();
    const card = page.getByRole('group', { name: 'frontend', exact: true });
    const details = card.getByRole('button', {
      name: 'Show details',
      exact: true,
    });
    await keyboardActivate(details);
    await expect(page.locator('[data-radius-part="details"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-radius-part="details"]')).toBeHidden();
    await expect(details).toBeFocused();
    const viewport = page.locator('.react-flow__viewport');
    const zoom = () =>
      viewport.evaluate(
        element => new DOMMatrix(getComputedStyle(element).transform).a,
      );
    const fitted = await zoom();
    await keyboardActivate(
      page.getByRole('button', { name: 'Zoom In', exact: true }),
    );
    await expect.poll(zoom).toBeGreaterThan(fitted);
    const enlarged = await zoom();
    await keyboardActivate(
      page.getByRole('button', { name: 'Zoom Out', exact: true }),
    );
    await expect.poll(zoom).toBeLessThan(enlarged);
    await keyboardActivate(
      page.getByRole('button', { name: 'Fit View', exact: true }),
    );
    checks.push(
      'Tab/Enter sidebar, list, tabs and graph controls; details Escape and focus restoration',
    );

    await navigate(`${application}/overview`);
    const refreshUrl = page.url();
    await page.reload();
    if (!standalone)
      await page
        .getByRole('button', {
          name: 'Sign in to qualification host',
          exact: true,
        })
        .click();
    await expect(page).toHaveURL(refreshUrl);
    await expect(
      page.getByRole('heading', { name: 'Resource', level: 1, exact: true }),
    ).toBeVisible();
    await navigate(`${origin}${prefix}/environments`);
    await keyboardActivate(
      page.getByRole('link', { name: 'demo', exact: true }),
    );
    for (const name of ['Resources', 'Details', 'Overview']) {
      await keyboardActivate(page.getByRole('tab', { name, exact: true }));
      await expect(
        page.getByRole('tab', { name, exact: true }),
      ).toHaveAttribute('aria-selected', 'true');
    }
    await navigate(`${origin}${prefix}/resource-types`);
    await page
      .getByRole('checkbox', { name: 'Show all resource types', exact: true })
      .check();
    await keyboardActivate(
      page.getByRole('link', { name: 'applications', exact: true }),
    );
    await keyboardActivate(
      page.getByRole('tab', { name: 'Properties', exact: true }),
    );
    await keyboardActivate(
      page.getByRole('link', { name: '2024-01-01', exact: true }),
    );
    await expect(page.locator('[id="version-2024-01-01"]')).toBeInViewport();
    for (const name of ['Output Properties', 'Details', 'Overview']) {
      await keyboardActivate(page.getByRole('tab', { name, exact: true }));
      await expect(
        page.getByRole('tab', { name, exact: true }),
      ).toHaveAttribute('aria-selected', 'true');
    }
    checks.push(
      'Application/resource refresh, environment tabs and resource-type version anchor',
    );

    await navigate(`${origin}${prefix}/applications`);
    await keyboardActivate(
      page.getByRole('link', { name: 'current-app', exact: true }),
    );
    await keyboardActivate(
      page.getByRole('tab', { name: 'App Graph', exact: true }),
    );
    await expect(
      page.getByRole('group', { name: 'frontend', exact: true }),
    ).toBeVisible();
    checks.push(
      'Existing Radius.Core application route with the retained legacy graph corpus; not D6 approval',
    );

    await setScenario('partial');
    await navigate(`${origin}${prefix}/applications`);
    const warning = page.getByRole('button', {
      name: /Incomplete Radius inventory/,
    });
    await expect(warning).toBeVisible();
    await warning.click();
    await expect(
      page.getByRole('link', { name: 'packed-app', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Qualification current namespace unavailable/),
    ).toBeVisible();
    await setScenario('normal');
    await page
      .getByRole('button', { name: 'Retry inventory', exact: true })
      .click();
    await expect(
      page.getByRole('link', { name: 'current-app', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Incomplete Radius inventory/)).toHaveCount(0);
    checks.push(
      'Partial namespace failure remains visible; Retry inventory recovers without navigation',
    );

    await setScenario('empty');
    await navigate(`${origin}${prefix}/applications`);
    await expect(
      page.getByRole('link', { name: 'packed-app', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText('No records to display', { exact: true }),
    ).toBeVisible();
    await navigate(graphUrl);
    await expect(
      page.getByText('No resources were returned for this application.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await setScenario('slow');
    await navigate(graphUrl);
    await expect(page.getByRole('progressbar')).toBeVisible();
    await expect(
      page.getByRole('group', { name: 'frontend', exact: true }),
    ).toBeVisible();
    await setScenario('normal');
    checks.push('Empty inventory/graph and delayed HTTP graph response');

    for (let iteration = 0; iteration < 3; iteration++) {
      await navigate(graphUrl);
      await expect(page.locator('.react-flow__node')).toHaveCount(4);
      await keyboardActivate(
        nav.getByRole('link', { name: 'Applications', exact: true }),
      );
      await expect(page.locator('.react-flow__node')).toHaveCount(0);
    }
    const second = await page.context().newPage();
    const secondErrors: string[] = [];
    second.on('pageerror', error => secondErrors.push(error.message));
    try {
      await navigate(graphUrl);
      await navigate(graphUrl, second);
      await expect(page.locator('.react-flow__node')).toHaveCount(4);
      await expect(second.locator('.react-flow__node')).toHaveCount(4);
      // Node elements precede the measured initial fit of this multi-tier graph.
      await expect(second.locator('.react-flow__viewport')).not.toHaveAttribute(
        'style',
        'transform: translate(0px, 0px) scale(1);',
      );
      const secondTransform = await second
        .locator('.react-flow__viewport')
        .getAttribute('style');
      await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
      await expect(second.locator('.react-flow__viewport')).toHaveAttribute(
        'style',
        secondTransform!,
      );
      expect(secondErrors, 'Errors from the simultaneous graph page').toEqual(
        [],
      );
    } finally {
      await second.close();
    }
    checks.push(
      'Repeated navigation and two simultaneous browser-page graphs with isolated controls',
    );
    save();
    expect(
      audits.flatMap(audit => audit.violations),
      'Serious/critical axe findings; see the full per-page reports',
    ).toEqual([]);
  } finally {
    save();
  }
}
