// The fictional people who exist on STAGING only (and in local development): the staging reset (src/staging.js) gives
// them these roles in the sample "Marketing" workspace, the test sign-in accepts only them, and the end-to-end tests
// (e2e/) act as them. They are not real people and have no Google accounts, so they can never sign in to the live site.
// Plain JS so the Node scripts can import it too.

/**
 * app: the role in the whole app (owner | admin | null); ws: the role in the sample Marketing workspace.
 * @type {Record<string, { email: string, name: string, title: string, app: 'owner' | 'admin' | null, ws: 'owner' | 'admin' | 'member' | 'guest' }>}
 */
export const TEST_PEOPLE = {
  owner: { email: 'olive.owner@overyondr.com', name: 'Olive Owner', title: 'Head of Marketing', app: 'owner', ws: 'owner' },
  admin: { email: 'ari.admin@overyondr.com', name: 'Ari Admin', title: 'Marketing Operations', app: null, ws: 'admin' },
  member: { email: 'mo.member@overyondr.com', name: 'Mo Member', title: 'Content Lead', app: null, ws: 'member' },
  maker: { email: 'mae.maker@overyondr.com', name: 'Mae Maker', title: 'Designer', app: null, ws: 'member' },
  guest: { email: 'gil.guest@overyondr.com', name: 'Gil Guest', title: 'Sales (guest)', app: null, ws: 'guest' },
};

export const TEST_EMAILS = Object.values(TEST_PEOPLE).map((p) => p.email);
export const testPerson = (email) => Object.values(TEST_PEOPLE).find((p) => p.email === email) || null;
